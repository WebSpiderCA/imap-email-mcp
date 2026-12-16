/**
 * IMAP Email MCP Server: message IDs in header text: the IDs a header lists, and the ones a reply can name; a fetched
 * message's Message-ID, and what two copies of one are compared on.
 *
 * @license MIT
 */

import { formatAddresses, isoDate } from "./format.js";

export function extractMessageIds(value) {
	if (!value) return [];
	const s = Array.isArray(value) ? value.join(" ") : String(value);
	return s.match(/<[^<>\s]+>/g) || [];
}

/**
 * Whether a message ID (one extractMessageIds found) can be named in a reply's In-Reply-To or References, or reported as
 * get_thread's message_id and in_reply_to: at most 900 bytes, so no header line passes RFC 5322's 998 (R2.2, SE4, SE7),
 * and no control or format character (\p{Cf}: a bidi override or a zero-width character would show an ID other than
 * the one it is, as the forwarded block's header lines already drop them; 2.2's R2.2 fix check). Non-ASCII IDs (RFC
 * 6532), quotes and backslashes are kept, as replies kept them before (D33's check); only a forward's
 * X-Forwarded-Message-Id is printable ASCII (FORWARDED_ID).
 */
const MAX_REPLY_ID_BYTES = 900;

export const replyableId = (id) => Buffer.byteLength(id) <= MAX_REPLY_ID_BYTES && !/[\p{Cc}\p{Cf}]/u.test(id);

/** The first message ID in a header's text that a reply can name (replyableId: at most 900 bytes), or undefined. */
export const firstId = (value) => extractMessageIds(value).find(replyableId);

/** A fetched message's Message-ID, trimmed, or '' without one. */
export const messageIdOf = (msg) => (msg.envelope?.messageId ? String(msg.envelope.messageId).trim() : "");

/**
 * What copies of one Message-ID are compared on: From, Subject and Date as listed. get_thread and an all_folders search
 * (R2.2, SE1; B20) treat copies with the same shape as one message (Gmail's labels) and flag the others
 * duplicate_message_id.
 */
export const copyShape = (msg) =>
	JSON.stringify([
		formatAddresses(msg.envelope?.from) ?? "",
		msg.envelope?.subject ?? "",
		isoDate(msg.envelope?.date) ?? "",
	]);
