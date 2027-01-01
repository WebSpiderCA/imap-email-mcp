/**
 * IMAP Email MCP Server (Enterprise Fork): composing a message: MailComposer (buildRaw), replies and their quote,
 * forwards and their attachments, the signature.
 *
 * @license MIT
 */

import type {
	FetchMessageObject,
	FetchQueryObject,
	ImapFlow,
	MessageAddressObject,
	MessageEnvelopeObject,
	MessageStructureObject,
} from "imapflow";
import type { ParsedMail } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import type { MailComposerAttachment, MailComposerOptions } from "nodemailer/lib/mail-composer";
import addressparser from "nodemailer/lib/addressparser";

import { domainToASCII } from "node:url";

import type { AccountConfig, ToolArgs } from "../types/index.ts";
import { fetchAttachment, leastSize, MAX_SAVES, MIME_TYPE } from "./attachments.ts";
import type { outboxAttachments } from "./attachments.ts";
import { MAX_SEND_BYTES, MAX_SEND_MIB, NO_CONTENT_ACCESS } from "./constants.ts";
import { EncodingMismatch, InputError } from "./errors.ts";
import { riskyName, safeFileName } from "./fileNames.ts";
import { openFolder } from "./folderCommands.ts";
import {
	codePointCut,
	dateValue,
	formatAddresses,
	isMadeUp,
	READ_ADDRESSES,
	shortAddresses,
	shortText,
	withoutFinalBreaks,
} from "./format.ts";
import { MAX_HTML_CHARS, parse, readMail } from "./mailText.ts";
import { MAX_READ_BYTES, MAX_READ_MIB, unreadEntries } from "./message.ts";
import { renderMarkdown } from "./markdown.ts";
import { extractMessageIds, firstId, replyableId } from "./messageIds.ts";
import { CHARSET, messageParts, notAttachment, PART_NUMBER } from "./messageParts.ts";
import {
	addressesIn,
	flatRecipients,
	parseSender,
	recipientsArg,
	refuseUnwritable,
	ownForm,
	sameForm,
	senderAddress,
} from "./recipients.ts";
import type { Recipient, Recipients } from "./recipients.ts";
import { readSignature } from "./signatureFile.ts";
import { oneLine, optionalBool, optionalString, parseFolder, parseUid, textArg } from "./validation.ts";

/** The files read from outbox/ (attachments.ts's outboxAttachments): undefined when the call names none. */
type OutboxFiles = ReturnType<typeof outboxAttachments>;

/** messageParts' result: the body text leaves (null when there is none) and every other leaf. */
type MessageParts = ReturnType<typeof messageParts>;

/** A body text leaf of messageParts' result (its `text` or `html`). */
type BodyPart = NonNullable<MessageParts["text"]>;

/** An entry of messageParts' attachments. */
type PartAttachment = MessageParts["attachments"][number];

/** What fetchAttachment resolves to: the decoded bytes as chunks and their count, or null when nothing came. */
type FetchedAttachment = Awaited<ReturnType<typeof fetchAttachment>>;

/** The config the owner's own addresses are read from: EMAIL_FROM, SEND_AS, SMTP_USER and IMAP_USER. */
type OwnConfig = Pick<AccountConfig, "from"> &
	Partial<Pick<AccountConfig, "sendAs">> & {
		smtp: Pick<AccountConfig["smtp"], "user">;
		imap: Pick<AccountConfig["imap"], "user">;
	};

/** The config every address of the owner is read from: the account's own, and the other accounts' addresses. */
type OwnerConfig = OwnConfig & Pick<AccountConfig, "otherOwnAddresses">;

/** The config composeSignature reads: what readSignature takes (SIGNATURE_FILE and the attachment folders). */
type SignatureConfig = Parameters<typeof readSignature>[0];

/** The config mailFromArgs reads: EMAIL_FROM (the From and the owner's addresses), the logins and the signature's. */
type ComposeConfig = SenderConfig & SignatureConfig;

/** The config chooseSender reads: the account's addresses, and whether a reply may be from an alias. */
type SenderConfig = OwnConfig & Partial<Pick<AccountConfig, "replyFromAlias">>;

/** An email's From, as nodemailer takes it: EMAIL_FROM's text, or an address of SEND_AS. */
export type Sender = string | Recipient | undefined;

/**
 * A caught error's fields as composeSignature reads them: readSignature throws ConfigErrors, but a caught value is
 * unknown, so each field is read as unknown.
 */
type ErrorFields = Record<string, unknown>;

/**
 * The text a reply quotes or a forward carries (quotedText), whether it was cut, and whether HTML that belongs in it was
 * left out (readMail's `htmlSkipped`).
 */
type QuotedText = { text: string | undefined; cut: boolean; htmlSkipped?: boolean };

/**
 * The original a sent reply answers (B25): its folder as the call names it, UID and the folder's UIDVALIDITY as read then, and
 * the folder's path on the server, since the name can mean another folder once that one is gone (sharedFolders.ts).
 */
type ReplyTarget = { folder: string; uid: number; uidValidity: bigint | undefined; path?: string };

/** replyContext's options: `quote`, whether the original's text is read for the quote, and `replyAll` (replyOptions'). */
type ReplyContextOptions = { quote: boolean; replyAll?: boolean };

/** The headers of the original that a reply's recipients come from, as mailparser names them. */
type ReplySource = "replyTo" | "from" | "to" | "cc";

/** An address that the mail server's reading of the original leaves out, and the entry it stands in, or itself. */
type MissedRecipient = { header: string; entry: string; address: string };

/**
 * A reply's context (replyContext): the threading headers (undefined when there is none), the original's subject,
 * Reply-To (else its From), To, Cc and first From (structured, from the envelope), its date, the text to quote,
 * whether it was cut and whether HTML was left out of it, the original as `target`, and the addresses that its Reply-To
 * (else From), To and Cc have but `replyTo`, `to` and `cc` lack.
 */
type ReplyContext = {
	inReplyTo: string | undefined;
	references: string | undefined;
	subject: string;
	replyTo: Recipient[];
	hasReplyTo: boolean;
	to: Recipient[];
	cc: Recipient[];
	from: Recipient | undefined;
	date: Date | undefined;
	text: string | undefined;
	textCut: boolean;
	htmlSkipped: boolean;
	target: ReplyTarget;
	missed: Record<"replyTo" | "to" | "cc", MissedRecipient[]>;
};

/** forwardOptions' result: the original's UID and folder, and whether its attachments are carried. */
type ForwardOptions = { uid: number; folder: string; attachments: boolean };

/**
 * forwardContext's options: whether to carry the original's attachments, the bytes they may take (the cap less the
 * files from outbox/), and whether there are files from outbox/ (for the error's wording).
 */
type ForwardContextOptions = { attachments: boolean; budget: number; outbox: boolean };

/** One of the original's attachments as a forward carries it: a MailComposer attachment of bytes (never a path). */
type ForwardedAttachment = { filename: string; content: Buffer; contentType: string; contentDisposition: "attachment" };

/**
 * A forward's context (forwardContext): the original's subject, From, To and Cc (structured, from the envelope), its
 * date, its Message-ID when it is exactly one, whether it has HTML, its text, whether that was cut and whether HTML was
 * left out of it, whether its
 * attachments were asked for (`included`), and the attachments carried.
 */
type ForwardContext = {
	subject: string;
	from: Recipient[];
	to: Recipient[];
	cc: Recipient[];
	date: Date | string | undefined;
	messageId: string | undefined;
	hasHtml: boolean;
	text: string | undefined;
	textCut: boolean;
	htmlSkipped: boolean;
	included: boolean;
	attachments: ForwardedAttachment[];
};

/** What the forwarded block (forwardLines) and the forward's body (withForward) read of the forward's context. */
type ForwardBlock = Pick<
	ForwardContext,
	"text" | "textCut" | "htmlSkipped" | "date" | "from" | "subject" | "to" | "cc" | "hasHtml"
>;

/** A reply's To and Cc (replyRecipients); Cc undefined when there is none. */
type ReplyRecipients = { to: Recipients; cc: Recipients | undefined };

/** replyRecipients' options: reply_all, and the caller's to and cc (undefined when not given). */
type ReplyRecipientsOptions = { replyAll: boolean; to: Recipients | undefined; cc: Recipients | undefined };

/** A message body: the text and the HTML (undefined when there is none). */
type MessageBody = { text: string | undefined; html: string | undefined };

/** The quoted original (quoteOriginal), as text and as HTML. */
type Quote = { text: string; html: string };

/** A stored draft's own signature blocks (storedSignatureBlocks): null when there is none. */
type SignatureBlocks = { text: string | null; html: string | null };

/** The characters escapeHtml replaces. */
type EscapedChar = "&" | "<" | ">" | '"' | "'";

/** The reply switches replyOptions has read, by argument name; only the ones given are set. */
type ReplyFlags = Record<string, boolean>;

/** replyOptions' result: reply_all (false by default), quote_original and reply_to_latest (true by default). */
type ReplyOptions = { replyAll: boolean; quote: boolean; latest: boolean };

/** buildRaw's options: `keepBcc`, whether the Bcc header is written (a draft and the Sent copy keep it). */
type BuildOptions = { keepBcc: boolean };

/** The result's forwarded_attachments entry: the filename, its size in bytes, and risky: true for a risky name. */
type ForwardedEntry = { filename: string; size: number; risky?: true };

/** The result's reply_to_differs: the original's From (null when none) and Reply-To, as formatAddresses writes them. */
type ReplyToDiffers = { from: string | null; reply_to: string | undefined };

/**
 * The message mailFromArgs builds, for MailComposer (buildRaw) and the SMTP send: the From (EMAIL_FROM), the
 * recipients, the subject, the body, the threading headers (undefined for a new conversation), the date and
 * NO_CONTENT_ACCESS's switches; `attachments` and `headers` (X-Forwarded-Message-Id) only when set.
 * `forwardedAttachments` and `replyToDiffers` are not enumerable, so they never reach nodemailer: only the tool's
 * result reads them.
 */
