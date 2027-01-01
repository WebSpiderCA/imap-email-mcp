/**
 * IMAP Email MCP Server (Enterprise Fork): a message's body structure (BODYSTRUCTURE): its parts and attachments,
 * previews, the links an HTML body shows (htmlLinks), and the FETCH of a set of UIDs that every listing reads through
 * (fetchByUid).
 *
 * @license MIT
 */

import type { FetchMessageObject, FetchQueryObject, ImapFlow, MessageStructureObject } from "imapflow";
// imapflow's UID-set packing and its merge of one message's FETCH rows (package export ./lib/*.js), for fetchByUid
import { mergeFetchRows, packMessageRange } from "imapflow/lib/tools.js";
import type { Attachment } from "mailparser";
import { ImapError } from "./errors.ts";
import { codePointCut, shortFilename } from "./format.ts";
import { withoutEmbeddedBytes } from "./mailText.ts";

/** The client fetchByUid and fetchPreviews FETCH with: imapflow's, of which only fetchAll is used. */
type FetchClient = Pick<ImapFlow, "fetchAll">;

/**
 * A body text leaf as messageParts gives it (its `text` or `html`): the part number, the type (lower case), the
 * transfer encoding (lower case) and the charset as the structure names them (undefined when it names none), the size
 * in bytes as stored when the structure gives a whole number for it, and, for the text leaf only, `flowed` (true, or
 * `delsp` with DelSp=yes) when it is format=flowed (RFC 3676). The values are the sender's text: data, never a path.
 */
type BodyPart = {
	part: string;
	type: string;
	encoding: string | undefined;
	charset: string | undefined;
	size?: number;
	flowed?: true | "delsp";
};

/**
 * An entry of messageParts' attachments: every leaf that is not the body text, in walk order. `index` is 0-based, the
 * same for the same message every time. `size` is in bytes as stored (transfer-encoded), as the structure gives it.
 * `embedded` is true only for an embedded image; `charset` is present only when the part names one that is a bare
 * token (CHARSET), and `method` only for a calendar file that names one (calendarMethod); `body_part` (more of the body) and `signature` (a multipart/signed signature) are present, and
 * true, only for those entries, which are listed but are not attachments; so is `delivery_status` (a report on an email's
 * delivery), which a forward carries all the same (B85). Filenames and types are the sender's text:
 * data, never a path.
 */
type PartAttachment = {
	index: number;
	part: string;
	filename: string | undefined;
	content_type: string;
	size: number | undefined;
	encoding: string | undefined;
	disposition: string | undefined;
	embedded: boolean;
	charset?: string;
	method?: string;
	body_part?: true;
	signature?: true;
	delivery_status?: true;
};

/** messageParts' result: the body text leaves (null when there is none) and every other leaf. */
type MessageParts = { text: BodyPart | null; html: BodyPart | null; attachments: PartAttachment[] };

/**
 * What previewText reads of a body part: its type, and its transfer encoding and charset when known (a BodyPart, or
 * the same fields given alone).
 */
type PreviewBody = Pick<BodyPart, "type"> & Partial<Pick<BodyPart, "encoding" | "charset">>;

/** An attachment as mailparser parsed it (its own types), with the fields attachmentList reads. */
type ParsedAttachment = Pick<Attachment, "filename" | "contentType" | "size" | "contentDisposition" | "partId">;

/** get_email's attachment entry without a body structure: mailparser's attachment, as in 2.0 (no index, no embedded). */
type ParsedListing = {
	filename: string | undefined;
	content_type: string;
	size: number;
	disposition: string | undefined;
};

/**
 * get_email's attachment entry from the body structure: a PartAttachment's index, filename, type and disposition, the
 * decoded size (mailparser's, or decodedSize's estimate), and `embedded`, `body_part` and `signature` only when true.
 */
type ListedAttachment = {
	index: number;
	filename: string | undefined;
	content_type: string;
	size: number | undefined;
	disposition: string | undefined;
	embedded?: true;
	body_part?: true;
	signature?: true;
	delivery_status?: true;
};

/** What shownInHtml reads of a kept attachment (attachments.ts's keptAttachments): its Content-ID, when it has one. */
type CidAttachment = { cid?: string | undefined };

/** `Number.isSafeInteger` as a type guard, so a size that passes reads as a number: the same call, the same result. */
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

