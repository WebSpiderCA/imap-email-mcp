/**
 * IMAP Email MCP Server (Enterprise Fork): after the SMTP send: the Sent copy (SMTP_SAVE_SENT), and send_draft's
 * envelope and re-stamped headers.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";
import type { AddressObject, EmailAddress, ParsedMail } from "mailparser";

import type { AccountConfig } from "../types/index.ts";
import type { replyContext } from "./compose.ts";
import { ImapError, InputError } from "./errors.ts";
import { openFolder, saveMessage } from "./folderCommands.ts";
import { dateValue, hasFlag, shortText } from "./format.ts";
import { THREAD_ID } from "./headerThread.ts";
import { requireSpecialFolder, searchUids } from "./imapClient.ts";
import { headerValues, unreadEntries, writtenId } from "./message.ts";
import { extractMessageIds, messageIdOf } from "./messageIds.ts";
import { fetchByUid } from "./messageParts.ts";
import { halfQuoted, senderAddress } from "./recipients.ts";
import type { RecipientField } from "./recipients.ts";
import { askedToWait, lostError, messageWithoutAdvice, serverSaid, wasRefused } from "./refusals.ts";
import { parseUid } from "./validation.ts";

/** The most characters (code points) of a stored recipient that a refusal quotes. */
export const MAX_QUOTED_NAME = 200;

/** What markAnswered uses of imapflow's client: fetchAll is for fetchByUid, and search for searchUids. */
type AnsweredClient = Pick<ImapFlow, "mailboxOpen" | "search" | "fetchAll" | "messageFlagsAdd" | "usable">;

/** The client markAnsweredById flags with: markAnswered's. */
type AnsweredByIdClient = AnsweredClient;

/** The client appendSent files the copy with: imapflow's, of which list (requireSpecialFolder) and append are used. */
type AppendClient = Pick<ImapFlow, "list" | "append">;

/** The client whose server ID imapServerSavesSent reads: imapflow's `serverInfo` (null until the server answered ID). */
type ServerInfoClient = Pick<ImapFlow, "serverInfo">;

/** The original a sent reply answers (B25): replyContext's `target`, its folder, UID and UIDVALIDITY as read then. */
type ReplyTarget = Awaited<ReturnType<typeof replyContext>>["target"];

/** markAnswered's result: `set`, `failed: <why>`, or `may be set: <why>` when that couldn't be found out. */
type AnsweredStatus = "set" | `failed: ${string}` | `may be set: ${string}`;

/**
 * markAnsweredById's result for a draft that is a reply: markAnswered's, or nothing flagged and why: its In-Reply-To
 * can't be searched for or matches too many (`not set: <why>`), no message has the ID, or more than one has it.
 */
type AnsweredByIdStatus =
	AnsweredStatus | `not set: ${string}` | "not found in INBOX" | "more than one message in INBOX has that Message-ID";

/** Why sentCopySkipped files no copy: SMTP_SAVE_SENT=false, or a provider (or server) that files sent mail itself. */
type SentCopySkip = "skipped (SMTP_SAVE_SENT=false)" | "skipped (provider files sent mail itself)";

/** What sentCopySkipped reads of the config: SMTP_SAVE_SENT (`saveSent`) and the SMTP host. */
type SentCopyConfig = Pick<AccountConfig, "saveSent"> & { smtp: Pick<AccountConfig["smtp"], "host"> };

/** A stored message split by splitHeaders: the header block as latin1 text, and the rest as the stored bytes. */
type SplitMessage = { header: string; rest: Buffer };

/** restamp's options: `keepBcc`, whether the Bcc fields stay (the Sent copy keeps them; the message sent never does). */
type RestampOptions = { keepBcc: boolean };

/** What envelopeRecipients reads of a parsed message: mailparser's To, Cc and Bcc. */
type RecipientHeaders = Pick<ParsedMail, "to" | "cc" | "bcc">;

/**
 * The result for an \Answered flag that the server didn't set. The email has gone out: no advice to try again.
 *
 * @param client The connection's client.
 * @return `failed: ` and why; or that it may be set, when the connection was lost.
 */