type ComposedMail = {
	from: Sender;
	to: Recipients;
	cc: Recipients | undefined;
	bcc: Recipients | undefined;
	subject: string;
	text: string | undefined;
	html: string | undefined;
	inReplyTo: string | undefined;
	references: string | undefined;
	date: Date;
	disableFileAccess: true;
	disableUrlAccess: true;
	attachments?: MailComposerAttachment[];
	headers?: MailComposerOptions["headers"];
	readonly forwardedAttachments?: ForwardedEntry[];
	readonly replyToDiffers?: ReplyToDiffers;
};

/**
 * A message's raw size checked against MAX_SEND_BYTES when it carries files from outbox/ (base64 makes them about a
 * third larger), so a draft is never saved that send_draft would refuse and no oversized message is sent. Without
 * files from outbox/ it isn't checked: update_draft's kept parts (also with attachments: [], keeping an image the HTML
 * shows) are the stored draft's own, so the new draft is never bigger than the stored one plus the new text. A
 * forward that carries the original's attachments (`forwarded`: how many) is checked too, and then the error names
 * include_attachments: false (B14, D21). Throws InputError ("Nothing was saved or sent") when there are files or
 * forwarded attachments and the message is over MAX_SEND_BYTES.
 *
 * @param raw The message as buildRaw built it.
 * @param files The files from outbox/ it carries (outboxAttachments'; undefined or [] for none).
 * @param forwarded How many of the original's attachments a forward carries (0 or undefined for none).
 */
export function checkMessageSize(raw: Buffer, files: OutboxFiles, forwarded: number = 0): void {
	if ((files?.length || forwarded) && raw.length > MAX_SEND_BYTES) {
		throw new InputError(
			`With its attachments the message is ${raw.length} bytes (base64 makes a file about a third larger); the most is ` +
				`${MAX_SEND_BYTES} bytes (${MAX_SEND_MIB}).` +
				(forwarded
					? " The original's attachments count: give include_attachments: false to forward it without them."
					: "") +
				" Nothing was saved or sent.",
		);
	}
}

/**
 * Build a message's raw bytes with MailComposer, never by joining header text: recipients stay structured, and
 * NO_CONTENT_ACCESS is spread over the message last, so no part is read from a file or fetched from a URL.
 *
 * @param mail The message, as MailComposer's options.
 * @param options `keepBcc`: write the Bcc header (a draft, the Sent copy) or leave it out (the message sent).
 * @return A promise of the message's bytes. Rejects with InputError for a recipient that would be left out
 *   (refuseUnwritable), and with nodemailer's error when the message can't be built (a part given as a file path or a URL
 *   among them: NO_CONTENT_ACCESS).
 */
export async function buildRaw(mail: MailComposerOptions, { keepBcc }: BuildOptions): Promise<Buffer> {
	refuseUnwritable(mail);
	const node = new MailComposer({ ...mail, ...NO_CONTENT_ACCESS }).compile();
	node.keepBcc = keepBcc;
	return node.build();
}

/** The most characters (Unicode code points) of the original's text a reply quotes, or a forward carries (B14). */
export const MAX_QUOTE_CHARS = 50000;

/**
 * The most bytes of the original's text part a reply's quote reads (2 MiB), or of its whole source when the server
 * gives no body structure. A longer text part's (or source's) quote ends with the truncation marker.
 */
const MAX_QUOTE_SOURCE_BYTES = 2 * 1024 * 1024;

/**
 * The transfer encodings a quoted part may name; another is left out, so its bytes are read as they are. Typed so it
 * can be asked about a part whose structure names no encoding (undefined), which it never holds.
 */
const TRANSFER_ENCODINGS: ReadonlySet<string | undefined> = new Set([
	"7bit",
	"8bit",
	"binary",
	"base64",
	"quoted-printable",
]);

/**
 * A body part's text as mailparser gives a message's text: `bytes` (the part as stored, or only its start) parsed as a
 * message of that one part, so the transfer encoding, the charset, format=flowed and, for HTML, the conversion to text
 * are mailparser's. The part's headers are made only of checked values (text/plain or text/html, a charset that is a
 * bare token, a known transfer encoding): no other text from the server reaches them.
 *
 * @param bytes The part's bytes as stored (untrusted).
 * @param body The part as messageParts gives it: its type, charset, transfer encoding and format=flowed.
 * @return A promise of the text ("" for none), whether only the start of the bytes was read (HTML too large for readMail:
 *   a character is at least a byte, so the start isn't), and whether the HTML was left out.
 */
async function partText(bytes: Buffer, body: BodyPart): Promise<{ text: string; cut: boolean; htmlSkipped: boolean }> {
	const params: string[] = [];
	if (body.charset && CHARSET.test(String(body.charset))) params.push(`charset="${body.charset}"`);
	if (body.type === "text/plain" && body.flowed)
		params.push("format=flowed", ...(body.flowed === "delsp" ? ["delsp=yes"] : []));
	const type = body.type === "text/html" ? "text/html" : "text/plain";
	const encoding = TRANSFER_ENCODINGS.has(body.encoding) ? `Content-Transfer-Encoding: ${body.encoding}\r\n` : "";
	const head = Buffer.from(`Content-Type: ${type}${params.map((p) => `; ${p}`).join("")}\r\n${encoding}\r\n`, "latin1");
	const whole = await readMail(Buffer.concat([head, bytes]));
	const cut = whole.htmlSkipped === "too large to turn into text";
	const { text, htmlSkipped } = cut ? await readMail(Buffer.concat([head, bytes.subarray(0, MAX_HTML_CHARS)])) : whole;
	return { text, cut, htmlSkipped: htmlSkipped !== undefined };
}

/**
 * The text a reply quotes and whether it was cut (B12, CO6): the body text part (get_email's: the first text/plain
 * part that isn't an attachment, else the HTML's, by messageParts' rule) fetched on its own as BODY.PEEK[part], at
 * most MAX_QUOTE_SOURCE_BYTES and one byte more, so attachments never count and the quote is marked cut only when the
 * text part itself is longer. A message without a body text part quotes nothing. Without a body structure (a server
 * that gives none), the start of the whole source is read as before: cut when the source is longer.
 *
 * @param client The connection, with the original's folder open read-only (BODY.PEEK: nothing is marked read).
 * @param uid The original's UID, already through parseUid: the only UID fetched.
 * @param structure The original's body structure, or undefined when the server gave none.
 * @return A promise of the text, whether it was cut (by the extra byte, or by the size the structure or the server
 *   gives; a missing size is never over) and whether HTML was left out of it (readMail). The text is "" when the message has no body text part or the server gave
 *   no bytes for it, and undefined when the whole source was read (no structure, or a body text part whose part
 *   number PART_NUMBER refuses, such as `TEXT` or `1.0`) and the server gave no source. Rejects with imapflow's error
 *   when the FETCH fails.
 */
async function quotedText(
	client: Pick<ImapFlow, "fetchOne">,
	uid: number,
	structure: MessageStructureObject | undefined,
): Promise<QuotedText> {
	const parts = structure ? messageParts(structure) : null;
	const body = parts && (parts.text || parts.html);
	if (parts && !body) return { text: "", cut: false };
	if (body && PART_NUMBER.test(body.part)) {
		const row = await client.fetchOne(
			String(uid),
			{ uid: true, bodyParts: [{ key: body.part, maxLength: MAX_QUOTE_SOURCE_BYTES + 1 }] },
			{ uid: true },
		);
		// imapflow resolves false for a UID that isn't there: no bytes, as when the row has no bodyParts.
		const buf = row && row.bodyParts ? [...row.bodyParts.values()][0] : undefined;
		if (!buf) return { text: "", cut: false };
		// Cut when the extra byte came, or when the structure's size says the part is longer than the cap (a server that
		// gave less than was asked for), as the source's RFC822.SIZE does below. A missing size is never over.
		const { text, cut, htmlSkipped } = await partText(buf.subarray(0, MAX_QUOTE_SOURCE_BYTES), body);
		return {
			text,
			cut:
				cut || buf.length > MAX_QUOTE_SOURCE_BYTES || (body.size !== undefined && body.size > MAX_QUOTE_SOURCE_BYTES),
			htmlSkipped,
		};
	}
	// One byte more than is read, so a longer source is known to be cut even when the server gives no size.
	const msg = await client.fetchOne(
		String(uid),
		{ uid: true, size: true, source: { maxLength: MAX_QUOTE_SOURCE_BYTES + 1 } },
		{ uid: true },
	);
	if (!msg || !msg.source) {
		return { text: undefined, cut: Boolean(msg && msg.size !== undefined && msg.size > MAX_QUOTE_SOURCE_BYTES) };
	}
	const { text, htmlSkipped } = await readMail(msg.source.subarray(0, MAX_QUOTE_SOURCE_BYTES));
	return {
		text,
		// Only the start of a longer source was read (by the server's size, or the extra byte), so its text may be cut short.
		cut: (msg.size !== undefined && msg.size > MAX_QUOTE_SOURCE_BYTES) || msg.source.length > MAX_QUOTE_SOURCE_BYTES,
		htmlSkipped: htmlSkipped !== undefined,
	};
}

/**
 * Structured addresses from an envelope list: a display name is untrusted text and is never re-parsed as an address.
 *
 * @param list The envelope's addresses, or undefined when the header is missing.
 * @return Each entry that has an address, as `{ name, address }` (name "" when none), in order; [] when none has.
 */
const envelopeAddresses = (list: readonly MessageAddressObject[] | undefined): Recipient[] =>
	(list || [])
		.filter((a): a is MessageAddressObject & { address: string } => Boolean(a.address))
		.map((a) => ({ name: a.name || "", address: a.address }));

/** envelopeAddresses, without those that no email can reach (isMadeUp). */
const replyAddresses = (list: readonly MessageAddressObject[] | undefined): Recipient[] =>
	envelopeAddresses(list).filter((a) => !isMadeUp(a.address));

/** Each header's name, by mailparser's. */
const HEADER_NAMES: Record<ReplySource, string> = { replyTo: "Reply-To", from: "From", to: "To", cc: "Cc" };

/** The References header in a block of headers, its folded lines too. */
const REFERENCES = /^references:(.*(?:\r?\n[ \t].*)*)/gim;