/** `Number.isFinite` as a type guard, so a size that passes reads as a number: the same call, the same result. */
const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

/**
 * A UID FETCH of `uids` (with `query`; the UIDs sent as a packed set) in the open folder: a row for each UID asked for
 * that the server has, in the order asked, and nothing else (2.3 audit, ST1). imapflow gives a fetch every untagged
 * FETCH that arrives while it runs, and a server may send one at any time (RFC 3501 §7.4.2: another client flagged a
 * message), so a row without a UID, or for a message not asked for, is dropped, and the rows a server sends for one
 * message (split, or a flag update in between) are merged in order, as imapflow's fetchOne merges them.
 *
 * @param client The IMAP client, with the folder open.
 * @param uids The UIDs to fetch (validated UIDs; duplicates are asked for once). None: nothing is sent.
 * @param query What to fetch for each, as imapflow's fetchAll takes it; `uid: true` is added (a `uid` the
 *   query sets itself is the one sent). The FETCH is always a UID FETCH.
 * @return A promise of one row per UID asked for that the server returned, in the order first asked (`[]` for no
 *   UIDs). It rejects with imapflow's error when the FETCH fails (a lost connection, a NO or BAD), and with an ImapError when the
 *   server gives only a part of them and the rest can't be asked for.
 */
export async function fetchByUid(
	client: FetchClient,
	uids: readonly number[],
	query: FetchQueryObject,
): Promise<FetchMessageObject[]> {
	const asked = [...new Set(uids)];
	if (!asked.length) return [];
	const wanted = new Set(asked);
	const rows = new Map<number, FetchMessageObject[]>();
	for (let left = asked; left.length;) {
		// A server may give only the newest of them (RFC 9738), down to a UID that it names: the others aren't gone.
		let rest: number[] = [];
		const options = {
			uid: true,
			/** Notes which emails the server left out. */
			onMessageLimit: ({ uid: lowest }: { uid?: number | undefined }): void => {
				rest = lowest === undefined ? left : left.filter((uid) => uid < lowest);
			},
		};
		for (const row of await client.fetchAll(packMessageRange(left), { uid: true, ...query }, options)) {
			if (!wanted.has(row?.uid)) continue;
			if (!rows.has(row.uid)) rows.set(row.uid, []);
			rows.get(row.uid)!.push(row);
		}
		if (rest.length === left.length)
			throw new ImapError("The server gave only a part of the emails asked for: too many for it at once");
		left = rest;
	}
	return asked.filter((uid) => rows.has(uid)).map((uid) => mergeFetchRows(rows.get(uid)!));
}

/** A preview's length, in Unicode code points. */
export const PREVIEW_CHARS = 160;

/** The most bytes of a message's body text fetched for its preview, unless they show none (PREVIEW_RETRY_BYTES). */
const PREVIEW_BYTES = 4096;

/**
 * The most bytes fetched of a longer HTML body whose first PREVIEW_BYTES hold no text: newsletters often start with
 * their styles. In a real mailbox the text of such mail started 4 to 12 KB in, before the transfer encoding (B99).
 */
const PREVIEW_RETRY_BYTES = 32768;

/** A MIME part number as imapflow numbers the BODYSTRUCTURE: "1", "1.2", ... */
export const PART_NUMBER = /^[1-9]\d*(\.[1-9]\d*)*$/;

