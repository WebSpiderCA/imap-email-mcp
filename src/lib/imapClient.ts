/**
 * IMAP Email MCP Server (Enterprise Fork): the IMAP connection (withImap: TLS, the client ID, logout), capabilities,
 * the special folders and folder comparison, and UID SEARCH. No tool rules.
 *
 * @license MIT
 */

import type { IdInfoObject, ListResponse, SearchObject } from "imapflow";
import { ImapFlow } from "imapflow";
// imapflow's own check (package export ./lib/*.js), so our gates agree with the library's choice of MOVE/UID EXPUNGE.
import { hasCapability } from "imapflow/lib/tools.js";

import type { AccountConfig } from "../types/index.ts";
import { accountName } from "./config.ts";
import { VERSION } from "./constants.ts";
import {
	certificateAdvice,
	getErrorField,
	getErrorKind,
	ImapError,
	InputError,
	redactSecret,
	serverText,
	TLS_CERT_ERROR,
	withGmailAdvice,
} from "./errors.ts";
import { quoteFolderNames } from "./folderCommands.ts";
import { hasFlag } from "./format.ts";
import { loggerOf } from "./logger.ts";
import {
	isThrottled,
	loginWaitError,
	lostError,
	nameRefusals,
	noteWaits,
	serverSaid,
	wasLostWaiting,
} from "./refusals.ts";
import { areBothFolders, openSharedFolders, ownerOf, resolveFolder } from "./sharedFolders.ts";

/** IMAP_REQUIRE_TLS's advice, after a refused STARTTLS. */
const IMAP_TLS_ADVICE = "Use IMAP_TLS=true (port 993), or set IMAP_REQUIRE_TLS=false only for a trusted local server.";

/**
 * With IMAP_TLS=false and IMAP_REQUIRE_TLS (the default), imapflow logs in only after STARTTLS (doSTARTTLS: true) and
 * otherwise fails with tlsFailed set, before LOGIN. That failure is reported naming the setting; the library's reason
 * carries no credential.
 *
 * @param client The client whose connect failed, for the capabilities the server greeted with.
 * @param err What connect rejected with.
 * @return `err` as it is when its `tlsFailed` is falsy (null and undefined included); else an ImapError, `err` its
 *   cause, saying the password was not sent: that the server did not offer STARTTLS, with IMAP_TLS_ADVICE; or that
 *   STARTTLS failed, with `err.message` and certificateAdvice when `err.code` is one of Node's certificate codes
 *   (TLS_CERT_ERROR), else IMAP_TLS_ADVICE. Throws TypeError when `err` has `tlsFailed`, the server offered STARTTLS,
 *   and `err.message` can't be made text (a symbol, an object with no prototype) or `err.code` is an object with no
 *   prototype; imapflow's errors never are.
 */
function imapTlsError(client: Pick<ImapFlow, "capabilities">, err: unknown): unknown {
	if (!getErrorField(err, "tlsFailed")) return err;
	if (!client.capabilities?.has("STARTTLS")) {
		return new ImapError(`The IMAP server did not offer STARTTLS, so the password was not sent. ${IMAP_TLS_ADVICE}`, {
			cause: err,
		});
	}
	const advice = TLS_CERT_ERROR.test(String(getErrorField(err, "code") ?? ""))
		? certificateAdvice("IMAP")
		: IMAP_TLS_ADVICE;
	return new ImapError(
		`STARTTLS with the IMAP server failed (${getErrorField(err, "message")}), so the password was not sent. ${advice}`,
		{ cause: err },
	);
}

/**
 * A certificate that failed verification, with TLS from the start (IMAP_TLS) or in a STARTTLS that isn't required
 * (IMAP_REQUIRE_TLS=false): Node's reason, that the password was not sent, and certificateAdvice.
 *
 * @param err What connect rejected with.
 * @return `err` as it is when its `code` isn't one of Node's certificate codes (TLS_CERT_ERROR); else an ImapError,
 *   `err` its cause.
 */