/**
 * The addresses of one header of the original that a reply would leave out without a word (B112).
 *
 * @param headers The original's headers, as mailparser parsed them.
 * @param source The header.
 * @param read The recipients that the envelope has for it.
 * @return Each address that is only in an entry that can't be read (addressesIn), or that mailparser reads there and the mail
 *   server doesn't, such as the second of two with a semicolon between them; [] when none is. Where the server gives an encoded
 *   word as an address, one that only mailparser reads counts just when it reads more addresses than the server: one that the
 *   server lacks for another reason can go unnoticed there.
 */
function missedIn(headers: ParsedMail, source: ReplySource, read: readonly Recipient[]): MissedRecipient[] {
	// Made once: a header can hold thousands of entries.
	const known = new Set(read.map((a) => sameForm(a.address)));
	const parsed = [headers[source] ?? []]
		.flat()
		.flatMap((line) => line.value.flatMap((a) => a.group ?? [a]))
		.flatMap(({ address }) => (address?.includes("@") ? { entry: address, address } : []));
	return [
		...unreadEntries(headers, source).flatMap((entry) => addressesIn(entry).map((address) => ({ entry, address }))),
		// mailparser decodes an encoded word in an address, and mail servers don't: with as many read, it is the same one.
		...(parsed.length > read.length || !read.some((a) => a.address.includes("=?")) ? parsed : []),
	]
		.filter(({ address }) => !known.has(sameForm(address)))
		.map((missed) => ({ header: HEADER_NAMES[source], ...missed }));
}

/** The most message IDs a reply's References carries: the root and the newest. */
const MAX_REFERENCES = 20;

/**
 * Threading data for a reply to `uid` in `folder`, the original's recipients (structured, from the envelope) and,
 * with `quote`, its plain text (quotedText). The folder is opened read-only, so nothing marks the original read.
 * `target` is the original as send_email flags it \Answered after the send (B25): its folder, UID and the folder's
 * UIDVALIDITY as read now, so a renumbered folder never has another message flagged.
 *
 * @param client The connection.
 * @param folder The original's folder, already through parseFolder.
 * @param uid The original's UID, already through parseUid: the only UID fetched.
 * @param options `quote`: read the original's text for the quote; `replyAll`: read its To and Cc headers too.
 * @return A promise of the context: In-Reply-To (its Message-ID, when one of at most 900 bytes) and References (the
 *   thread's root and the newest 19, each ID of at most 900 bytes), each undefined when there is none; the subject
 *   ("" when none); its Reply-To (else its From), To and Cc and its first From, structured; its date (undefined when
 *   it isn't a valid Date); its text (undefined without quote), whether it was cut and whether HTML was left out of it;
 *   and the target. Rejects with
 *   InputError when the folder has no message with the UID, and with imapflow's error when the open or a FETCH fails.
 */
export async function replyContext(
	client: Pick<ImapFlow, "mailboxOpen" | "fetchOne">,
	folder: string,
	uid: number,
	{ quote, replyAll = false }: ReplyContextOptions,
): Promise<ReplyContext> {
	const box = await openFolder(client, folder, { readOnly: true });
	const query: FetchQueryObject = {
		uid: true,
		envelope: true,
		headers: ["references", "reply-to", "from", ...(replyAll ? ["to", "cc"] : [])],
		...(quote ? { bodyStructure: true } : {}),
	};
	const msg = await client.fetchOne(String(uid), query, { uid: true });
	if (!msg) throw new InputError(`No message with UID ${uid} in "${folder}" to reply to`);
	const headers = await parse(msg.headers ?? Buffer.alloc(0));
	const quoted = quote ? await quotedText(client, uid, msg.bodyStructure) : undefined;
	const env: MessageEnvelopeObject = msg.envelope || {};
	// Only IDs of at most 900 bytes (replyableId), so no header line passes RFC 5322's 998 (R2.2, SE4); a longer one is
	// left out. References keeps the thread's root and the newest 19 (RFC 5322 §3.6.4), so later replies still name the
	// root (R2.2, SE8).
	const named = [...(msg.headers?.toString() ?? "").matchAll(REFERENCES)].map(([, ids]) => ids);
	const prior = extractMessageIds(named.join("\n")).filter(replyableId);
	const messageId = firstId(env.messageId);
	const chain = messageId ? [...prior.filter((id) => id !== messageId), messageId] : prior;
	const references = chain.length > MAX_REFERENCES ? [chain[0], ...chain.slice(1 - MAX_REFERENCES)] : chain;
	const from = envelopeAddresses(env.from);
	const hasReplyTo = Boolean(env.replyTo?.length);
	const replyTo = replyAddresses(hasReplyTo ? env.replyTo : env.from);
	const to = replyAddresses(env.to);
	const cc = replyAddresses(env.cc);
	return {
		inReplyTo: messageId || undefined,
		references: references.length ? references.join(" ") : undefined,
		subject: env.subject || "",
		replyTo,
		hasReplyTo,
		to,
		cc,
		missed: {
			// A server gives the From as the Reply-To when there is none.
			replyTo: missedIn(headers, headers.replyTo?.value.length ? "replyTo" : "from", replyTo),
			to: missedIn(headers, "to", to),
			cc: missedIn(headers, "cc", cc),
		},
		from: from[0],
		// imapflow keeps an unparsable Date header as a string
		date: env.date instanceof Date && !Number.isNaN(env.date.getTime()) ? env.date : undefined,
		text: quoted?.text,
		textCut: Boolean(quoted?.cut),
		htmlSkipped: Boolean(quoted?.htmlSkipped),
		target: { folder, uid, uidValidity: box?.uidValidity, path: box?.path },
	};
}

/** A Message-ID a forward names in X-Forwarded-Message-Id: one <id> of printable ASCII (no <>), at most 900 characters. */
const FORWARDED_ID = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,898}>$/;

/**
 * `value` (a Message-ID header's text) as the one message ID it holds, or undefined when it isn't exactly one.
 *
 * @param value The header's value (untrusted: any value; the envelope's, or a stored draft's header).
 * @return The ID, trimmed, when it is one <id> that FORWARDED_ID takes; undefined otherwise (a non-string too).
 */
export function oneMessageId(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const id = value.trim();
	return FORWARDED_ID.test(id) ? id : undefined;
}

/**
 * The forward options (B14): null without forward_uid (absent or null); otherwise { uid, folder, attachments }.
 * forward_folder and include_attachments are only for a forward; a forward is never a reply (reply_to_uid, reply_all,
 * quote_original are refused with it) and never addressed from the original, so `to` is required. Checked before
 * anything is read or the server is reached.
 *
 * @param args The call's arguments (untrusted).
 * @return null without forward_uid; otherwise the UID (parseUid), the folder (forward_folder, INBOX by default) and
 *   whether to carry the attachments (unless include_attachments is false). Throws InputError when include_attachments
 *   isn't a boolean; when it or forward_folder is given without forward_uid; when reply_to_uid, reply_to_folder,
 *   reply_all, quote_original or reply_to_latest is given with it; when forward_uid or forward_folder isn't valid; and
 *   when to is missing or blank, and as recipientsArg throws.
 */
export function forwardOptions(args: ToolArgs): ForwardOptions | null {
	const given = args.forward_uid !== undefined && args.forward_uid !== null;
	const include = optionalBool(args, "include_attachments");
	for (const key of ["include_attachments", "forward_folder"]) {
		if (!given && optionalString(args, key) !== undefined) throw new InputError(`${key} is used only with forward_uid`);
	}
	if (!given) return null;
	// reply_to_folder too: a forward would otherwise ignore it silently (R2.2, CO9)
	for (const key of ["reply_to_uid", "reply_to_folder", "reply_all", "quote_original", "reply_to_latest"]) {
		if (optionalString(args, key) !== undefined) {
			throw new InputError(
				`forward_uid can't be used with ${key}: a forward starts a new conversation (give one or the other)`,
			);
		}
	}
	const uid = parseUid(args.forward_uid, "forward_uid");
	const folder = parseFolder(args.forward_folder, "INBOX", "forward_folder");
	if (!recipientsArg(args, "to")?.length) {
		throw new InputError("to is required with forward_uid: a forward is never addressed from the original's headers");
	}
	return { uid, folder, attachments: include !== false };
}

/**
 * The most attachments a forward carries (R2.2, CS1): the 100 download_attachment tries in one call (MAX_SAVES). Each
 * is its own FETCH and its own entry in the result, so an original with thousands of tiny parts is refused, from its
 * structure, before anything is fetched.
 */
export const MAX_FORWARDED_ATTACHMENTS = MAX_SAVES;

/**
 * The error for a forward whose attachments, with the files from outbox/, would pass the per-message cap (D21).
 *
 * @param outbox Whether the message also carries files from outbox/ (the error names them too).
 * @return The InputError ("Nothing was saved or sent"), for the caller to throw.
 */
const forwardTooBig = (outbox: boolean): InputError =>
	new InputError(
		`The original's attachments${outbox ? " and the files from outbox/" : ""} come to over ${MAX_SEND_BYTES} bytes ` +
			`(${MAX_SEND_MIB}), the most one message carries. Give include_attachments: false to forward it without them. ` +
			"Nothing was saved or sent.",
	);

/**
 * Whether `buf` can be sent as 8bit (RFC 2045 §2.8): no NUL, every CR followed by LF, no line over 998 bytes. A bare
 * LF is taken as a line break, as in every body this server builds: buildRaw keeps it (so the saved draft or Sent copy
 * has it, which IMAP servers take on APPEND), and nodemailer's SMTP stream sends every bare LF as CRLF.
 *
 * @param buf The part's bytes; the loop is bounded by their length.
 * @return true when they fit 8bit; false at the first NUL, bare CR or line of 999 bytes.
 */
function fitsEightBit(buf: Buffer): boolean {
	let line = 0;
	for (let i = 0; i < buf.length; i++) {
		const b = buf[i];
		if (b === 0) return false;
		if (b === 13) {
			if (buf[i + 1] !== 10) return false;
			i++;
			line = 0;
		} else if (b === 10) line = 0;
		else if (++line > 998) return false;
	}
	return true;
}