/**
 * The attachment rule, in one place: listing (has_attachments), get_email's attachment list and, later,
 * download_attachment use it. `structure` is imapflow's parsed BODYSTRUCTURE.
 *
 * The leaves (non-multipart parts; a message/rfc822 part is one leaf, a forwarded message is one attachment) are
 * walked depth first. The body text is the first text/plain leaf and the first text/html leaf that has neither
 * Content-Disposition: attachment nor a filename (disposition filename, or Content-Type name). Every other leaf is an
 * attachment, except an image with a Content-ID inside multipart/related that is not marked attachment: that one is
 * embedded (shown in the HTML, not an attachment). This is the spec's rule: a leaf that isn't body text is an
 * attachment because it is marked attachment, or has a filename and is not embedded, or is not text, or is a text
 * part other than the first text/plain or text/html body part.
 *
 * The structure is the sender's (untrusted): a node that is not an object is skipped, a missing type is read as
 * text/plain, and the walk's depth is the structure's, which imapflow's parser bounds (it nests at most 100 levels).
 *
 * @param structure imapflow's parsed BODYSTRUCTURE, or nothing (then there is no body and no attachment).
 * @return `{ text, html, attachments }`. text and html are the body leaves ({ part, type, encoding, charset, and size
 *   (bytes as stored) when the structure gives it; the text leaf also has flowed: true or 'delsp' for format=flowed })
 *   or null.
 *   attachments lists every other leaf in walk order, embedded images included: { index (0-based, the same for the
 *   same message every time), part, filename, content_type, size (bytes as stored, transfer-encoded), encoding,
 *   disposition, embedded (true only for an embedded image), charset (when the part names one that is a bare token),
 *   method (a calendar file's, as calendarMethod gives it), body_part: true (a further text/plain or text/html part with no filename, not marked attachment: more of the
 *   body), signature: true (a multipart/signed signature part), delivery_status: true (a multipart/report's own part) }. The last three are listed, with their index, but are
 *   not attachments (2.1.1, CO1). Filenames and types are the sender's text: data, never a path. Throws nothing for a
 *   structure imapflow parsed (a hand-made one whose type can't be made a string, or whose childNodes can't be
 *   iterated, throws TypeError; one nested past the stack, about 200,000 levels, throws RangeError).
 */
export function messageParts(structure: MessageStructureObject | undefined): MessageParts {
	const out: MessageParts = { text: null, html: null, attachments: [] };
	/**
	 * Put a part in `out`, or each part of a multipart, in order and at any depth.
	 *
	 * @param node The part; anything but an object is passed over.
	 * @param inRelated Whether a multipart/related is above it: an image with a Content-ID there is embedded unless it is marked attachment.
	 * @param parent The type of the multipart right above it; null for the message itself.
	 */
	const walk = (node: MessageStructureObject | undefined, inRelated: boolean, parent: string | null): void => {
		if (!node || typeof node !== "object") return;
		const type = String(node.type || "text/plain").toLowerCase();
		if (type.startsWith("multipart/")) {
			for (const child of node.childNodes || []) walk(child, inRelated || type === "multipart/related", type);
			return;
		}
		// A single-part message has no part number in imapflow's structure; IMAP numbers its body 1.
		const part = node.part || "1";
		const disposition = node.disposition ? String(node.disposition).toLowerCase() : undefined;
		const filename = node.dispositionParameters?.filename || node.parameters?.name || undefined;
		const encoding = node.encoding ? String(node.encoding).toLowerCase() : undefined;
		if (disposition !== "attachment" && !filename) {
			const slot = type === "text/plain" ? "text" : type === "text/html" ? "html" : null;
			if (slot && !out[slot]) {
				out[slot] = { part, type, encoding, charset: node.parameters?.charset };
				// The part's size, so a reply's quote knows a part longer than it read (B12 review)
				if (isSafeInteger(node.size) && node.size >= 0) out[slot].size = node.size;
				// format=flowed (RFC 3676), for a reply's quote, which reads the part on its own (B12, CO6)
				if (slot === "text" && String(node.parameters?.format || "").toLowerCase() === "flowed") {
					out[slot].flowed = String(node.parameters?.delsp || "").toLowerCase() === "yes" ? "delsp" : true;
				}
				return;
			}
		}
		const embedded = disposition !== "attachment" && inRelated && type.startsWith("image/") && Boolean(node.id);
		// 2.1.1 (CO1): a further text/plain or text/html part without a filename that isn't marked attachment (a mailing
		// list's footer, Apple Mail's HTML split around an image) is more of the body, which mailparser joins into the
		// text and HTML; a multipart/signed message's signature is not an attachment either. Both keep their index, so
		// a real attachment's index is the same as in 2.1.0.
		const bodyPart = disposition !== "attachment" && !filename && (type === "text/plain" || type === "text/html");
		const signature = parent === "multipart/signed" && SIGNATURE_TYPES.has(type);
		const isReport = parent === "multipart/report" && DELIVERY_REPORT_TYPES.has(type);
		// The charset a text attachment's bytes are in, for a forward that carries it (B14); never shown in a result.
		const charset =
			typeof node.parameters?.charset === "string" && CHARSET.test(node.parameters.charset)
				? node.parameters.charset
				: undefined;
		// What an invitation asks of its reader (RFC 6047): without it a mail program offers no answer to a forwarded one.
		const method = calendarMethod(type, node.parameters?.method);
		out.attachments.push({
			index: out.attachments.length,
			part,
			filename,
			content_type: type,
			size: node.size,
			encoding,
			disposition,
			embedded,
			...(charset ? { charset } : {}),
			...(method ? { method } : {}),
			...(bodyPart ? { body_part: true } : {}),
			...(signature ? { signature: true } : {}),
			...(isReport ? { delivery_status: true } : {}),
		});
	};
	walk(structure, false, null);
	return out;
}

