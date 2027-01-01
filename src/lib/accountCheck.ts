/**
 * IMAP Email MCP Server (Enterprise Fork): whether an account works (B86): its IMAP login, what the server can do, its folders
 * and its space, and its SMTP login. It opens no folder and reads no message.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { getErrorMessage, ImapError } from "./errors.ts";
import {
	hasCap,
	resolveSpecialFolder,
	type SpecialFolder,
	withImap,
	withShortTimeout,
	listedFolder,
} from "./imapClient.ts";
import { askedToWait, serverSaid, wasRefused } from "./refusals.ts";
import { sentCopySkipped } from "./send.ts";
import { resolveFolder } from "./sharedFolders.ts";
import { checkSmtp, type Encryption } from "./smtpClient.ts";

/** What became of a login. A server that offers none (SMTP only) takes email without it. */
type Login = "accepted" | "failed" | "not offered";

/** One server's part: the login, how long it took from the first connection on, and how the connection is encrypted. */
type ServerCheck = {
	login: Login;
	ms: number;
	encryption?: Encryption;
};

/** The mailbox's space, in bytes, as the server counts it. */
type Quota = { used_bytes: number; limit_bytes?: number; used_percent?: number };

/** check_account's result. `ok` is false when there are `problems`, each in words, with what to do where that is known. */
export type AccountCheck = {
	ok: boolean;
	problems?: string[];
	imap: ServerCheck & { capabilities?: string[] };
	quota?: Quota;
	/** Why `quota` isn't there, where the server has it but didn't tell it. */
	quota_unavailable?: string;
	folders?: Record<SpecialFolder, string | null>;
	/** Only where sending is on: what becomes of the copy of a sent email. */
	sent_copy?: string;
	/** Only where sending is on. */
	smtp?: ServerCheck;
};

/** The capabilities that something here depends on, in the result's order. */
const CAPABILITIES = ["IDLE", "UIDPLUS", "MOVE", "SORT", "QUOTA", "X-GM-EXT-1", "CONDSTORE"] as const;

/** Each special folder, and what doesn't work without it. */
const FOLDER_USES: Record<SpecialFolder, string> = {
	drafts: "the tools for drafts don't work",
	sent: "no copy of a sent email is saved",
	trash: "delete_email can't move email to Trash",
};

/**
 * The time since a moment.
 *
 * @param start The moment, from performance.now().
 * @return Whole milliseconds.
 */
const since = (start: number): number => Math.round(performance.now() - start);

/**
 * How the IMAP connection is encrypted.
 *
 * @param client The connected client.
 * @param isSecure Whether the connection started with TLS (IMAP_TLS).
 * @return Its encryption.
 */
function encryptionOf(client: Pick<ImapFlow, "secureConnection">, isSecure: boolean): Encryption {
	if (isSecure) return "tls_from_start";
	return client.secureConnection ? "starttls" : "none";
}

/**
 * How much of the mailbox's space is used, when the server says so.
 *
 * @param client The connected client.
 * @return A promise of the space, or of why it isn't known; of nothing when the server has no quota for the mailbox. Rejects
 *   when the connection ends.
 */
async function quotaOf(client: ImapFlow): Promise<Pick<AccountCheck, "quota" | "quota_unavailable">> {
	const answer = await client.getQuota();
	// imapflow gives a lost connection, a server that stops answering and a refusal all as just false.
	const wait = askedToWait(client, "GETQUOTAROOT") ?? askedToWait(client, "GETQUOTA");
	if (!client.usable)
		throw new ImapError(
			`the connection was lost while the server was asked for the mailbox's space${wait ? `. ${wait.message}` : ""}`,
		);
	if (wait) return { quota_unavailable: wait.message };
	const refused = (["GETQUOTAROOT", "GETQUOTA"] as const).find((command) => wasRefused(client, command));
	if (refused) return { quota_unavailable: `the mail server refused to tell it${serverSaid(client, refused)}` };
	const { usage, limit } = (answer && answer.storage) || {};
	if (usage === undefined) return {};
	return {
		quota: {
			used_bytes: usage,
			...(limit === undefined ? {} : { limit_bytes: limit }),
			...(limit ? { used_percent: Math.round((usage / limit) * 100) } : {}),
		},
	};
}

/**
 * The folder that each special use resolves to, as the other tools find it. Each is asked for its number of emails: one that a
 * setting names may not be there, and one that the server lists may not open.
 *
 * @param client The connected client.
 * @param config The account's config: its folder settings, and whether sending is on.
 * @param problems Gets a line for each folder that is missing and needed.
 * @param needsSent Whether a copy of sent email goes to Sent.
 * @return A promise of the folders, null for one that wasn't found. Rejects when the connection ends.
 */