function flagRefused(client: Pick<ImapFlow, "usable">): AnsweredStatus {
	const wait = askedToWait(client, "STORE");
	// The server may have set it before the connection was lost.
	if (!wait && !client.usable && !wasRefused(client, "STORE"))
		return "may be set: the connection was lost while the flag was being set";
	return `failed: ${wait ? messageWithoutAdvice(wait) : `the server refused to set the flag${serverSaid(client, "STORE")}`}`;
}

/**
 * Set \Answered on one email of the open folder, and read its flags afterwards: a server says OK for one that is gone too.
 *
 * @param client The connected client, with the folder open read-write.
 * @param uid The email's UID, already through parseUid.
 * @param folder The folder, for the result.
 * @return A promise of what came of it. Rejects with imapflow's error when the STORE rejects on a connection that is still there.
 */
async function setAnswered(client: AnsweredClient, uid: number, folder: string): Promise<AnsweredStatus> {
	let isSet: boolean;
	try {
		isSet = await client.messageFlagsAdd(String(uid), ["\\Answered"], { uid: true });
	} catch (err) {
		if (client.usable) throw err;
		return flagRefused(client);
	}
	if (!isSet) return flagRefused(client);
	try {
		const [email] = await fetchByUid(client, [uid], { flags: true });
		if (!email) return `may be set: UID ${uid} is no longer in "${folder}"`;
		if (!email.flags) return "may be set: the mail server didn't say which flags the email has now";
		return hasFlag(email.flags, "\\Answered")
			? "set"
			: "failed: the mail server took the change, but the email isn't marked";
	} catch (err) {
		return `may be set: it couldn't be checked that the email is marked: ${messageWithoutAdvice(lostError(client, err))}`;
	}
}

/**
 * B25: set \Answered on the original a sent reply answered (send_email's reply_to_uid): `target` is replyContext's
 * { folder, uid, uidValidity, path }. The folder is opened read-write; another folder under that name, a changed UIDVALIDITY
 * (the UID may now be another message) or a UID no longer there flags nothing. Then one UID STORE +FLAGS (\Answered) on that one UID: the other
 * flags are left as they are. 'set', 'may be set: <why>', or 'failed: <why>'. Never throws: the mail has already gone out.
 *
 * @param client The connected client; the target's folder is opened read-write on it.
 * @param target The original: its folder, its UID (through parseUid before anything is sent, so only a single
 *   validated UID reaches the SEARCH and the STORE) and its folder's UIDVALIDITY when it was read (undefined: the server
 *   gave none), and its path then (the same).
 * @return A promise of `set` once the STORE succeeded and the email is still there; `may be set: <why>` when one of these isn't
 *   known (setAnswered); else `failed: <why>`: the folder is another one, the UIDVALIDITY (compared as text)
 *   changed, the UID is no longer in the folder, or the server refused the flag, each in its own sentence; and
 *   `failed: <the error's message>` (or the thrown value as `String` writes it) when parseUid refuses the UID, the
 *   open, SEARCH or STORE fails, or `target` is null or undefined. Never rejects.
 */
export async function markAnswered(client: AnsweredClient, target: ReplyTarget): Promise<AnsweredStatus> {
	try {
		const uid = parseUid(target.uid);
		const box = await openFolder(client, target.folder, { isCompared: true });
		if (target.path !== undefined && box.path !== target.path) {
			return `failed: "${target.folder}", where the email was read, isn't there any more`;
		}
		if (String(box?.uidValidity ?? "") !== String(target.uidValidity ?? "")) {
			return `failed: the UIDVALIDITY of "${target.folder}" changed, so UID ${uid} may now be another message`;
		}
		if (!(await searchUids(client, { uid: String(uid) }, target.folder)).includes(uid)) {
			return `failed: UID ${uid} is no longer in "${target.folder}"`;
		}
		return await setAnswered(client, uid, target.folder);
	} catch (err) {
		return `failed: ${messageWithoutAdvice(err)}`;
	}
}