/** The signature parts of multipart/signed (RFC 1847): S/MIME and OpenPGP. */
const SIGNATURE_TYPES = new Set([
	"application/pkcs7-signature",
	"application/x-pkcs7-signature",
	"application/pgp-signature",
]);

/** The part of a delivery report that a program can read (RFC 3464, RFC 6533); mailparser puts the first in the text. */
const DELIVERY_REPORT_TYPES = new Set(["message/delivery-status", "message/global-delivery-status"]);

/**
 * An entry of messageParts' attachments that is not an attachment: an embedded image, more body text, a signature.
 *
 * @param a The entry (its embedded, body_part and signature are read).
 * @return `true` when it is one of those three, `false` when it is an attachment or a delivery report, which a forward carries too.
 */
export const notAttachment = (a: Pick<PartAttachment, "embedded" | "body_part" | "signature">): boolean =>
	a.embedded || a.body_part === true || a.signature === true;

/**
 * Whether an entry of messageParts' attachments is what a reader calls an attachment: what `has_attachments` counts, and what
 * download_attachment saves without an index.
 *
 * @param a The entry (its marks are read).
 * @return `true` for an attachment, `false` for an embedded image, more body text, a signature or a delivery report.
 */
export const isAttachment = (
	a: Parameters<typeof notAttachment>[0] & Pick<PartAttachment, "delivery_status">,
): boolean => !notAttachment(a) && !a.delivery_status;

/**
 * Whether a message has an attachment by the rule above.
 *
 * @param parts messageParts' result (its attachments are read).
 * @return `true` when an entry is an attachment (isAttachment), `false` when none is.
 */
export const hasAttachments = (parts: Pick<MessageParts, "attachments">): boolean =>
	parts.attachments.some(isAttachment);

/**
 * About how many bytes a stored part decodes to: base64 (76-character lines) shrinks by a quarter, less line breaks.
 *
 * @param a The part (its encoding and its size as stored are read).
 * @return The estimate for a base64 part with a finite size; otherwise the size as stored, as given (undefined when
 *   the structure gave none).
 */
export const decodedSize = (a: Pick<PartAttachment, "encoding" | "size">): number | undefined =>
	a.encoding === "base64" && isFiniteNumber(a.size)
		? Math.floor(((a.size - 2 * Math.floor(a.size / 78)) * 3) / 4)
		: a.size;

/**
 * get_email's attachment list: messageParts' attachments, with the decoded size mailparser measured for the same part
 * (same part number and filename) or, failing that, decodedSize's estimate. Without a body structure (a server that
 * didn't give one, or one imapflow couldn't parse) the list is mailparser's, as in 2.0, without index or embedded:
 * an empty list would say the message has no attachments.
 *
 * @param structure imapflow's parsed BODYSTRUCTURE, or nothing when the server gave none.
 * @param parsedAttachments mailparser's attachments of the same message, or nothing (read as none).
 * @return With a structure, an entry per messageParts attachment (index, filename, content_type, size, disposition,
 *   and embedded, body_part, signature when true); without one, mailparser's list (filename, content_type, size,
 *   disposition). Throws as messageParts does (nothing for a structure imapflow parsed).
 */
export function attachmentList(
	structure: MessageStructureObject | undefined,
	parsedAttachments: readonly ParsedAttachment[] | undefined,
): ParsedListing[] | ListedAttachment[] {
	if (!structure) {
		return (parsedAttachments || []).map((a) => ({
			filename: shortFilename(a.filename),
			content_type: a.contentType,
			size: a.size,
			disposition: a.contentDisposition,
		}));
	}
	return messageParts(structure).attachments.map((a): ListedAttachment => {
		const same = (parsedAttachments || []).find((p) => p.partId === a.part && (p.filename || undefined) === a.filename);
		return {
			index: a.index,
			filename: shortFilename(a.filename),
			content_type: a.content_type,
			size: same ? same.size : decodedSize(a),
			disposition: a.disposition,
			...(a.embedded ? { embedded: true } : {}),
			...(a.body_part ? { body_part: true } : {}),
			...(a.signature ? { signature: true } : {}),
			...(a.delivery_status ? { delivery_status: true } : {}),
		};
	});
}