function imapCertificateError(err: unknown): unknown {
	if (!TLS_CERT_ERROR.test(String(getErrorField(err, "code") ?? ""))) return err;
	return new ImapError(
		`The IMAP server's certificate was refused (${getErrorField(err, "message")}), so the password was not sent. ${certificateAdvice("IMAP")}`,
		{ cause: err },
	);
}

/**
 * A refused login (imapflow sets authenticationFailed on a tagged NO or BAD to LOGIN or AUTHENTICATE) as
 * `Login failed for account "<name>": <the server's text>`, instead of imapflow's bare "Command failed". The text is
 * the server's response text when the message is that bare one (else the message, as imapflow's own "No password
 * configured"), as serverText gives it: an echoed password replaced (as sent, IMAP-quoted or base64 as AUTHENTICATE
 * sends it, in any letter case, also with its spacing put on one line), on one line, at most 300 code points. Any
 * other error is returned as it is, but that of a server that asks to wait, which says so. `capabilities` is the server's (before login, as it greeted). Keeps the rule that
 * no password reaches a result.
 *
 * @param config The account's config: its IMAP host, user and password, and its name.
 * @param capabilities The server's capabilities as it greeted (X-GM-EXT-1 marks Gmail).
 * @param err What connect rejected with, or imapTlsError's result.
 * @return An ImapError that says to try again later when the server asked to wait; `err` as it is when its
 *   `authenticationFailed` is falsy (null and undefined included); else an ImapError,
 *   `err` its cause, naming the account, with the text: `err.message` when it is text other than "" and "Command
 *   failed", else `err.responseText` when truthy, else "the server refused the login". withGmailAdvice adds its
 *   advice for a Gmail host (imap.gmail.com or
 *   imap.googlemail.com, trimmed, in any case) or a server listing X-GM-EXT-1. Throws TypeError when `err` has
 *   `authenticationFailed` and `config` is null or undefined, or the text used is `err.responseText` and that is an
 *   object with no prototype (imapflow's is text).
 */
export function loginError<E>(config: AccountConfig, capabilities: ImapFlow["capabilities"], err: E): E | Error {
	if (isThrottled(err)) return loginWaitError(err, { user: config.imap?.user, pass: config.imap?.pass });
	if (!getErrorField(err, "authenticationFailed")) return err;
	const message = getErrorField(err, "message");
	const given = typeof message === "string" && message !== "Command failed" ? message : "";
	const text = serverText(given || getErrorField(err, "responseText") || "the server refused the login", {
		user: config.imap?.user,
		pass: config.imap?.pass,
	});
	const host = String(config.imap?.host ?? "")
		.trim()
		.toLowerCase();
	const gmail =
		host === "imap.gmail.com" || host === "imap.googlemail.com" || Boolean(capabilities?.has?.("X-GM-EXT-1"));
	return new ImapError(`Login failed for account "${accountName(config)}": ${gmail ? withGmailAdvice(text) : text}`, {
		cause: err,
	});
}

/**
 * Wait for a connection's work, but no longer than a limit: a server that keeps sending without ever answering the command
 * is never idle, so no socket timeout ends it.
 *
 * @param client The work's client, closed at the limit.
 * @param work The work. After the limit it is no longer waited for; on a closed connection it fails, unheard.
 * @param limit The limit, in ms.
 * @return A promise that settles as `work` does, or rejects with an ImapError at the limit.
 */
async function withinLimit<T>(client: Pick<ImapFlow, "close">, work: Promise<T>, limit: number): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			reject(
				new ImapError(
					`timed out: the IMAP server kept sending, but this account's read wasn't done after ${limit / 1000} s, the most ` +
						"an account gets in a read across accounts; a call for this account alone has no such limit",
				),
			);
			client.close();
		}, limit);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** The slowest line, in bytes per ms, on which withShortTimeout lets an upload finish: 512 KiB (about 4 Mbit) a second. */