async function foldersOf(
	client: ImapFlow,
	config: AccountConfig,
	problems: string[],
	needsSent: boolean,
): Promise<Record<SpecialFolder, string | null>> {
	const folders: Record<SpecialFolder, string | null> = { drafts: null, sent: null, trash: null };
	let paths: string[] | undefined;
	for (const kind of Object.keys(FOLDER_USES) as SpecialFolder[]) {
		const setting = `IMAP_${kind.toUpperCase()}_FOLDER`;
		const path = await resolveSpecialFolder(client, config, kind);
		folders[kind] = path;
		if (!path) {
			if (kind !== "sent" || needsSent)
				problems.push(
					`No ${kind} folder was found, so ${FOLDER_USES[kind]}: set ${setting} (list_folders has the names)`,
				);
			continue;
		}
		// imapflow throws only for a folder that isn't there; every other refusal is its `false`.
		const status = await client.status(await resolveFolder(client, path), { messages: true }).catch((err: unknown) => {
			if (!client.usable) throw err;
			return false as const;
		});
		if (status && status.messages !== undefined) {
			// As the server has it, such as INBOX.Sent for Sent, and in its own letter case.
			if (config.folders[kind]) {
				paths ??= (await client.list()).map((box) => box.path);
				folders[kind] = (await listedFolder(client, paths, path)) ?? status.path;
			}
			continue;
		}
		folders[kind] = null;
		if (kind === "sent" && !needsSent) continue;
		problems.push(
			`${config.folders[kind] ? setting : `The ${kind} folder`} is "${path}", which the mail server couldn't open${serverSaid(client, "STATUS")}, so ${FOLDER_USES[kind]} (list_folders has the names)`,
		);
	}
	return folders;
}

/**
 * Check the IMAP side: log in, then ask for the capabilities, the space and the folders.
 *
 * @param config The account's config.
 * @param problems Gets a line for everything that is wrong.
 * @return A promise of what is known: only `imap` when the login failed, and what was asked before it when a later step failed.
 */
async function checkImap(config: AccountConfig, problems: string[]): Promise<Omit<AccountCheck, "ok">> {
	const start = performance.now();
	const known: Omit<AccountCheck, "ok"> = { imap: { login: "failed", ms: 0 } };
	try {
		await withImap(withShortTimeout(config), async (client) => {
			known.imap = {
				login: "accepted",
				ms: since(start),
				encryption: encryptionOf(client, config.imap.secure),
				capabilities: CAPABILITIES.filter((name) => hasCap(client, name)),
			};
			const skipped = config.allowSend ? sentCopySkipped(config, client) : null;
			const folders = await foldersOf(client, config, problems, config.allowSend && !skipped);
			known.folders = folders;
			if (config.allowSend) known.sent_copy = skipped ?? (folders.sent ? `saved to "${folders.sent}"` : "not saved");
			Object.assign(known, await quotaOf(client));
		});
	} catch (err) {
		problems.push(`IMAP: ${getErrorMessage(err)}`);
		if (known.imap.login === "failed") known.imap.ms = since(start);
	}
	return known;
}

/**
 * Check the SMTP side: log in and leave again. Nothing is sent.
 *
 * @param config The account's config.
 * @param problems Gets a line when the login fails.
 * @return A promise of what is known.
 */
async function checkSending(config: AccountConfig, problems: string[]): Promise<ServerCheck> {
	const start = performance.now();
	try {
		const { encryption, isLoggedIn } = await checkSmtp(config, config.imap.connectionTimeout);
		return {
			login: isLoggedIn ? "accepted" : "not offered",
			ms: since(start),
			encryption,
		};
	} catch (err) {
		problems.push(`SMTP: ${getErrorMessage(err)}`);
		return { login: "failed", ms: since(start) };
	}
}

/**
 * Check an account, both servers at the same time. A server that is silent for IMAP_CONNECTION_TIMEOUT ends its part.
 *
 * @param config The account's config. The SMTP server is only asked with ALLOW_SEND.
 * @return A promise of the result. A login that fails is in it, and never a rejection.
 */
export async function checkAccount(config: AccountConfig): Promise<AccountCheck> {
	const [imapProblems, smtpProblems]: [string[], string[]] = [[], []];
	const [known, smtp] = await Promise.all([
		checkImap(config, imapProblems),
		config.allowSend ? checkSending(config, smtpProblems) : undefined,
	]);
	const problems = [...imapProblems, ...smtpProblems];
	return {
		ok: problems.length === 0,
		...(problems.length ? { problems } : {}),
		...known,
		...(smtp ? { smtp } : {}),
	};
}