/**
 * Quoted-printable bytes decoded; an escape cut off by the end of a partial fetch is dropped.
 *
 * @param buf The bytes as stored.
 * @return The decoded bytes.
 */
function decodeQuotedPrintable(buf: Buffer): Buffer {
	const s = buf
		.toString("latin1")
		.replace(/=\r?\n/g, "")
		.replace(/=(\r|[0-9A-Fa-f])?$/, "");
	return Buffer.from(
		s.replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
		"latin1",
	);
}

/**
 * Base64 decoded; a group of four cut off by the end of a partial fetch is dropped.
 *
 * @param buf The bytes as stored (characters outside the base64 alphabet are ignored).
 * @return The decoded bytes.
 */
function decodeBase64(buf: Buffer): Buffer {
	const s = buf.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, "");
	return Buffer.from(s.slice(0, s.length - (s.length % 4)), "base64");
}

/**
 * Bytes as text in the part's charset (UTF-8 when it names none, or one Node doesn't know). A character cut off by the
 * end of a partial fetch is left out (stream mode), not shown as a replacement character.
 *
 * @param bytes The decoded bytes.
 * @param charset The part's charset as the structure names it (untrusted), or nothing.
 * @return The text.
 */
function decodeCharset(bytes: Buffer, charset: string | undefined): string {
	// Node's global TextDecoder (no DOM types here), as an instance type.
	let decoder: InstanceType<typeof TextDecoder>;
	try {
		decoder = new TextDecoder(String(charset || "utf-8").trim() || "utf-8");
	} catch {
		decoder = new TextDecoder("utf-8");
	}
	return decoder.decode(bytes, { stream: true });
}

/** The named character references a preview decodes (htmlText's entityText); any other name is left as written. */
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
	["nbsp", " "],
	// Invisible: newsletters pad their first line with them, so that a mail program's preview shows nothing after it.
	["zwnj", "\u200c"],
	["zwj", "\u200d"],
	["shy", "\u00ad"],
]);

/**
 * A character reference's text; an unknown name is left as written, an invalid code point dropped.
 *
 * @param match The reference as written (`&name;`, `&#n;`, `&#xh;`).
 * @param name What is between `&` and `;`.
 * @return The character, the reference as written for an unknown name, or "" for an invalid code point.
 */
function entityText(match: string, name: string): string {
	if (name[0] !== "#") return NAMED_ENTITIES.get(name.toLowerCase()) ?? match;
	const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
	return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "";
}

/**
 * The text of (possibly cut-off) HTML, for a preview: comments, head, script and style removed with their content, every
 * tag (and a tag cut off at the end) replaced by a space, character references decoded. Never rendered or parsed further.
 * An opening tag that never ends takes the rest with it, so many of them don't each search it again.
 *
 * @param html The HTML (untrusted).
 * @return Its text.
 */
function htmlText(html: string): string {
	return html
		.replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
		.replace(/<(head|script|style|title)\b[^>]*(?:$|>[\s\S]*?(?:<\/\1\s*>|$))/gi, " ")
		.replace(/<[^>]*(?:>|$)/g, " ")
		.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, entityText);
}

/**
 * A preview from the first bytes of a body part: transfer encoding and charset decoded, HTML reduced to its text,
 * control characters and whitespace collapsed to single spaces, bidi and invisible characters dropped, then at most
 * PREVIEW_CHARS code points.
 *
 * @param buf The part's first bytes, as stored (at most PREVIEW_RETRY_BYTES when fetchPreviews fetched them). Untrusted: the
 *   text is only shown, never interpreted.
 * @param body The part: its type, transfer encoding and charset.
 * @return The preview: at most PREVIEW_CHARS code points, "" when there is no text.
 */