/**
 * The most matches of a draft's In-Reply-To whose envelopes are read (SEARCH HEADER matches a substring, so a
 * malformed Message-ID that contains the ID matches too); more is "not set: ... too many to check".
 */
const MAX_ANSWERED_MATCHES = 500;

/** How many of those matches' envelopes are read at a time, until two exact ones are found. */
const ANSWERED_BATCH = 100;

/**
 * B25: set \Answered on the message a sent draft replies to, found by the draft's In-Reply-To in INBOX only (`parsed`,
 * the draft's headers as mailparser reads them). Undefined when the draft has no In-Reply-To (not a reply: nothing is
 * done). Its first ID must pass get_thread's THREAD_ID before it reaches a SEARCH; then UID SEARCH HEADER Message-ID
 * in INBOX, opened read-write, and of what it finds (a substring match, at most MAX_ANSWERED_MATCHES, read
 * ANSWERED_BATCH at a time) only the messages whose Message-ID is exactly that ID count. Exactly one: UID STORE +FLAGS
 * (\Answered) on it ('set', 'may be set: <why>', or 'failed: <why>'); none, more than one or too many matches to check: nothing is flagged
 * and the result says why. Never throws: the mail has already gone out.
 *
 * @param client The connected client; INBOX is opened read-write on it.
 * @param parsed The draft as mailparser parsed its headers: `headers` (whether In-Reply-To is there), `headerLines` (the
 *   header as it is written, for an ID that mailparser would decode) and `inReplyTo` (else the header's value). The draft's text is untrusted: its ID is only matched (THREAD_ID) and compared.
 * @return A promise of undefined when there are no headers or no In-Reply-To header (nothing is sent); `not set: the
 *   draft's In-Reply-To is not a Message-ID that can be searched for` when its first ID is missing or fails THREAD_ID
 *   (nothing is sent); `not set: more than MAX_ANSWERED_MATCHES ...` when the SEARCH finds more; `not found in
 *   INBOX` or `more than one message in INBOX has that Message-ID` when no or several envelopes have exactly that ID
 *   (a duplicated or unasked-for row never counts: fetchByUid); `set` once the STORE on the one match succeeded, `may be set: <why>` as
 *   setAnswered says it,
 *   `failed: the server refused to set the flag` when it is refused; `failed: <the error's message>` (or the thrown
 *   value as `String` writes it) when the open, SEARCH, FETCH or STORE fails, or the match's UID fails parseUid.
 *   Rejects with TypeError, before anything is sent, when `parsed` is null or undefined, its `headers` is set but not
 *   a Map, or its In-Reply-To is a value `String` can't convert (mailparser gives none of these).
 */
export async function markAnsweredById(
	client: AnsweredByIdClient,
	parsed: Pick<ParsedMail, "headers" | "headerLines" | "inReplyTo">,
): Promise<AnsweredByIdStatus | undefined> {
	if (!parsed.headers?.has("in-reply-to")) return undefined;
	const id = extractMessageIds(
		writtenId(parsed, "in-reply-to", parsed.inReplyTo) ?? parsed.headers.get("in-reply-to"),
	)[0];
	if (!id || !THREAD_ID.test(id))
		return "not set: the draft's In-Reply-To is not a Message-ID that can be searched for";
	try {
		await openFolder(client, "INBOX");
		const uids = (await searchUids(client, { header: { "message-id": id } }, "INBOX")).sort((a, b) => a - b);
		if (uids.length > MAX_ANSWERED_MATCHES) {
			return `not set: more than ${MAX_ANSWERED_MATCHES} messages in INBOX have a Message-ID containing that ID, too many to check`;
		}
		const exact: number[] = [];
		for (let i = 0; i < uids.length && exact.length < 2; i += ANSWERED_BATCH) {
			// One row per UID asked for (fetchByUid): a duplicated or unsolicited row never counts as a second match.
			for (const row of await fetchByUid(client, uids.slice(i, i + ANSWERED_BATCH), { envelope: true })) {
				if (messageIdOf(row) === id) exact.push(row.uid);
			}
		}
		if (!exact.length) return "not found in INBOX";
		if (exact.length > 1) return "more than one message in INBOX has that Message-ID";
		const uid = parseUid(exact[0]);
		return await setAnswered(client, uid, "INBOX");
	} catch (err) {
		return `failed: ${messageWithoutAdvice(err)}`;
	}
}