const SLOWEST_UPLOAD = (512 * 1024) / 1000;

/**
 * An account's config for a connection that must not hold up what is waiting for it: a server that stops answering ends it
 * after IMAP_CONNECTION_TIMEOUT (15 s by default), not after IMAP_SOCKET_TIMEOUT (5 minutes).
 *
 * @param account The account's config, which is not changed.
 * @param upload How many bytes one command uploads (0 by default). imapflow writes them at once, which can count as
 *   silence until the last one is out, so the timeout is longer by the time they take on a slow line.
 * @return A copy with the shorter of the two timeouts as its socket timeout.
 */
export function withShortTimeout(account: AccountConfig, upload: number = 0): AccountConfig {
	const { connectionTimeout, socketTimeout } = account.imap;
	const short = connectionTimeout + Math.ceil(upload / SLOWEST_UPLOAD);
	return { ...account, imap: { ...account.imap, socketTimeout: Math.min(short, socketTimeout) } };
}

/** imapflow's own socket, undefined once the connection is closed, and time limit, which its types leave out. */
type WithSocket = { socket?: { setTimeout?: (ms: number) => unknown }; socketTimeout?: number };

/**
 * Give an open connection's server, from now on, no more time than withShortTimeout gives a new one: something is done that
 * the caller is waiting to hear of, such as a sent draft.
 *
 * @param client The connected client.
 * @param account The account's config.
 * @param upload How many bytes one command uploads.
 */
export function shortenTimeout(client: ImapFlow, account: AccountConfig, upload: number): void {
	// imapflow sets its socketTimeout on the socket once, as it connects; its own handler stays.
	const { socketTimeout } = withShortTimeout(account, upload).imap;
	const open = client as WithSocket;
	open.socket?.setTimeout?.(socketTimeout);
	// It also waits as long as a server asks for, up to half of this.
	open.socketTimeout = socketTimeout;
}

/** imapflow's STARTTLS, which its types leave out. */
type WithUpgrade = { upgradeToSTARTTLS?: () => Promise<boolean> };

/**
 * Wait for STARTTLS no longer than for the connection itself: imapflow gives the handshake 10 s, whatever is set.
 *
 * @param client The client, not connected yet.
 * @param limit The most time, in ms (IMAP_CONNECTION_TIMEOUT).
 * @return A function that gives the error to use in place of connect's own, once the time was over; null before that.
 */
function limitUpgrade(client: ImapFlow, limit: number): () => Error | null {
	const connection = client as unknown as WithUpgrade;
	const upgrade = connection.upgradeToSTARTTLS?.bind(client);
	let late: Error | null = null;
	if (upgrade)
		/** Upgrades as imapflow does, and closes the connection when the time is over. */
		connection.upgradeToSTARTTLS = async (): Promise<boolean> => {
			const timer = setTimeout(() => {
				const reason = `timed out: the server was silent for ${limit / 1000} s after STARTTLS`;
				late = Object.assign(new ImapError(reason), { tlsFailed: true });
				client.close();
			}, limit);
			try {
				return await upgrade();
			} finally {
				clearTimeout(timer);
			}
		};
	return () => late;
}

/**
 * Connect to the account's IMAP server, run `fn` with the client, and log out whatever `fn` does. TLS from the start
 * with IMAP_TLS; else, with IMAP_REQUIRE_TLS, the login only after STARTTLS (imapTlsError reports a refusal), and
 * without it imapflow's opportunistic STARTTLS. The certificate is checked unless IMAP_TLS_REJECT_UNAUTHORIZED is
 * false. The client identifies itself (IMAP ID) by name and version only. A refused login is reported by loginError,
 * a refused command later on has the server's words in its error (nameRefusals), and a connection's 'error' event is
 * printed on stderr with the password replaced (redactSecret): no password reaches a result or a log. Both are events of the log too (loggerOf). With the config's `readLimit` all of it, the connect
 * included, takes no longer than that (withinLimit).
 *
 * @param config The account's config: its IMAP settings and name.
 * @param fn What to do on the connection, given the connected client.
 * @param prepare What to do with the client before it connects.
 * @return A promise that resolves to what `fn` resolves to, once the client has logged out (or closed, when LOGOUT
 *   fails). It rejects with `fn`'s error after the same logout; or, when connect fails (nothing to log out), with
 *   imapTlsError's, imapCertificateError's or loginError's error (or the TypeError one throws), else imapflow's as it
 *   is; or with withinLimit's at the limit.
 */