export function previewText(buf: Buffer, body: PreviewBody): string {
	const bytes =
		body.encoding === "base64"
			? decodeBase64(buf)
			: body.encoding === "quoted-printable"
				? decodeQuotedPrintable(buf)
				: buf;
	let text = decodeCharset(bytes, body.charset);
	text = withoutEmbeddedBytes(body.type === "text/html" ? htmlText(text) : text);
	// Bidi controls and zero-width characters, which can hide or reorder text, are dropped, and so are the soft hyphen and
	// the combining grapheme joiner, which pad newsletters. In some scripts and emoji a few of them change how the letters
	// around them are drawn: a preview does without that, get_email's text keeps them.
	text = text
		.replace(/\u034f|[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
		.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ")
		.trim();
	const end = codePointCut(text, PREVIEW_CHARS);
	return end === -1 ? text : text.slice(0, end);
}

/**
 * Previews for fetched messages (each with its bodyStructure) in the open folder: a map of UID to preview. The body
 * text (text/plain, else text/html) is fetched with BODY.PEEK, so nothing is marked read: first PREVIEW_BYTES of each, in
 * one FETCH per distinct part number, then once more, up to PREVIEW_RETRY_BYTES, the HTML bodies that filled those bytes
 * and showed no text (B99). Of a server's longer answer no more than that is read. A message without body text gets "". One
 * that the server gave no text for, or that has none, is asked for without it: it has no preview when it is gone.
 *
 * @param client The IMAP client, with the messages' folder open.
 * @param msgs The fetched messages (their uid and bodyStructure are read).
 * @return A promise of a map with a preview for every message given that is still there ("" without body text, a part number
 *   that can't be fetched, or no content from the server). It rejects with imapflow's error when a FETCH fails.
 */
export async function fetchPreviews(
	client: FetchClient,
	msgs: readonly Pick<FetchMessageObject, "uid" | "bodyStructure">[],
): Promise<Map<number, string>> {
	const previews = new Map<number, string>();
	const byPart = new Map<string, Map<number, BodyPart>>();
	const answered = new Set<number>();
	for (const m of msgs) {
		previews.set(m.uid, "");
		const parts = messageParts(m.bodyStructure);
		const body = parts.text || parts.html;
		if (!body || !PART_NUMBER.test(body.part)) continue;
		if (!byPart.has(body.part)) byPart.set(body.part, new Map());
		byPart.get(body.part)!.set(m.uid, body);
	}
	for (const [part, bodies] of byPart) {
		const { cut, given } = await readPreviews(client, part, bodies, PREVIEW_BYTES, previews);
		for (const uid of given) answered.add(uid);
		const unread = cut.filter((uid) => previews.get(uid) === "" && bodies.get(uid)?.type === "text/html");
		await readPreviews(
			client,
			part,
			new Map([...bodies].filter(([uid]) => unread.includes(uid))),
			PREVIEW_RETRY_BYTES,
			previews,
		);
	}
	const silent = [...previews.keys()].filter((uid) => !answered.has(uid));
	const there = new Set((await fetchByUid(client, silent, { flags: true })).map(({ uid }) => uid));
	for (const uid of silent) if (!there.has(uid)) previews.delete(uid);
	return previews;
}

/**
 * Fetch the start of one part of several messages, and put each one's preview in `previews`.
 *
 * @param client The IMAP client, with the messages' folder open.
 * @param part The part's number, the same in each message (validated: PART_NUMBER).
 * @param bodies The part as each message's structure gives it, by UID; none: nothing is fetched.
 * @param maxBytes The most bytes to read of each.
 * @param previews The previews by UID, to add to: a message the server gives no content of is left as it is.
 * @return A promise of `cut`, the UIDs whose part may go on: `maxBytes` came and that isn't its size, or less than its size (a
 *   server may send less than it was asked for); and `given`, those whose part the server gave. It rejects as fetchByUid
 *   rejects.
 */
async function readPreviews(
	client: FetchClient,
	part: string,
	bodies: ReadonlyMap<number, BodyPart>,
	maxBytes: number,
	previews: Map<number, string>,
): Promise<{ cut: number[]; given: number[] }> {
	const cut: number[] = [];
	const given: number[] = [];
	const rows = await fetchByUid(client, [...bodies.keys()], { bodyParts: [{ key: part, maxLength: maxBytes }] });
	for (const row of rows) {
		const body = bodies.get(row.uid);
		const buf = row.bodyParts ? [...row.bodyParts.values()][0] : undefined;
		// A row without the part is no answer: it can be another program's change of a flag.
		if (!body || !buf) continue;
		given.push(row.uid);
		// Some servers answer a partial fetch with the whole part: only what was asked for is read.
		previews.set(row.uid, previewText(buf.subarray(0, maxBytes), body));
		const size = body.size ?? 0;
		const isAll = buf.length === size && buf.length <= maxBytes;
		if (!isAll && (buf.length >= maxBytes || size > buf.length)) cut.push(row.uid);
	}
	return { cut, given };
}

/** A charset parameter as a bare token (RFC 2978 names: letters, digits and a few marks). */
export const CHARSET = /^[a-z0-9][a-z0-9!#$%&'+^_`{}~.-]{0,39}$/i;

/**
 * What a calendar file asks of its reader (RFC 6047), as its Content-Type names it.
 *
 * @param type The part's type, in lower case.
 * @param method Its `method` parameter, or undefined (untrusted).
 * @return The method, such as REQUEST; undefined for another type, and for what isn't one word of letters, digits and dashes.
 */
export const calendarMethod = (type: string, method: unknown): string | undefined =>
	type === "text/calendar" && typeof method === "string" && /^[a-z\d-]{1,40}$/i.test(method) ? method : undefined;

/** The named references an attribute value decodes (decodeEntities's pattern), in lower case. */
type AttributeEntity = "amp" | "quot" | "apos" | "lt" | "gt";

/**
 * HTML character references in an attribute value decoded: &amp; &quot; &apos; &lt; &gt; and numeric ones. A numeric
 * one that names no character (0, a surrogate, past U+10FFFF) is U+FFFD, as a browser reads it and as decodeCssEscapes
 * does.
 *
 * @param value The attribute value as written (untrusted).
 * @return The value with those references decoded; any other `&` is kept.
 */
function decodeEntities(value: string): string {
	const named: Record<AttributeEntity, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
	return value.replace(
		/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));?/gi,
		(_, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
			// The pattern matched one of the five names (in any case), so its lower case is a key of `named`.
			if (name) return named[name.toLowerCase() as AttributeEntity];
			// Without a name the pattern matched dec or hex digits, so hex is set whenever dec isn't.
			const cp = dec ? Number(dec) : parseInt(hex as string, 16);
			return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : "\ufffd";
		},
	);
}

/**
 * CSS escapes decoded: a backslash and 1-6 hex digits (and one space after them), or a backslash and any character.
 *
 * @param value The CSS text (untrusted).
 * @return The text with its escapes decoded; one that names no character (0, a surrogate, past U+10FFFF) is U+FFFD.
 */
const decodeCssEscapes = (value: string): string =>
	value.replace(
		/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|([\s\S]))/gi,
		(whole, hex: string | undefined, ch: string | undefined) => {
			if (ch !== undefined) return ch;
			// The pattern's other branch: hex is set whenever ch isn't.
			const cp = parseInt(hex as string, 16);
			return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : "\ufffd";
		},
	);