/**
 * Whether the SMTP host is one of the providers that file sent mail in Sent themselves (Gmail, Microsoft 365 and
 * Outlook.com): the host is the domain, or ends in `.` and the domain, in any case.
 *
 * @param host The SMTP host (SMTP_HOST, else IMAP_HOST); undefined when unset.
 * @return True for those hosts; false for any other, and when it is unset or empty.
 */
function providerSavesSent(host: string | undefined): boolean {
	return /(^|\.)(gmail\.com|googlemail\.com|office365\.com|outlook\.com|hotmail\.com|live\.com)$/i.test(host || "");
}

/** How much of the IMAP server's ID name is read (the server's own text, so bounded): spaces and "proton" must fit in it. */
export const SERVER_ID_NAME_CHARS = 200;

/**
 * Whether the IMAP server's ID (imapflow's serverInfo, set when the server answered ID) names Proton Mail Bridge,
 * which files sent mail itself: the name, trimmed, starts with "proton" in any case (D17), so a name that merely
 * contains it ("Not Proton") doesn't count. The ID is the server's own text: it is only tested here, on a bounded
 * prefix, and is never shown in a result or used to pick a folder, path or recipient.
 *
 * @param client The IMAP connection, or null when there is none yet.
 * @return True when its ID's name is a string whose first SERVER_ID_NAME_CHARS characters, trimmed, start with
 *   "proton"; false without a client or serverInfo, and when the name is missing or not a string.
 */
function imapServerSavesSent(client: ServerInfoClient | null): boolean {
	const name = client?.serverInfo?.name;
	return typeof name === "string" && /^proton/i.test(name.slice(0, SERVER_ID_NAME_CHARS).trim());
}

/**
 * Why sent mail isn't filed in Sent here (SMTP_SAVE_SENT, or a provider that files it itself), or null to file it.
 * With `client`, the IMAP connection that would write the copy, auto also skips for a server whose ID is Proton's.
 *
 * @param config The account's config: SMTP_SAVE_SENT (`saveSent`) and the SMTP host.
 * @param client The IMAP connection that would write the copy (its server ID is read), or null (the default) to
 *   decide on the settings alone.
 * @return Null to file a copy: SMTP_SAVE_SENT=true, or auto when neither the SMTP host nor the server's ID is one
 *   that files sent mail itself. `skipped (SMTP_SAVE_SENT=false)` for false; `skipped (provider files sent mail
 *   itself)` for auto otherwise, and for any other value (validateConfig refuses them, so the server never has one).
 *   Throws TypeError when `config` or its `smtp` is null or undefined.
 */
export function sentCopySkipped(config: SentCopyConfig, client: ServerInfoClient | null = null): SentCopySkip | null {
	const providerSaves = providerSavesSent(config.smtp.host) || imapServerSavesSent(client);
	const save = config.saveSent === "true" || (config.saveSent === "auto" && !providerSaves);
	if (save) return null;
	return config.saveSent === "false" ? "skipped (SMTP_SAVE_SENT=false)" : "skipped (provider files sent mail itself)";
}

/**
 * File a sent message in the Sent folder (only there: requireSpecialFolder's `sent`), flagged \Seen, with its date as
 * the internal date.
 *
 * @param client The connected client: LIST (when IMAP_SENT_FOLDER is unset) and APPEND are sent on it.
 * @param config The account's config, for IMAP_SENT_FOLDER.
 * @param raw The message as sent (the Sent copy keeps its Bcc).
 * @param date The message's Date, the APPEND's internal date.
 * @return A promise of `saved to "<the Sent folder>"` once the APPEND succeeded. Rejects with InputError when no Sent
 *   folder is found, with LIST's error, with the APPEND's error, and with an ImapError naming the folder when the
 *   APPEND gives `false` (imapflow's answer when the connection isn't logged in).
 */