export async function withImap<T>(
	config: AccountConfig,
	fn: (client: ImapFlow) => Promise<T>,
	prepare?: (client: ImapFlow) => void,
): Promise<T> {
	const requireStartTls = !config.imap.secure && config.imap.requireTls;
	const client = new ImapFlow({
		host: config.imap.host,
		port: config.imap.port,
		secure: config.imap.secure,
		// Unset is imapflow's opportunistic STARTTLS (IMAP_REQUIRE_TLS=false); true together with secure is an error.
		...(requireStartTls ? { doSTARTTLS: true } : {}),
		// imapflow types the user as required; validateConfig refuses an account without IMAP_USER at startup.
		auth: { user: config.imap.user as string, pass: config.imap.pass },
		tls: { rejectUnauthorized: config.imap.rejectUnauthorized },
		connectionTimeout: config.imap.connectionTimeout,
		socketTimeout: config.imap.socketTimeout,
		// imapflow's own log has every command with its content, which only this server's logger may decide to show.
		logger: false,
		// Sent as IMAP ID (RFC 2971) when the server advertises it (imapflow does this itself, after STARTTLS): some
		// servers (163.com and other NetEase hosts) refuse SELECT from a client that hasn't identified itself. Only the
		// name and version: what imapflow adds of its own (vendor and support-url, and from 2.14 on the operating system and
		// its version) is cleared, since an empty value isn't sent. A field that a later imapflow adds must be cleared here
		// too; a test shows it. imapflow's type has false for a cleared field, not the null given here.
		clientInfo: {
			name: "imap-email-mcp",
			version: VERSION,
			vendor: null,
			"support-url": null,
			os: null,
			"os-version": null,
		} as unknown as IdInfoObject,
	});
	prepare?.(client);
	noteWaits(client);
	const upgradeError = limitUpgrade(client, config.imap.connectionTimeout);
	// An 'error' event with no listener would crash the process. The awaited command reports the
	// failure to the caller; the event is logged to stderr for the operator, an echoed password replaced as in
	// loginError.
	const logger = loggerOf(config);
	client.on("error", (err) => {
		const reason = redactSecret(err?.message || err, { user: config.imap.user, pass: config.imap.pass });
		logger.write(
			"error",
			"imap_connection_error",
			() => ({ account: accountName(config), ...getErrorKind(err), reason }),
			`[imap-email-mcp] IMAP connection error: ${reason}`,
		);
	});
	/**
	 * The connection's whole work: the login, `fn`, and the logout.
	 *
	 * @return withImap's promise, but for the limit.
	 */
	const run = async (): Promise<T> => {
		try {
			await client.connect();
		} catch (reason) {
			const err = upgradeError() ?? reason;
			if (wasLostWaiting(client)) throw loginWaitError(err, { user: config.imap.user, pass: config.imap.pass });
			const failure = requireStartTls ? imapTlsError(client, err) : imapCertificateError(err);
			const refused = loginError(config, client.capabilities, failure);
			if (getErrorField(failure, "authenticationFailed"))
				logger.write("warn", "login_refused", () => ({
					account: accountName(config),
					protocol: "imap",
					reason: String(getErrorField(refused, "message")),
				}));
			throw refused;
		}
		quoteFolderNames(client);
		nameRefusals(client, { user: config.imap.user, pass: config.imap.pass });
		openSharedFolders(client);
		try {
			return await fn(client);
		} catch (err) {
			throw lostError(client, err);
		} finally {
			await client.logout().catch(() => client.close());
		}
	};
	const { readLimit } = config.imap;
	return readLimit === undefined ? run() : withinLimit(client, run(), readLimit);
}