/**
 * The original's attachments a forward carries (D21): the parts messageParts counts as attachments (as
 * download_attachment saves them: not embedded images, body text parts or signatures; a bounce's report too, which that tool saves only by its index), each fetched with BODY.PEEK and
 * its transfer encoding decoded (fetchAttachment), at most `budget` bytes in all (the cap less the files from outbox/),
 * so no more than that is ever held. The structure's sizes are checked first, so an original that is clearly too big is
 * refused before anything is fetched. Each becomes a MailComposer attachment of bytes: the filename the sender gave
 * (without control characters; none: attachment-<index> as download_attachment names it), the declared type (one
 * that isn't a bare type/subtype, or a multipart one, is application/octet-stream; a text type keeps its charset, a calendar file its method),
 * Content-Disposition: attachment. Nothing in them is interpreted. A part that can't be read safely fails the call.
 *
 * @param client The connection, with the original's folder open read-only.
 * @param uid The original's UID, already through parseUid: the only UID fetched.
 * @param parts The original's parts (messageParts).
 * @param budget The most decoded bytes the attachments may take in all.
 * @param outbox Whether the message also carries files from outbox/ (for the error's wording).
 * @return A promise of the attachments, in the structure's order. Rejects with InputError ("Nothing was saved or
 *   sent") when there are more than MAX_FORWARDED_ATTACHMENTS, when their least sizes or the bytes fetched come to
 *   over `budget`, when a part number can't be fetched, when the server's header gives another transfer encoding than
 *   the structure (EncodingMismatch), or when a part comes back empty; with imapflow's error when a download fails.
 */
async function forwardedAttachments(
	client: Pick<ImapFlow, "download">,
	uid: number,
	parts: MessageParts,
	budget: number,
	outbox: boolean,
): Promise<ForwardedAttachment[]> {
	const chosen = parts.attachments.filter((a) => !notAttachment(a));
	if (chosen.length > MAX_FORWARDED_ATTACHMENTS) {
		throw new InputError(
			`UID ${uid} has ${chosen.length} attachments; a forward carries at most ${MAX_FORWARDED_ATTACHMENTS}. Give ` +
				"include_attachments: false to forward it without them (with ATTACHMENT_DIR set, download_attachment saves the ones you need). " +
				"Nothing was saved or sent.",
		);
	}
	if (chosen.reduce((n, a) => n + leastSize(a), 0) > budget) throw forwardTooBig(outbox);
	const out: ForwardedAttachment[] = [];
	let total = 0;
	/** The error for an attachment that can't be forwarded: why, and how to forward without the attachments. */
	const cannot = (a: PartAttachment, why: string, cause?: unknown): InputError =>
		new InputError(
			`Attachment ${a.index} of UID ${uid} ${why}; give include_attachments: false to forward it without its attachments. Nothing was saved or sent.`,
			{ cause },
		);
	for (const a of chosen) {
		if (!PART_NUMBER.test(a.part)) throw cannot(a, `has a part number (${a.part}) that can't be fetched`);
		let data: FetchedAttachment;
		try {
			data = await fetchAttachment(client, uid, a, budget - total);
		} catch (err) {
			if (err instanceof EncodingMismatch) throw cannot(a, `can't be forwarded: ${err.message}`, err);
			throw err;
		}
		if (!data) throw cannot(a, "came back empty from the server");
		total += data.length;
		if (total > budget) throw forwardTooBig(outbox);
		const type = String(a.content_type || "").toLowerCase();
		const filename = typeof a.filename === "string" ? a.filename.replace(/[\p{Cc}]/gu, "") : "";
		const content = Buffer.concat(data.chunks, data.length);
		// A message/* part goes out as 7bit or 8bit, the only encodings RFC 2046 allows it; bytes 8bit can't carry (a
		// part the sender base64-encoded anyway, or an .eml with long lines) go as application/octet-stream, which is
		// base64, under the same .eml name (R2.2, CS2).
		const asMessage = type.startsWith("message/") && fitsEightBit(content);
		out.push({
			filename: filename || safeFileName(undefined, a.index, type),
			content,
			contentType:
				!MIME_TYPE.test(type) || type.startsWith("multipart/") || (type.startsWith("message/") && !asMessage)
					? "application/octet-stream"
					: type +
						(a.charset && type.startsWith("text/") ? `; charset=${a.charset}` : "") +
						(a.method ? `; method=${a.method}` : ""),
			contentDisposition: "attachment",
		});
	}
	return out;
}

/**
 * What a forward (B14) takes from the original `uid` in `folder`: its headers for the forwarded block (from the
 * envelope: structured addresses, never re-parsed), its plain text (quotedText, B12's CO6 reading: the body text part
 * alone, at most 2 MiB), whether it has HTML, its Message-ID when it is exactly one, and, with `attachments`, its
 * attachments (forwardedAttachments, within `budget`). The folder is opened read-only and every part is fetched with
 * BODY.PEEK: nothing is marked read. An original over MAX_READ_BYTES (by the server's size) is refused, as get_email
 * refuses it; one whose structure the server doesn't give can't have its attachments told apart, so it is forwarded
 * only with include_attachments: false.
 *
 * @param client The connection.
 * @param folder The original's folder, already through parseFolder.
 * @param uid The original's UID, already through parseUid: the only UID fetched.
 * @param options `attachments` (carry them), `budget` (the bytes they may take) and `outbox` (whether files from
 *   outbox/ come too, for the error's wording).
 * @return A promise of the context: the subject ("" when none); From, To and Cc, structured; the date (a valid Date,
 *   the header's text when imapflow kept it as text, else undefined); the Message-ID (oneMessageId's); whether it has
 *   HTML; its text, whether it was cut and whether HTML was left out of it; `included` (= `attachments`) and the attachments ([] without). Rejects with
 *   InputError when the folder has no message with the UID, when the server's size for it is over MAX_READ_BYTES, or
 *   when attachments are asked for and the server gave no structure; with imapflow's error when the open or a FETCH
 *   fails; and as forwardedAttachments rejects.
 */
export async function forwardContext(
	client: Pick<ImapFlow, "mailboxOpen" | "fetchOne" | "download">,
	folder: string,
	uid: number,
	{ attachments, budget, outbox }: ForwardContextOptions,
): Promise<ForwardContext> {
	await openFolder(client, folder, { readOnly: true });
	const msg = await client.fetchOne(
		String(uid),
		{ uid: true, size: true, envelope: true, bodyStructure: true },
		{ uid: true },
	);
	if (!msg) throw new InputError(`No message with UID ${uid} in "${folder}" to forward`);
	if (typeof msg.size === "number" && msg.size > MAX_READ_BYTES) {
		throw new InputError(
			`UID ${uid} in "${folder}" is ${msg.size} bytes; the most forwarded is ${MAX_READ_BYTES} bytes (${MAX_READ_MIB}), as ` +
				"for get_email. Its attachments can still be saved one at a time with download_attachment.",
		);
	}
	const parts = msg.bodyStructure ? messageParts(msg.bodyStructure) : null;
	if (attachments && !parts) {
		throw new InputError(
			`The server gave no structure for UID ${uid}, so its attachments can't be told apart; give include_attachments: ` +
				"false to forward its text only. Nothing was saved or sent.",
		);
	}
	// With attachments, parts is set: the check above threw otherwise (tsc doesn't relate the two values).
	const files = attachments ? await forwardedAttachments(client, uid, parts as MessageParts, budget, outbox) : [];
	const quoted = await quotedText(client, uid, msg.bodyStructure);
	const env: MessageEnvelopeObject = msg.envelope || {};
	return {
		subject: env.subject || "",
		from: envelopeAddresses(env.from),
		to: envelopeAddresses(env.to),
		cc: envelopeAddresses(env.cc),
		// imapflow keeps an unparsable Date header as a string
		date:
			env.date instanceof Date && !Number.isNaN(env.date.getTime())
				? env.date
				: typeof env.date === "string"
					? env.date
					: undefined,
		messageId: oneMessageId(env.messageId),
		hasHtml: Boolean(parts?.html),
		text: quoted.text,
		textCut: Boolean(quoted.cut),
		htmlSkipped: Boolean(quoted.htmlSkipped),
		included: attachments,
		attachments: files,
	};
}

/**
 * The account's own addresses as they are set: the address in EMAIL_FROM, SMTP_USER, IMAP_USER, and SEND_AS's (B90).
 *
 * @param config The account's config: EMAIL_FROM (`from`), SEND_AS, SMTP_USER and IMAP_USER.
 * @return The addresses EMAIL_FROM holds (nodemailer's addressparser, groups flattened), each login that isn't blank, and
 *   SEND_AS's, each trimmed.
 */
function writtenAddresses(config: OwnConfig): string[] {
	return [
		...addressparser(String(config.from || ""), { flatten: true }).map((a) => a.address),
		config.smtp.user,
		config.imap.user,
		...(config.sendAs ?? []).map((a) => a.address),
	]
		.map((address) => String(address ?? "").trim())
		.filter(Boolean);
}

/**
 * The account's own addresses (writtenAddresses), to compare others with. A computed reply never goes to them. The owner's other
 * accounts' addresses are not among them (ownerAddresses): one in a message's To or Cc may be there on purpose, so a reply_all
 * keeps it. The logins are compared whole: one that isn't an address matches no recipient.
 *
 * @param config The account's config, as writtenAddresses reads it.
 * @return Each address in ownForm; compare only what is in that form too.
 */
export const ownAddresses = (config: OwnConfig): Set<string> => new Set(writtenAddresses(config).map(ownForm));

/**
 * Find the sender that an address stands for, among those the account may send as.
 *
 * @param config The account's config: EMAIL_FROM and SEND_AS.
 * @param address The address, in any form that ownForm takes for the same.
 * @return EMAIL_FROM as it is set, or the entry of SEND_AS; undefined when it is neither.
 */
export function findSender(config: SenderConfig, address: string): Sender {
	const wanted = ownForm(address);
	const main = senderAddress(config.from);
	if (main !== undefined && ownForm(main) === wanted) return config.from;
	return config.sendAs?.find((a) => ownForm(a.address) === wanted);
}

/**
 * Give the address of a sender.
 *
 * @param from The sender, as findSender or chooseSender gives it.
 * @return The address, without the name; undefined when EMAIL_FROM holds none.
 */
export const addressOf = (from: Sender): string | undefined =>
	typeof from === "object" ? from.address : senderAddress(from);

/** A local part in quotes. */
const QUOTED_LOCAL = /^"(?:[^"\\]|\\.)*"$/s;