export async function appendSent(
	client: AppendClient,
	config: Pick<AccountConfig, "folders">,
	raw: Buffer,
	date: Date,
): Promise<`saved to "${string}"`> {
	const sent = await requireSpecialFolder(client, config, "sent");
	const copy = { raw, flags: ["\\Seen"], date };
	if (!(await saveMessage(client, sent, copy, `the mail server refused to save the copy in "${sent}"`)))
		throw new ImapError(`the copy was not saved to "${sent}": the IMAP connection is not logged in`);
	return `saved to "${sent}"`;
}

/**
 * A stored message's header block (through the last header's line break) as latin1 text, and the rest (the blank
 * line and the body) as the original bytes. latin1 maps each byte to one character, so the header text converts
 * back to the same bytes.
 *
 * @param source The stored message's bytes (a draft's source, as FETCHed).
 * @return The header block and the rest, which together are the source's bytes. A source that starts with a line
 *   break has no header block: `header` is empty and `rest` is the source itself. A source with no blank line (CRLF or
 *   LF) is all header: `rest` is empty. Throws TypeError when `source` is null or undefined.
 */
export function splitHeaders(source: Buffer): SplitMessage {
	const text = source.toString("latin1");
	if (/^\r?\n/.test(text)) return { header: "", rest: source };
	const m = /\r?\n(\r?\n)/.exec(text);
	if (!m) return { header: text, rest: Buffer.alloc(0) };
	// Defensive `?? ""`: the group takes part in every match, so it is never needed.
	const end = m.index + m[0].length - (m[1] ?? "").length;
	return { header: text.slice(0, end), rest: source.subarray(end) };
}

/**
 * Header fields, each with its folded continuation lines and line breaks, in order.
 *
 * @param header A header block (splitHeaders' `header`).
 * @return Each field as written: a line, then every following line that starts with a space or tab (such a line
 *   before any field is a field of its own). Lines end at LF, a CRLF kept as written; `[]` for an empty block.
 */
function headerFields(header: string): string[] {
	const fields: string[] = [];
	for (const line of header.split(/(?<=\n)/)) {
		if (/^[ \t]/.test(line) && fields.length) fields[fields.length - 1] += line;
		else if (line) fields.push(line);
	}
	return fields;
}

/**
 * A header field's name. The group takes part in every match, so the second `?.` never ends the chain.
 *
 * @param field The field, its folded lines included.
 * @return The text before its first colon, trimmed and in lower case; undefined when there is no colon or a line break
 *   comes first.
 */
const fieldName = (field: string): string | undefined => /^([^:\r\n]*):/.exec(field)?.[1]?.trim().toLowerCase();

/**
 * The header fields a mail program writes into a draft for itself, by their names in lower case: Thunderbird's folder for
 * the copy, account and identity keys and editing state, and Outlook's mark of a draft. Fcc can hold the login and the IMAP
 * host. The programs leave them out when they send the draft themselves.
 */
const PROGRAM_NOTES = /^(?:fcc|x-identity-key|x-account-key|x-unsent|x-mozilla-.*)$/;

/**
 * The stored draft as send_draft sends or files it, without PROGRAM_NOTES' fields: the Date field set to `date` (added first if there was none)
 * and, unless keepBcc, every Bcc field removed with its folded lines. Every other header and the body are the
 * stored bytes.
 *
 * @param source The stored draft's bytes.
 * @param date The send's date, written as dateValue writes it.
 * @param options `keepBcc`: false for the message sent (no recipient sees a Bcc), true for the Sent copy.
 * @return The new message: the first Date field replaced (keeping its line break, none when it was the last line
 *   without one) and every later Date field removed; a Date field added first, with the block's first line break (CRLF
 *   when it has none), when there was none. A field is a Bcc or Date field by its name before the colon, trimmed, in
 *   any case. Throws TypeError when `source` or `options` is null or undefined.
 */