/**
 * The most time, in ms, that a tool which changes or sends something waits on one connection when the server asks for it. Many
 * clients give up on a call after 60 s, and a second call then copies or sends the email again.
 */
const MAX_CHANGE_WAIT = 5000;

/** imapflow's wait after a command that the server asks to wait for, which its types leave out. */
type WithWait = { throttleWait?: (ms: number) => Promise<boolean> };

/**
 * Wait no longer than MAX_CHANGE_WAIT on a connection, all its waits together, however long the server asks for. The command
 * fails as after the whole wait, and its error says to try again in a few minutes. A FETCH is tried up to 4 times, with a wait
 * after each and before the next.
 *
 * @param client The client, not connected yet: a login can be asked to wait too.
 */
export function limitWaits(client: ImapFlow): void {
	const connection = client as unknown as WithWait;
	const wait = connection.throttleWait?.bind(client);
	let left = MAX_CHANGE_WAIT;
	/** The same wait, but no longer than what is left. */
	const shorter = (ms: number): Promise<boolean> => {
		const taken = Math.min(Math.max(ms, 0), left);
		left -= taken;
		return wait!(taken);
	};
	if (wait) connection.throttleWait = shorter;
}

/**
 * withImap for a tool that changes or sends something: its answer must come before the client gives up (limitWaits).
 *
 * @param config The account's config.
 * @param fn What to do on the connection, given the connected client.
 * @return withImap's promise.
 */
export const withImapChange = <T>(config: AccountConfig, fn: (client: ImapFlow) => Promise<T>): Promise<T> =>
	withImap(config, fn, limitWaits);

/**
 * The special folders' roles: each one's SPECIAL-USE flag (RFC 6154) and the common names it is found by on a server
 * without the flag, in lower case. Its keys are SpecialFolder's values.
 */
const SPECIAL = {
	drafts: { use: "\\Drafts", names: ["drafts", "draft", "draft messages"] },
	sent: { use: "\\Sent", names: ["sent", "sent items", "sent messages", "sent mail"] },
	trash: { use: "\\Trash", names: ["trash", "deleted items", "deleted messages", "bin", "deleted"] },
};

/**
 * A special folder's role: drafts, sent or trash. SPECIAL's keys, derived from it, so a role added there is one here
 * (and the config's `folders`, keyed by it, must then have it). `src/types/index.ts` re-exports it.
 */
export type SpecialFolder = keyof typeof SPECIAL;

/**
 * Find the Drafts/Sent/Trash folder: env override, then SPECIAL-USE, then common names. Without the override it is always one
 * of the account's own: mail must never be saved in, or deleted to, a folder that others see.
 *
 * @param client The connected client; LIST is sent only when no override is set.
 * @param config The account's config, for its folder overrides.
 * @param kind The role.
 * @return The override when it is set (truthy); else the path of the first selectable folder listed (no \Noselect, in
 *   any letter case) with the role's SPECIAL-USE flag, as listed (an empty path too: requireSpecialFolder refuses it);
 *   else of the selectable folder whose name is one of the role's common names in any case, the one with the fewest
 *   path parts first (a top-level folder, then one directly under INBOX), in the listed order among equals; null when
 *   no name matches (or the first name match's path is empty). Rejects with LIST's error.
 */
export async function resolveSpecialFolder(
	client: Pick<ImapFlow, "list">,
	config: Pick<AccountConfig, "folders">,
	kind: SpecialFolder,
): Promise<string | null> {
	if (config.folders[kind]) return config.folders[kind];
	return pickSpecialFolder(client, await client.list(), kind);
}