/** A local part that needs no quotes (RFC 5322's dot-atom, and letters outside ASCII). */
const PLAIN_LOCAL = /^[^\s"(),:;<>@[\\\]]+$/;

/**
 * Give a stored draft's sender, when the account may send as it: with the capitals of the draft, since a server may tell them apart
 * before the @. The domain is the setting's.
 *
 * @param config The account's config: EMAIL_FROM and SEND_AS.
 * @param address The draft's address, as mailparser gives it.
 * @return The address; undefined when it is neither.
 */
export function storedSender(config: SenderConfig, address: string): string | undefined {
	const own = addressOf(findSender(config, address));
	const local = address.slice(0, Math.max(address.lastIndexOf("@"), 0));
	if (own === undefined || !local) return own;
	// mailparser gives a quoted one without its quotes.
	const isWritten = PLAIN_LOCAL.test(local) || QUOTED_LOCAL.test(local);
	return (isWritten ? local : `"${local.replace(/["\\]/g, "\\$&")}"`) + own.slice(own.lastIndexOf("@"));
}

/**
 * Choose whom an email is from (B90): the call's `from`, when it is EMAIL_FROM or in SEND_AS. Without one, a reply to an email that
 * came to an address of SEND_AS, and not to the account's own address too, is from that one when REPLY_FROM_ALIAS is on;
 * every other email is from EMAIL_FROM. SEND_AS is a guard against a wrong sender, and the SMTP server has the last word.
 *
 * @param config The account's config: EMAIL_FROM, SEND_AS, REPLY_FROM_ALIAS and the logins.
 * @param args The call's arguments (untrusted): from is read.
 * @param reply The original's To and Cc, for a reply.
 * @return The sender. Throws InputError for a from that isn't one address, or that the account may not send as; the error lists those it may.
 */
export function chooseSender(config: SenderConfig, args: ToolArgs, reply?: Pick<ReplyContext, "to" | "cc">): Sender {
	const text = textArg(args, "from");
	if (text?.trim()) {
		if (!config.sendAs)
			throw new InputError("from can't be given: this account has no SEND_AS, so every email is from EMAIL_FROM");
		const { name, address } = parseSender(text);
		const found = findSender(config, address);
		if (found === undefined) {
			const allowed = [senderAddress(config.from), ...config.sendAs.map((a) => a.address)].filter(Boolean);
			throw new InputError(
				`from must be one of this account's own addresses (EMAIL_FROM and SEND_AS): ${allowed.join(", ")}. Nothing was saved or sent.`,
			);
		}
		// The address as the owner wrote it, and the name that the call gives, if any.
		return name ? { name, address: addressOf(found) ?? address } : found;
	}
	if (!reply || !config.replyFromAlias || !config.sendAs) return config.from;
	const got = [...reply.to, ...reply.cc].map((a) => ownForm(a.address));
	const main = ownAddresses({ ...config, sendAs: null });
	if (got.some((address) => main.has(address))) return config.from;
	const alias = got.find((address) => findSender(config, address) !== undefined);
	return alias === undefined ? config.from : findSender(config, alias);
}

/**
 * Every address of the owner, in ownForm (B67): the account's own (ownAddresses) and, with several accounts, the other
 * accounts'. Only for telling the owner's mail from someone else's here: never for choosing a reply's recipients, and
 * never sent to a mail server (D55).
 *
 * @param config The account's config, as ownAddresses reads it, and its `otherOwnAddresses` (none with one account).
 * @return The account's own addresses first, then the others', each once.
 */
export const ownerAddresses = (config: OwnerConfig): Set<string> =>
	new Set([...ownAddresses(config), ...(config.otherOwnAddresses ?? [])]);

/**
 * The account's own addresses that a SEARCH FROM may take (B25's unanswered): writtenAddresses' entries with an @, in lower case. A login
 * that isn't an address ("jsmith") is left out: SEARCH FROM matches a substring, so it would hide every sender whose
 * From holds it. Never the owner's other accounts' addresses: no mail server is told another account's (D55).
 *
 * @param config The account's config, as ownAddresses reads it.
 * @return The entries with an @, in writtenAddresses' order, each once; one with an accent in its domain also as it is sent
 *   (`xn--...`).
 */
export const ownSearchAddresses = (config: OwnConfig): string[] => [
	...new Set(
		writtenAddresses(config)
			.map((a) => a.toLowerCase())
			.filter((a) => a.includes("@"))
			.flatMap((a) => {
				const at = a.lastIndexOf("@") + 1;
				return [a, a.slice(0, at) + (domainToASCII(a.slice(at)) || a.slice(at))];
			}),
	),
];

/**
 * Whether a fetched message is from one of the owner's addresses, by its envelope's From.
 *
 * @param msg The fetched message (its envelope; untrusted).
 * @param own The addresses to look for, in ownForm (ownerAddresses, or only the other accounts': matchScan).
 * @return true when an address of its From is in `own`; false otherwise (no envelope or
 *   From too).
 */
export const fromOwner = (msg: Pick<FetchMessageObject, "envelope">, own: ReadonlySet<string>): boolean =>
	(msg.envelope?.from || []).some((a) => a.address && own.has(ownForm(String(a.address))));

/** The most characters (code points) of an entry of the original that leftOut quotes. */
const MAX_QUOTED_ENTRY = 200;

/**
 * The error for a reply that would leave someone out: the original's header names them where no address can be read.
 *
 * @param field The argument that takes the header's place.
 * @param missed The address, its header and its entry (untrusted).
 * @return The InputError, for the caller to throw.
 */
const leftOut = (field: "to" | "cc", { header, entry, address }: MissedRecipient): InputError =>
	new InputError(
		`The original's ${header} has ${JSON.stringify(shortText(entry, MAX_QUOTED_ENTRY))}, which the mail server can't read as recipients: ` +
			`the reply would leave out ${JSON.stringify(shortText(address, MAX_QUOTED_ENTRY))}. Nothing was saved or sent. Check with the ` +
			`user who should get the reply, and give ${field} with every address`,
	);

/**
 * A reply's To and Cc. To: the original's Reply-To (or From), plus its To with replyAll; Cc: its Cc with replyAll.
 * The account's own addresses are dropped and an address appears once (To wins). An explicit to or cc replaces its
 * computed field; an explicit to's addresses are also left out of a computed Cc. When only Cc is left, its first
 * address moves to To. Computed recipients stay address objects.
 *
 * @param config The account's config, for its own addresses (ownAddresses).
 * @param reply The original's context (replyContext): its Reply-To (else From), To and Cc.
 * @param options `replyAll`, and the caller's `to` and `cc` (undefined when not given or blank).
 * @return To and Cc (undefined when none). Throws InputError ("No one to reply to") when no address is left: every
 *   computed address is the owner's (or there is none) and no cc was given, or the cc given has no address; and for a
 *   computed field that would lack an address the original has in it (`missed`), unless that is the owner's.
 */
function replyRecipients(
	config: OwnConfig,
	reply: Pick<ReplyContext, "replyTo" | "to" | "cc" | "missed">,
	{ replyAll, to, cc }: ReplyRecipientsOptions,
): ReplyRecipients {
	const taken = new Set(ownAddresses(config));
	/** The recipients not taken yet, compared by ownForm; each is taken from then on. */
	const take = (list: Recipient[]): Recipient[] =>
		list.filter((a) => {
			const key = ownForm(a.address);
			if (taken.has(key)) return false;
			taken.add(key);
			return true;
		});
	for (const a of flatRecipients(to ?? [])) taken.add(ownForm(a.address));
	const { missed, replyTo } = reply;
	// Everyone who gets it, whichever field they are in.
	const heard = [
		...flatRecipients(cc ?? (replyAll ? reply.cc : [])),
		...(to ? [] : [...replyTo, ...(replyAll ? reply.to : [])]),
	];
	const reached = new Set([...taken, ...heard.map((a) => a.address)].map(sameForm));
	// Left out in silence, someone wouldn't get the reply, and nobody would know (B112).
	for (const [field, list] of [
		["to", to ? [] : [...missed.replyTo, ...(replyAll ? missed.to : [])]],
		["cc", cc || !replyAll ? [] : missed.cc],
	] as const) {
		const left = list.find(({ address }) => !reached.has(sameForm(address)));
		if (left) throw leftOut(field, left);
	}
	const toList = to ?? take([...reply.replyTo, ...(replyAll ? reply.to : [])]);
	const ccList = cc ?? (replyAll ? take(reply.cc) : []);
	if (!toList.length) {
		// The first address of the Cc, computed or the caller's own, moves to To (2.1.1, CO9).
		const [first, ...others] = flatRecipients(ccList);
		if (!first) {
			if (cc !== undefined) throw new InputError("No one to reply to: cc has no address. Give to.");
			const fields = replyAll ? "Reply-To/From, To and Cc" : "Reply-To/From";
			const offered = [...reply.replyTo, ...(replyAll ? [...reply.to, ...reply.cc] : [])];
			// Without reply_all, the original's To or Cc may still have someone else to reply to (B12, B3 N4: D19).
			const own = ownAddresses(config);
			const hasOthers = !replyAll && [...reply.to, ...reply.cc].some((a) => !own.has(ownForm(a.address)));
			const advice = hasOthers
				? "Give to, or give reply_all: true to reply to the original's other recipients."
				: "Give to.";
			throw new InputError(
				offered.length
					? `No one to reply to: every address in the original's ${fields} is your own (EMAIL_FROM, ${config.sendAs ? "SEND_AS, " : ""}SMTP_USER or IMAP_USER). ${advice}`
					: `No one to reply to: the original has no address in its ${fields}. ${advice}`,
			);
		}
		return { to: [first], cc: others.length ? others : undefined };
	}
	return { to: toList, cc: ccList.length ? ccList : undefined };
}

/**
 * Text as HTML text: &, <, >, " and ' as entities (the pattern matches only those five, so each has an entry).
 *
 * @param s The text (untrusted).
 * @return The text with those five characters escaped.
 */
const escapeHtml = (s: string): string =>
	s.replace(
		/[&<>"']/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c as EscapedChar],
	);

/** The line a quote or a forwarded block has where the original's HTML was left out of its text (readMail). */
const HTML_SKIPPED_LINE = "[the original is HTML that could not be turned into text]";

/** The most characters (code points) of the sender's name, or address, above a quote. */
const MAX_SENDER_CHARS = 200;

/**
 * The quoted original, as text and (for a reply with HTML) HTML. Untrusted text, copied as data: the original's HTML
 * is never used, only its plain text, escaped. Null when the original has no text, unless its source was cut
 * (textCut) or its HTML left out (htmlSkipped): then the quote is the attribution and the marker, so neither is silent.
 *
 * @param reply The original's context (replyContext): its text, whether it was cut or lacks its HTML, its From and its
 *   date.
 * @return The attribution ("On <date>, <name or address> wrote:", "the sender" without a From) and each line after
 *   "> " (the text cut at MAX_QUOTE_CHARS code points, then "> " and HTML_SKIPPED_LINE when HTML was left out, and
 *   "> [quoted text truncated]" last when cut); as HTML, the
 *   attribution in a <p> and the lines escaped in a <blockquote>. Null as above.
 */
function quoteOriginal(reply: Pick<ReplyContext, "text" | "textCut" | "htmlSkipped" | "from" | "date">): Quote | null {
	let text = lfText(reply.text);
	if (!text && reply.textCut !== true && !reply.htmlSkipped) return null;
	const end = codePointCut(text, MAX_QUOTE_CHARS);
	if (end !== -1) text = text.slice(0, end);
	const truncated = end !== -1 || reply.textCut === true;
	// The sender's text on the user's own lines: as in a forwarded block, and no longer than a name is.
	const who = [reply.from?.name, reply.from?.address]
		.map((text) => shortText(blockLine(text).trim(), MAX_SENDER_CHARS))
		.find(Boolean);
	const attribution = `${reply.date ? `On ${dateValue(reply.date)}, ` : ""}${who ?? "the sender"} wrote:`;
	const lines = text ? text.split("\n") : [];
	if (reply.htmlSkipped) lines.push(HTML_SKIPPED_LINE);
	if (truncated) lines.push("[quoted text truncated]");
	return {
		text: [attribution, ...lines.map((l) => `> ${l}`)].join("\n"),
		html: `<p>${escapeHtml(attribution)}</p><blockquote>${lines.map(escapeHtml).join("<br>")}</blockquote>`,
	};
}

/**
 * The signature argument: true (the default) appends SIGNATURE_FILE's signature, false leaves it out of this message.
 *
 * @param args The call's arguments (untrusted).
 * @return false only when signature is false; true when it is true, absent or null. Throws InputError for any other
 *   value.
 */
export function signatureOption(args: ToolArgs): boolean {
	const v = optionalString(args, "signature");
	if (v !== undefined && typeof v !== "boolean") throw new InputError("signature must be true or false");
	return v !== false;
}

/**
 * The signature, or null; a problem with the file stops the compose before anything is saved or sent.
 *
 * @param config The account's config, as readSignature reads it.
 * @return The signature text, or null when SIGNATURE_FILE is unset or the file holds nothing. Throws InputError,
 *   readSignature's message (which names no path) then ". Nothing was saved or sent; fix the file and try again.",
 *   when readSignature throws.
 */
export function composeSignature(config: SignatureConfig): string | null {
	try {
		return readSignature(config);
	} catch (err) {
		throw new InputError(`${(err as ErrorFields).message}. Nothing was saved or sent; fix the file and try again.`, {
			cause: err,
		});
	}
}

/**
 * The signature as HTML: escaped, its line breaks as <br>.
 *
 * @param signature The signature text.
 * @return The text escaped (escapeHtml), each LF as <br>.
 */
const signatureHtml = (signature: string): string => escapeHtml(signature).replace(/\n/g, "<br>");

/**
 * The body with the signature after it: text + a blank line + "-- " + the signature, in the body's line endings
 * (CRLF when the body has any); HTML (only when there is HTML) + <br><br>-- <br> (only -- <br> when no own words are above a
 * forwarded text) + the escaped signature. Trailing
 * line breaks of the body are trimmed first. A reply's quote goes after this, below the signature. In a body with a forwarded
 * text the signature goes above that text, with at least one blank line between, under the user's own words, as withForward has it.
 *
 * @param body The text and the HTML (undefined when none).
 * @param signature The signature (composeSignature's), or null for none.
 * @return The body signed; the body as given when there is no signature. With no text, the text is the signature
 *   block alone; HTML that is undefined or "" stays as it is.
 */
export function withSignature({ text, html }: MessageBody, signature: string | null): MessageBody {
	if (!signature) return { text, html };
	const body = text === undefined || text === null ? "" : String(text);
	const eol = body.includes("\r\n") ? "\r\n" : "\n";
	const textParts = splitForwardInText(withoutFinalBreaks(body));
	const signed: MessageBody = {
		text:
			`${textParts.own ? `${textParts.own}${eol}${eol}` : ""}-- ${eol}${signature.replace(/\n/g, eol)}` +
			(textParts.forwarded ? `${eol}${eol}${textParts.forwarded}` : ""),
		html,
	};
	if (html !== undefined && html !== null && html !== "") {
		const parts = splitForwardInHtml(String(html));
		const own = parts.own.trim() || !parts.forwarded ? `${parts.own}<br><br>` : parts.own;
		// Nothing of the forwarded text is changed: only the line breaks that it lacks for a blank line are added.
		const breaks = BREAKS_FIRST.exec(parts.forwarded)?.[0].match(/<br/gi)?.length ?? 0;
		const space = parts.forwarded ? "<br>".repeat(2 - breaks) : "";
		signed.html = `${own}-- <br>${signatureHtml(signature)}${space}${parts.forwarded}`;
	}
	return signed;
}

/**
 * Text with LF line breaks and no trailing ones.
 *
 * @param text The text; undefined is taken as "".
 * @return The text with each CRLF and CR as LF, without its trailing LFs.
 */
const lfText = (text: string | undefined): string => withoutFinalBreaks(String(text ?? "").replace(/\r\n?/g, "\n"));

/** The line a forwarded block starts with (B14). */
const FORWARD_LINE = "---------- Forwarded message ----------";
/**
 * The line that starts a forwarded message, as mail programs write it: Gmail's has 10 dashes and 9 (as many on both sides in
 * its older emails and in this server's), Thunderbird's has 8 and "Message".
 */
const FORWARD_STARTS = "-{4,40} Forwarded message -{4,40}";
const FORWARD_IN_TEXT = new RegExp(`^${FORWARD_STARTS}[ \\t]{0,20}$`, "im");
/** The same in HTML, between tags or line breaks, in whatever element it is. */
const FORWARD_IN_HTML = `(?:^|[>\\n])\\s{0,20}${FORWARD_STARTS}\\s{0,20}(?=[<\\n]|$)`;
/** A tag in HTML, with its quoted attributes: longer ones than these aren't seen as a tag. */
const TAG = `</?[a-z](?:[^<>"']|"[^"]{0,5000}"|'[^']{0,5000}'){0,5000}>`;
/** The line above a signature in HTML: first in it, or right after a tag. */
const SIGNATURE_IN_HTML = `-- <br>(?<=(?:^\\s*|${TAG}\\s{0,20})-- <br>)`;
/** What stands below a signature in HTML: a tag, the end, or a forwarded text after a line break or a blank. */
const LINE_END_IN_HTML = new RegExp(`^(?:\\s*(?:<|$)|\\s+${FORWARD_STARTS}\\s{0,20}(?:[<\\n]|$))`, "i");
/** The first two line breaks that some HTML starts with. */
const BREAKS_FIRST = /^(?:<br(?=[\s/>])[^<>]{0,1000}>\s{0,20}){0,2}/i;
/** An element's start or a line break at the end of some HTML, as a forwarded text has right before its first line. */
const ELEMENT_BEFORE = /<(?:div|p|span|font|b|i|strong|em|br)(?=[\s/>])[^<>]{0,1000}>\s{0,20}$/i;
/** How much HTML is given to ELEMENT_BEFORE: more than the longest that it matches. */
const MAX_ELEMENT_CHARS = 1100;
/** The most elements looked at before a forwarded text's first line; mail programs have a few. */
const MAX_ELEMENTS_BEFORE = 50;

/**
 * Where a pattern matches in some HTML, but for the matches in a <blockquote>: those are part of the email that a reply quotes.
 *
 * @param html The HTML to search.
 * @param pattern The pattern's source, without groups that capture.
 * @return The start and the end of each match, in order.
 */
function matchesOutsideQuotes(html: string, pattern: string): { start: number; end: number }[] {
	const matches: { start: number; end: number }[] = [];
	let depth = 0;
	for (const match of html.matchAll(new RegExp(`<(/?)blockquote(?=[\\s/>])|${pattern}`, "gi"))) {
		if (match[1] === "/") depth = Math.max(0, depth - 1);
		else if (match[1] === "") depth++;
		else if (depth === 0) matches.push({ start: match.index, end: match.index + match[0].length });
	}
	return matches;
}

/**
 * Where a forwarded text starts in some HTML: the line that starts it, with the elements that open right before it.
 *
 * @param html The HTML to search: a stored draft's, or a new body's.
 * @return The index, or -1 when no forwarded text is in it (matchesOutsideQuotes).
 */
function forwardStartInHtml(html: string): number {
	const [line] = matchesOutsideQuotes(html, FORWARD_IN_HTML);
	if (!line) return -1;
	let start = line.start + (/[>\n]/.test(html.charAt(line.start)) ? 1 : 0);
	for (let i = 0; i < MAX_ELEMENTS_BEFORE; i++) {
		const tail = html.slice(Math.max(0, start - MAX_ELEMENT_CHARS), start);
		const element = ELEMENT_BEFORE.exec(tail);
		if (!element) break;
		start -= tail.length - element.index;
	}
	return start;
}

/** A body's text or HTML in two: the user's own part, and the forwarded text after it, "" when there is none. */
type SplitBody = { own: string; forwarded: string };

/**
 * A text in two: the user's own part, and the forwarded text after it.
 *
 * @param text The text, with any line endings.
 * @return `own`, without its trailing line breaks when a forwarded text follows, and `forwarded`, "" when there is none.
 */
function splitForwardInText(text: string): SplitBody {
	const start = text.search(FORWARD_IN_TEXT);
	return start === -1
		? { own: text, forwarded: "" }
		: { own: withoutFinalBreaks(text.slice(0, start)), forwarded: text.slice(start) };
}

/**
 * HTML in two, as splitForwardInText does with text.
 *
 * @param html The HTML to split.
 * @return `own`, and `forwarded`, "" when there is none.
 */
function splitForwardInHtml(html: string): SplitBody {
	const start = forwardStartInHtml(html);
	return start === -1 ? { own: html, forwarded: "" } : { own: html.slice(0, start), forwarded: html.slice(start) };
}

/**
 * Where a Markdown body stops being the user's own (B68): a signature's "-- " line, a forwarded block, or a reply's quote
 * at the end ("... wrote:" and lines that start with ">"). A body has them when it is a saved draft's, edited. The
 * "... wrote:" line may start with ">" (a sender's name can), but only when the line above it doesn't: a long quote read again
 * from each of its lines takes minutes.
 */
const NOT_MARKDOWN = [/^-- $/m, FORWARD_IN_TEXT, /^(?<!^>.*\r?\n).* wrote:\r?\n(?:>.*(?:\r?\n|$))+\s*$(?![\s\S])/m];

/**
 * Text as HTML, as this server writes a signature and a forwarded block: escaped, each line break as <br>, the block in a
 * <div>.
 *
 * @param text What follows the user's own words in a body, from the first NOT_MARKDOWN match: a signature, a forwarded block or a
 *   reply's quote, or several of them; "" for none.
 * @return The same lines as HTML.
 */
function plainHtml(text: string): string {
	const html = signatureHtml(lfText(text));
	const block = html.search(new RegExp(`(?<=^|<br>)${FORWARD_STARTS}(?=<br>|$)`, "i"));
	return block === -1 ? html : `${html.slice(0, block)}<div>${html.slice(block)}</div>`;
}

/**
 * The call's arguments with `body_format` applied (B68): a Markdown body becomes the text and the HTML, as if the caller had
 * given both. What follows the user's own text in it (NOT_MARKDOWN) stays as typed, in both. The signature, a reply's quote
 * and a forwarded block are added later, so they are never read as Markdown.
 *
 * @param args The call's arguments (untrusted): body_format, body and html are read.
 * @return `args` itself unless body_format is "markdown"; then a copy with `body` and `html` set. Throws InputError when
 *   body_format is neither "text" nor "markdown"; and with "markdown" when html is given, when body is missing or isn't
 *   text, and as renderMarkdown throws. Reads nothing else, so it can come before any connection.
 */
export function bodyArgs<Args extends ToolArgs>(args: Args): Args {
	const format = optionalString(args, "body_format");
	if (format === undefined || format === "text") return args;
	if (format !== "markdown") throw new InputError('body_format must be "text" or "markdown"');
	if (optionalString(args, "html") !== undefined) {
		throw new InputError('html can\'t be given with body_format "markdown": the HTML is made from body');
	}
	const body = textArg(args, "body");
	if (body === undefined) throw new InputError('body is required with body_format "markdown"');
	const starts = NOT_MARKDOWN.map((pattern) => body.search(pattern)).filter((start) => start !== -1);
	const end = Math.min(body.length, ...starts);
	const { text, html } = renderMarkdown(body.slice(0, end));
	const rest = body.slice(end);
	return { ...args, body: text + rest, html: [html, plainHtml(rest)].filter(Boolean).join("<br><br>") };
}

/**
 * A stored draft's own signature block, as withSignature wrote it: in text, what follows its last "-- " line, also when a
 * forwarded text starts right below that line; in HTML, what follows its last "<br>-- <br>" that isn't in a quote (<blockquote>), or a "-- <br>" that starts the HTML (white space aside) when a forwarded text follows below. Null when there is none (or nothing follows it). A reply's block runs on
 * through the quote below the signature, which an edit of the draft's own body keeps too. In a draft with a forwarded text, only
 * what is above that text is searched and taken: a "-- " line below it is most likely its sender's (R2.2, CS7).
 *
 * @param stored The stored draft as mailparser parsed it: its text, and its HTML (false when none).
 * @return The text block and the HTML block, each null as above.
 */
export function storedSignatureBlocks(stored: Pick<ParsedMail, "text" | "html">): SignatureBlocks {
	const text = `\n${lfText(stored.text)}`;
	const { own } = splitForwardInText(text);
	// A forwarded text's first line right below the "-- " line is the signature's own first line.
	const isAll = own.length < text.length && own.endsWith("\n-- ");
	const ti = isAll ? own.length - "\n-- ".length : own.lastIndexOf("\n-- \n");
	const html = String(stored.html || "");
	const forward = forwardStartInHtml(html);
	// First in the HTML, the line is withSignature's only above a forwarded text.
	const line = matchesOutsideQuotes(html, `${forward === -1 ? "<br>" : "(?:^\\s*|<br>)"}-- (?=<br>)`)
		.filter(({ start }) => forward === -1 || start < forward)
		.at(-1);
	const from = line ? line.end + "<br>".length : 0;
	return {
		text: ti === -1 ? null : (isAll ? text : own).slice(ti + "\n-- \n".length) || null,
		html: line ? html.slice(from, forward === -1 || forward < from ? undefined : forward) || null : null,
	};
}

/**
 * Whether a new update_draft body already has a signature (D15): the exact block this server writes, "-- " then the
 * signature as whole lines (any line endings), with the current signature or the stored draft's own block (so an
 * edit of the draft's own body keeps the signature it was written with after SIGNATURE_FILE changed, and never gets
 * a second). Either counts only above a forwarded text, whose own signature can be the same: the user may forward an email
 * of theirs. With any other "-- " line the body is signed.
 *
 * @param text The new body; undefined is taken as "".
 * @param signature The current signature.
 * @param stored The stored draft's own text block (storedSignatureBlocks'), or null.
 * @return true when the body holds a "-- " line and then either block as whole lines, above a forwarded text; false otherwise.
 */
export const textHasSignature = (text: string | undefined, signature: string, stored: string | null): boolean => {
	const whole = `\n${lfText(text)}\n`;
	const forward = whole.search(FORWARD_IN_TEXT);
	/** Whether a block stands above any forwarded text. The signature itself may hold a line like that text's first, so it counts by where it starts. */
	const isAbove = (block: string): boolean => {
		const start = whole.indexOf(`\n-- \n${block}\n`);
		return start !== -1 && (forward === -1 || start < forward);
	};
	return isAbove(signature) || Boolean(stored && isAbove(stored));
};

/**
 * Whether some HTML has "-- <br>" and then `block` as whole lines, outside a quote (matchesOutsideQuotes) and above a
 * forwarded text: the block itself may hold a line like that text's first. In HTML any tag counts as the start or the end of a line.
 *
 * @param html The HTML to search.
 * @param block The signature as HTML.
 * @return true when it has.
 */
function hasHtmlBlock(html: string, block: string): boolean {
	const forward = forwardStartInHtml(html);
	return matchesOutsideQuotes(html, SIGNATURE_IN_HTML).some(({ start, end }) => {
		if (forward !== -1 && start >= forward) return false;
		const next = end + block.length;
		const rest = html.slice(next, next + MAX_ELEMENT_CHARS);
		const isLineEnd = block.endsWith(">") || next === forward || LINE_END_IN_HTML.test(rest);
		return html.startsWith(block, end) && isLineEnd;
	});
}

/**
 * The same in HTML: "-- <br>" then the current signature escaped, or the stored draft's own block.
 *
 * @param html The new HTML; undefined is taken as "".
 * @param signature The current signature.
 * @param stored The stored draft's own HTML block (storedSignatureBlocks'), or null.
 * @return true when the HTML holds "-- <br>" and then either block, above a forwarded text; false otherwise.
 */
export const htmlHasSignature = (html: string | undefined, signature: string, stored: string | null): boolean => {
	const whole = String(html ?? "");
	return hasHtmlBlock(whole, signatureHtml(signature)) || (stored !== null && hasHtmlBlock(whole, stored));
};

/**
 * Whether reply_to_uid is given: null counts as not given, as for every other optional argument (2.1.1, CO10).
 *
 * @param args The call's arguments (untrusted).
 * @return true when reply_to_uid is neither undefined nor null; false otherwise.
 */
export const replyGiven = (args: ToolArgs): boolean => args.reply_to_uid !== undefined && args.reply_to_uid !== null;

/**
 * reply_all, quote_original and reply_to_latest (B25): booleans, and only with reply_to_uid.
 *
 * @param args The call's arguments (untrusted).
 * @return replyAll (reply_all is true), quote (quote_original isn't false) and latest (reply_to_latest isn't false).
 *   Throws InputError, in that order of the three, for one that isn't a boolean or is given without reply_to_uid.
 */
export function replyOptions(args: ToolArgs): ReplyOptions {
	const out: ReplyFlags = {};
	for (const key of ["reply_all", "quote_original", "reply_to_latest"]) {
		const v = optionalString(args, key);
		if (v === undefined) continue;
		if (typeof v !== "boolean") throw new InputError(`${key} must be true or false`);
		if (!replyGiven(args)) throw new InputError(`${key} is used only with reply_to_uid`);
		out[key] = v;
	}
	return {
		replyAll: out.reply_all === true,
		quote: out.quote_original !== false,
		latest: out.reply_to_latest !== false,
	};
}

/**
 * The reply's body with the quote below it: text after a blank line; HTML (only when the reply has HTML) after the
 * reply's own, the attribution as its own <p> block.
 *
 * @param body The reply's text and HTML (with its signature).
 * @param quoted The quote (quoteOriginal's), or null for none.
 * @return The body with the quote; the body as given without one.
 */
function withQuote({ text, html }: MessageBody, quoted: Quote | null): MessageBody {
	if (!quoted) return { text, html };
	return {
		text: `${text ? `${withoutFinalBreaks(String(text))}\n\n` : ""}${quoted.text}`,
		html: html !== undefined && html !== "" ? `${html}${quoted.html}` : html,
	};
}

/** How a reply's subject starts in English, German (AW:), the Nordic languages (SV:) and Dutch (Antw:), as mail programs write it (B106). */
const REPLY_PREFIX = /^(?:re|aw|sv|antw)\s*:/i;

/** How a forward's subject starts in English and German (WG:). */
const FORWARD_PREFIX = /^(?:fwd?|wg)\s*:/i;

/**
 * A reply's subject: "Re: " and the subject (trimmed), unless that already starts like a reply's (REPLY_PREFIX).
 *
 * @param subject The subject given, else the original's.
 * @return The subject, trimmed, with "Re: " before it unless it has such a prefix.
 */
function reSubject(subject: string): string {
	const s = (subject || "").trim();
	return REPLY_PREFIX.test(s) ? s : `Re: ${s}`;
}

/**
 * A forward's subject: "Fwd: " and the original's, unless that already starts like a forward's (FORWARD_PREFIX).
 *
 * @param subject The original's subject.
 * @return The subject, trimmed, with "Fwd: " before it unless it has such a prefix.
 */
function fwdSubject(subject: string): string {
	const s = (subject || "").trim();
	return FORWARD_PREFIX.test(s) ? s : `Fwd: ${s}`;
}

/**
 * A header value of the original as the forwarded block writes it (R2.2, CS3): every control character (C0 and C1, CR
 * and LF among them), line and paragraph separator (U+2028, U+2029) and bidi control (U+061C, U+200E, U+200F,
 * U+202A-U+202E, U+2066-U+2069) made a space, so no client shows a line break or reordered text that the sender wrote
 * as part of a header line. Other format characters (the zero-width joiner in an emoji) are kept. B25's refusal
 * quotes the newer message's From and Subject through it too.
 *
 * @param value The value (untrusted: any value, as `String()` writes it).
 * @return The text with each run of those characters as one space; "" for undefined or null.
 */
export const blockLine = (value: unknown): string =>
	value === undefined || value === null
		? ""
		: String(value).replace(/[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu, " ");

/**
 * The forwarded block's lines (B14): the "---------- Forwarded message ----------" line; From, Date, Subject, To and
 * Cc of the original, one line each (Subject always, the others when the original has them); a blank line and the
 * original's plain text, unquoted, cut at MAX_QUOTE_CHARS code points, then HTML_SKIPPED_LINE when its HTML was left out
 * and "[forwarded text truncated]" when it was cut (here or by quotedText's read). Untrusted text, copied as data: the original's HTML is never used.
 *
 * @param fwd The forward's context (forwardContext's).
 * @return The block's lines, each header value through blockLine.
 */
function forwardLines(fwd: ForwardBlock): string[] {
	let text = lfText(fwd.text);
	const end = codePointCut(text, MAX_QUOTE_CHARS);
	if (end !== -1) text = text.slice(0, end);
	const truncated = end !== -1 || fwd.textCut === true;
	const date = fwd.date instanceof Date ? dateValue(fwd.date) : blockLine(fwd.date);
	/** A header's line in a list, or an empty list when it has no value. */
	const field = (name: string, value: string | undefined): string[] => (value ? [`${name}: ${blockLine(value)}`] : []);
	const body = [
		...(text ? text.split("\n") : []),
		...(fwd.htmlSkipped ? [HTML_SKIPPED_LINE] : []),
		...(truncated ? ["[forwarded text truncated]"] : []),
	];
	return [
		FORWARD_LINE,
		...field("From", formatAddresses(fwd.from)),
		...field("Date", date),
		`Subject: ${blockLine(fwd.subject)}`,
		...field("To", formatAddresses(fwd.to)),
		...field("Cc", formatAddresses(fwd.cc)),
		...(body.length ? ["", ...body] : []),
	];
}

/**
 * A forward's body (B14): the user's text (with its signature) and, after a blank line, the forwarded block. HTML only
 * when the user gave html or the original has HTML: the user's HTML (or, without one, the user's text escaped, its line
 * breaks as <br>), then the block escaped, line breaks as <br>. The original's HTML is never copied, so its scripts and
 * images (embedded or remote) never reach the message.
 *
 * @param body The user's text and HTML (with the signature).
 * @param fwd The forward's context (forwardContext's).
 * @return The text, and the HTML (undefined when the user gave none and the original has none).
 */
function withForward({ text, html }: MessageBody, fwd: ForwardBlock): MessageBody {
	const lines = forwardLines(fwd);
	const own = text ? withoutFinalBreaks(String(text)) : "";
	const givenHtml = html !== undefined && html !== null && html !== "";
	const ownHtml = givenHtml ? html : own ? escapeHtml(own).replace(/\r?\n/g, "<br>") : "";
	return {
		text: `${own ? `${own}\n\n` : ""}${lines.join("\n")}`,
		html:
			givenHtml || fwd.hasHtml
				? `${ownHtml ? `${ownHtml}<br><br>` : ""}<div>${lines.map(escapeHtml).join("<br>")}</div>`
				: undefined,
	};
}

/**
 * The files read from outbox/ attached to `mail` (none when not given), after a forward's own (B14).
 *
 * @param mail The message (mailFromArgs'); its attachments become a new list with the files at the end.
 * @param files The files from outbox/ (outboxAttachments'), or undefined.
 * @return `mail` itself.
 */
export function attachFiles(mail: ComposedMail, files: OutboxFiles): ComposedMail {
	if (files?.length) mail.attachments = [...(mail.attachments || []), ...files.map((f) => f.attachment)];
	return mail;
}

/**
 * Build the nodemailer message object from tool args, plus the reply context (replyContext) for a reply, else
 * undefined. The options are replyOptions(args)'s: `{ replyAll }`, required (with reply_all a reply also addresses the
 * original's To and Cc). `fwd` is a forward's context (forwardContext, B14): the forwarded block goes below the body
 * and signature, the original's attachments are attached, its Message-ID goes in X-Forwarded-Message-Id, and there is
 * no In-Reply-To or References (a new conversation).
 *
 * @param config The account's config: EMAIL_FROM, the owner's addresses (a reply's recipients) and the signature's.
 * @param args The call's arguments (untrusted): from, to, cc, bcc, subject, body, html and signature are read.
 * @param reply The reply's context, or undefined for a message that isn't a reply.
 * @param options `replyAll` (replyOptions').
 * @param fwd The forward's context, or undefined.
 * @return The message: its sender (chooseSender's), its recipients (recipientsArg's, or a reply's computed ones), the subject on one line (oneLine),
 *   the body with the signature and then the quote or the forwarded block, the date now, NO_CONTENT_ACCESS;
 *   `forwardedAttachments` for a forward with include_attachments, `replyToDiffers` for a computed reply whose Reply-To
 *   isn't its From. Throws InputError when to (or, for a reply, every computed address) or the subject is missing, when an
 *   argument read isn't text, and as chooseSender, recipientsArg, replyRecipients, signatureOption and composeSignature throw. Reads and
 *   sends nothing.
 */
export function mailFromArgs(
	config: ComposeConfig,
	args: ToolArgs,
	reply: ReplyContext | undefined,
	{ replyAll }: Pick<ReplyOptions, "replyAll">,
	fwd?: ForwardContext,
): ComposedMail {
	// A blank to or cc is not given (2.1.1, CO9): a reply then still gets its computed recipients.
	/** The argument's recipients, or undefined when there are none. */
	const given = (field: "to" | "cc" | "bcc"): Recipients | undefined => {
		const list = recipientsArg(args, field);
		return list?.length ? list : undefined;
	};
	let to = given("to");
	let cc = given("cc");
	const bcc = given("bcc");
	const explicitTo = to !== undefined;
	if (reply) ({ to, cc } = replyRecipients(config, reply, { replyAll, to, cc }));
	if (!to) {
		throw new InputError("to is required (or give reply_to_uid to reply to the sender)");
	}
	let subject = oneLine(textArg(args, "subject"));
	if (reply) subject = reSubject(subject ?? reply.subject);
	// A blank subject is not given for a forward: it gets "Fwd: <original subject>" (B14 review).
	if (fwd && (subject === undefined || subject.trim() === "")) subject = oneLine(fwdSubject(fwd.subject));
	if (subject === undefined) throw new InputError("subject is required");
	// Body, then the signature, then (for a reply) the quote or (for a forward) the forwarded block.
	const signature = signatureOption(args) ? composeSignature(config) : null;
	const signed = withSignature({ text: textArg(args, "body") ?? "", html: textArg(args, "html") }, signature);
	const { text, html } = fwd
		? withForward(signed, fwd)
		: withQuote(signed, reply && reply.text !== undefined ? quoteOriginal(reply) : null);
	const mail: ComposedMail = {
		from: chooseSender(config, args, reply),
		to,
		cc,
		bcc,
		subject,
		text,
		html,
		inReplyTo: reply?.inReplyTo,
		references: reply?.references,
		date: new Date(),
		...NO_CONTENT_ACCESS,
	};
	if (fwd?.attachments.length) mail.attachments = [...fwd.attachments];
	// Checked by oneMessageId (one <id>, printable ASCII), so it is written as it is.
	if (fwd?.messageId) mail.headers = { "X-Forwarded-Message-Id": { prepared: true, value: fwd.messageId } };
	if (fwd?.included) {
		// The result's forwarded_attachments (the original's, as attached); not enumerable, so it never reaches nodemailer.
		// risky: true for a name download_attachment would flag (R2.2, CS5): it runs code when opened, and goes out from
		// the user's own address.
		const list = fwd.attachments.map((a): ForwardedEntry => ({
			filename: a.filename,
			size: a.content.length,
			...(riskyName(safeFileName(a.filename)) ? { risky: true } : {}),
		}));
		Object.defineProperty(mail, "forwardedAttachments", { value: list, enumerable: false });
	}
	// 2.1.1 (CS4): a computed reply goes to the original's Reply-To; when that is not its From, the result says so.
	// Not enumerable, so it never reaches nodemailer.
	if (reply && !explicitTo && reply.hasReplyTo) {
		const fromAddress = reply.from?.address?.toLowerCase();
		if (reply.replyTo.some((a) => a.address.toLowerCase() !== fromAddress)) {
			Object.defineProperty(mail, "replyToDiffers", {
				value: {
					from: shortAddresses(reply.from ? [reply.from] : [], READ_ADDRESSES) ?? null,
					reply_to: shortAddresses(reply.replyTo, READ_ADDRESSES),
				},
				enumerable: false,
			});
		}
	}
	return mail;
}