/**
 * The value of each url(...) in CSS text, escapes decoded: a quoted one to its closing quote (a backslash escapes
 * the next character); an unquoted one to the ")" that closes it, counting nested parentheses and skipping escaped
 * ones, so url(cid:paren(1)) and url(cid:paren\(1\)) both give cid:paren(1). One pass: each url( is read from where
 * the last one ended, so an unclosed one ends the scan.
 *
 * @param css The CSS text (untrusted).
 * @return The url() values in order, each with its escapes decoded (an unquoted one trimmed at its end).
 */
function cssUrls(css: string): string[] {
	const out: string[] = [];
	const start = /url\(\s*/gi;
	while (start.exec(css)) {
		let i = start.lastIndex;
		const quote = css[i] === '"' || css[i] === "'" ? css[i] : null;
		let raw = "";
		if (quote) {
			for (i++; i < css.length && css[i] !== quote; i++) {
				if (css[i] === "\\" && i + 1 < css.length) raw += css[i++];
				raw += css[i];
			}
		} else {
			for (let depth = 0; i < css.length; i++) {
				const c = css[i];
				if (c === "\\" && i + 1 < css.length) {
					raw += c + css[++i];
					continue;
				}
				if (c === "(") depth++;
				else if (c === ")" && depth-- === 0) break;
				raw += c;
			}
			raw = raw.trimEnd();
		}
		out.push(decodeCssEscapes(raw));
		start.lastIndex = i + 1;
	}
	return out;
}

/**
 * An attribute in a start tag's text: its name (after a space or a "/", as in <img/src=...>: 2.1.1, CO4), then a
 * double-quoted, single-quoted or unquoted value.
 */
const HTML_ATTRIBUTE = /(?:^|[\s/])([a-z][a-z0-9:_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

/** A closing style tag, found in the HTML itself (lower-casing the HTML can change its length: U+0130, CO3). */
const STYLE_CLOSE = /<\/style/gi;

/**
 * Every link an HTML body uses for an image or resource: each src= and href= attribute's value, and each url(...) in
 * a style= attribute or a <style> element, with character references decoded in attribute values (cid:amp&amp;2 is
 * cid:amp&2) and CSS escapes in url(). Text between tags (prose) and other attributes (title=, name=) hold no link.
 * Comments are read as the rest is, on purpose: Outlook shows what its conditional comments (<!--[if mso]>…) hold,
 * so a tag inside an HTML comment, or a url() inside a CSS comment, still counts (a part is kept, never lost).
 * One pass over the HTML: a start tag runs to the first ">" outside a quoted value, and an unclosed tag or <style>
 * ends the scan.
 *
 * @param html The HTML (untrusted: only read for its links, never rendered).
 * @return The links in the order they appear (src= and href= values trimmed), duplicates kept.
 */
export function htmlLinks(html: string): string[] {
	const links: string[] = [];
	let i = 0;
	while ((i = html.indexOf("<", i)) !== -1) {
		if (!/[a-z]/i.test(html[i + 1] ?? "")) {
			i++;
			continue;
		}
		let j = i + 1;
		let quote: string | null = null;
		let last = "";
		for (; j < html.length; j++) {
			// j < html.length, so the character is there.
			const c = html[j] as string;
			if (quote) {
				if (c === quote) quote = null;
			} else if ((c === '"' || c === "'") && last === "=") quote = c;
			else if (c === ">") break;
			if (!/\s/.test(c)) last = c;
		}
		if (j >= html.length) break;
		const tag = html.slice(i + 1, j);
		const nameEnd = tag.search(/[\s/]|$/);
		for (const m of tag.slice(nameEnd).matchAll(HTML_ATTRIBUTE)) {
			// HTML_ATTRIBUTE's first group (the name) is in every match.
			const name = (m[1] as string).toLowerCase();
			const value = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
			if (name === "src" || name === "href") links.push(value.trim());
			else if (name === "style") links.push(...cssUrls(value));
		}
		i = j + 1;
		if (tag.slice(0, nameEnd).toLowerCase() === "style") {
			STYLE_CLOSE.lastIndex = i;
			const close = STYLE_CLOSE.exec(html)?.index ?? -1;
			links.push(...cssUrls(html.slice(i, close === -1 ? html.length : close)));
			if (close === -1) break;
			i = close;
		}
	}
	return links;
}

/**
 * Whether a kept attachment is an image the HTML shows (a cid: link to its Content-ID, read by htmlLinks): when
 * update_draft's attachments replace the draft's files, these stay, so the body never points at a part that is gone.
 * A link is the whole value after cid:, so a Content-ID may hold quotes, parentheses or anything else keptAttachments
 * keeps. It matches as written or URL-decoded (RFC 2392), ignoring case, so cid:logo1 never keeps a part "logo", and
 * cid:a%40b shows both a part "a@b" and one named "a%40b" verbatim.
 *
 * @param a The kept attachment (its cid is read).
 * @param html The draft's HTML as it will be saved, or anything else (then nothing is shown).
 * @return `true` when a cid: link names its Content-ID; `false` when it has none, the HTML isn't a string, or no link
 *   names it.
 */
export function shownInHtml(a: CidAttachment, html: unknown): boolean {
	if (!a.cid || typeof html !== "string") return false;
	const want = a.cid.toLowerCase();
	for (const value of htmlLinks(html)) {
		if (!/^cid:/i.test(value)) continue;
		const link = value.slice(4).toLowerCase();
		let decoded = link;
		try {
			decoded = decodeURIComponent(link);
		} catch {
			// not valid percent-encoding: compared as written
		}
		if (link === want || decoded === want) return true;
	}
	return false;
}