export function restamp(source: Buffer, date: Date, { keepBcc }: RestampOptions): Buffer {
	const { header, rest } = splitHeaders(source);
	const newline = /\r?\n/.exec(header)?.[0] ?? "\r\n";
	const out: string[] = [];
	let dated = false;
	for (const field of headerFields(header)) {
		const name = fieldName(field);
		if (name !== undefined && PROGRAM_NOTES.test(name)) continue;
		if (name === "bcc" && !keepBcc) continue;
		if (name === "date") {
			if (!dated) out.push(`Date: ${dateValue(date)}${/\r?\n$/.exec(field)?.[0] ?? ""}`);
			dated = true;
			continue;
		}
		out.push(field);
	}
	if (!dated) out.unshift(`Date: ${dateValue(date)}${newline}`);
	return Buffer.concat([Buffer.from(out.join(""), "latin1"), rest]);
}

/**
 * The envelope recipients of a parsed message: To, Cc and Bcc, groups expanded, deduped ignoring case.
 *
 * @param parsed The message as mailparser parsed its headers. Every recipient comes from its address objects, never
 *   from display text.
 * @return Every address of every To, then Cc, then Bcc header (a repeated header's too: mailparser gives an array),
 *   group members included at any depth, each once (the first spelling kept; compared in lower case), in that order;
 *   entries without an address are left out. `[]` when there are none. Throws TypeError when `parsed` is null or
 *   undefined.
 */
export function envelopeRecipients(parsed: RecipientHeaders): string[] {
	const seen = new Map<string, string>();
	/** Adds a list's addresses to `seen`, in order, a group's members in the group's place. */
	const walk = (list: EmailAddress[] | undefined): void => {
		for (const a of list || []) {
			if (a.group) walk(a.group);
			else if (a.address && !seen.has(a.address.toLowerCase())) seen.set(a.address.toLowerCase(), a.address);
		}
	};
	// mailparser gives one address object per header, or an array of them when a header repeats
	for (const key of ["to", "cc", "bcc"] as const)
		for (const obj of ([] as AddressObject[]).concat(parsed[key] || [])) walk(obj.value);
	return [...seen.values()];
}

/**
 * Refuse a stored draft's recipient that has a name but no address, such as one that was still being typed in a mail
 * program: it is in the header that the user sees, but the email wouldn't go there, and a new version would lose it.
 * The same for a header with a quote out of place, which can hide a recipient (hasMisplacedQuote) or change its address
 * (halfQuoted).
 *
 * @param parsed The draft as mailparser parsed its headers.
 * @param uid The draft's UID, for the error.
 * @param fields The headers to check.
 * @param outcome How the error goes on, such as "nothing was sent".
 */
export function refuseNameless(
	parsed: ParsedMail,
	uid: number,
	fields: readonly RecipientField[],
	outcome: string,
): void {
	for (const field of fields) {
		const unread = unreadEntries(parsed, field)[0] ?? headerValues(parsed, field).map(halfQuoted).find(Boolean);
		if (unread === undefined) continue;
		throw new InputError(
			`Draft UID ${uid} has ${JSON.stringify(shortText(unread, MAX_QUOTED_NAME))} in ${field}, which can't be read as a ` +
				`recipient; ${outcome}. Give update_draft ${field} again, with every recipient's address`,
		);
	}
}

/**
 * The envelope sender: the address in EMAIL_FROM (never a display name).
 *
 * @param config The account's config, for EMAIL_FROM (`from`).
 * @return The first address nodemailer's addressparser finds in it (groups flattened), as written there. Throws
 *   InputError "EMAIL_FROM has no address to send from" when it holds none (or is unset), and TypeError when `config`
 *   is null or undefined.
 */
export function envelopeSender(config: Pick<AccountConfig, "from">): string {
	const address = senderAddress(config.from);
	if (!address) throw new InputError("EMAIL_FROM has no address to send from");
	return address;
}