/**
 * The folder of a role among those that are listed, without the override: resolveSpecialFolder's choice.
 *
 * @param client The connected client, for whose a folder is.
 * @param listed The folders, as client.list() gave them.
 * @param kind The role to look for.
 * @return The folder's path as listed; null when none has the role.
 */
export function pickSpecialFolder(client: object, listed: readonly ListResponse[], kind: SpecialFolder): string | null {
	const boxes = listed.filter((b) => !hasFlag(b.flags, "\\Noselect") && ownerOf(client, b.path) === undefined);
	const byUse = boxes.find((b) => b.specialUse === SPECIAL[kind].use);
	if (byUse) return byUse.path;
	const byName = boxes.filter((b) => SPECIAL[kind].names.includes(String(b.name).toLowerCase()));
	// Prefer a top-level folder, then one directly under INBOX.
	byName.sort((a, b) => a.path.split(a.delimiter || "/").length - b.path.split(b.delimiter || "/").length);
	return byName[0]?.path || null;
}

/**
 * Find the special folder as resolveSpecialFolder does, for a tool that can't go on without it.
 *
 * @param client The connected client.
 * @param config The account's config, for its folder overrides.
 * @param kind The role.
 * @return The folder's path (never empty). Rejects with InputError naming the role and its IMAP_<ROLE>_FOLDER setting
 *   when none is found, and as resolveSpecialFolder rejects.
 */
export async function requireSpecialFolder(
	client: Pick<ImapFlow, "list">,
	config: Pick<AccountConfig, "folders">,
	kind: SpecialFolder,
): Promise<string> {
	const path = await resolveSpecialFolder(client, config, kind);
	if (!path) {
		throw new InputError(
			`Could not find the ${kind} folder. Set IMAP_${kind.toUpperCase()}_FOLDER to its name (see list_folders).`,
		);
	}
	return path;
}

/**
 * Whether folder names `a` and `b` name the same mailbox on this server (R2.2, DG1, DG3), so no check that refuses a
 * folder (Trash for a delete, the source for a move) can be passed by another spelling of it. Each is compared as
 * the server is asked for it (resolveFolder: the personal namespace's prefix added where missing, as `INBOX.` on Courier or
 * a cPanel Dovecot, and INBOX in any case). Names that differ only in case are the same mailbox unless the server lists
 * both (a case-sensitive server with two such folders): a server that ignores case (Exchange, Gmail's labels) opens
 * either for the other. A LIST is sent only for that last question.
 *
 * @param client The connected client, for its namespace and LIST.
 * @param a One folder name.
 * @param b The other.
 * @return True when both normalize to the same path, or to paths that differ only in case and the server doesn't
 *   list both; false otherwise. Rejects with LIST's error, and as resolveFolder rejects.
 */
export async function sameFolder(client: ImapFlow, a: string, b: string): Promise<boolean> {
	const x = await resolveFolder(client, a);
	const y = await resolveFolder(client, b);
	if (x === y) return true;
	if (x.toLowerCase() !== y.toLowerCase()) return false;
	if (ownerOf(client, x) || ownerOf(client, y)) return !(await areBothFolders(client, x, y));
	const listed = new Set((await client.list()).map((box) => box.path));
	return !(listed.has(x) && listed.has(y));
}

/**
 * The listed folder that a setting's folder name means, as sameFolder compares names: as the server is asked for it, and
 * without regard to case when no listed folder has the name as written.
 *
 * @param client The connected client, for its namespace.
 * @param listed The folders' paths, as LIST gave them.
 * @param name The folder, as the setting has it.
 * @return A promise of the folder's path as listed; undefined when none is it. Rejects as resolveFolder rejects.
 */
export async function listedFolder(
	client: ImapFlow,
	listed: readonly string[],
	name: string,
): Promise<string | undefined> {
	const path = await resolveFolder(client, name);
	return listed.find((p) => p === path) ?? listed.find((p) => p.toLowerCase() === path.toLowerCase());
}

/**
 * A capability, counting the extensions RFC 9051 Appendix E folds into IMAP4rev2 (MOVE and UIDPLUS among them):
 * a rev2-only server needn't list them. This is the check imapflow's own messageMove and messageDelete use.
 *
 * @param client The connected client.
 * @param name The capability, in upper case as imapflow keeps them.
 * @return True when the server lists it, or it is one RFC 9051 folds in and IMAP4rev2 is enabled; false otherwise,
 *   and for a client without a capabilities map.
 */
export function hasCap(client: ImapFlow, name: string): boolean {
	if (!client.capabilities) return false;
	return hasCapability(client, name);
}

/**
 * The UIDs of a search that are lower than one.
 *
 * @param uids The search's UIDs: `<from>:*`, or single ones with commas between them.
 * @param below The UID.
 * @return Those below it, as a search takes them; `""` when there are none, and undefined for another form.
 */
function uidsBelow(uids: string, below: number): string | undefined {
	const from = /^(\d+):\*$/.exec(uids)?.[1];
	if (from !== undefined) return Number(from) < below ? `${from}:${below - 1}` : "";
	if (!/^\d+(,\d+)*$/.test(uids)) return undefined;
	return uids
		.split(",")
		.filter((uid) => Number(uid) < below)
		.join(",");
}

/** The most commands one search is sent as, on a server that searches a part of the folder at a time. */
const MAX_SEARCH_PARTS = 100;

/** searchUids' options: `strict`, to reject an OK that comes without the answer; `onPart`, called when only a part was searched. */
type SearchUidsOptions = { strict?: true; onPart?: () => void };

/**
 * UID SEARCH that treats a server refusal as an error, never as "no matches".
 *
 * @param client The connected client, with `folder` open.
 * @param query The search, as imapflow takes it.
 * @param folder The open folder's name, for the error.
 * @param options `strict` and `onPart`. A server may search only the newest emails of a large folder (MESSAGELIMIT, RFC 9738):
 *   without `onPart` the others are then asked for too.
 * @return The UIDs found (empty for no matches). Rejects with an ImapError naming the folder, with the server's words, when
 *   it refuses the search (imapflow's false) or no folder is open (its undefined), and, without `onPart`, when it
 *   searches only a part and the rest can't be asked for;
 *   with imapflow's error otherwise.
 */
export async function searchUids(
	client: Pick<ImapFlow, "search"> & Partial<Pick<ImapFlow, "on" | "off">>,
	query: SearchObject,
	folder: string,
	{ strict, onPart }: SearchUidsOptions = {},
): Promise<number[]> {
	const all: number[] = [];
	let part: { uid?: number | undefined } | undefined;
	/** Notes down to which UID the server has searched. */
	const notePart = (limit: { uid?: number | undefined }): void => {
		part = limit;
		onPart?.();
	};
	client.on?.("messageLimit", notePart);
	try {
		let rest: SearchObject | null = query;
		let below = Infinity;
		for (let parts = 0; rest && parts < MAX_SEARCH_PARTS; parts++) {
			part = undefined;
			const uids: number[] | false | undefined = await client.search(rest, {
				uid: true,
				...(strict ? { strict } : {}),
			});
			if (!uids) throw new ImapError(`The server refused to search "${folder}"${serverSaid(client, "SEARCH")}`);
			for (const uid of uids) all.push(uid);
			const { uid: lowest } = (part ?? {}) as { uid?: number };
			if (!part || onPart) return [...new Set(all)];
			// Without a lower UID than before there is nothing to go on from.
			if (lowest === undefined || lowest >= below) break;
			below = lowest;
			const older = uidsBelow(String(query.uid ?? "1:*"), below);
			if (older === undefined) break;
			if (older === "") return [...new Set(all)];
			rest = { ...query, uid: older };
		}
		throw new ImapError(`The server searched only a part of "${folder}": too many emails for it`);
	} finally {
		client.off?.("messageLimit", notePart);
	}
}
