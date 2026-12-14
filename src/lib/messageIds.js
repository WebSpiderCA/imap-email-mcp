/**
 * IMAP Email MCP Server: message IDs in header text: the IDs a header lists, and the ones a reply can name.
 *
 * @license MIT
 */

export function extractMessageIds(value) {
  if (!value) return [];
  const s = Array.isArray(value) ? value.join(' ') : String(value);
  return s.match(/<[^<>\s]+>/g) || [];
}

/**
 * Whether a message ID (one extractMessageIds found) can be named in a reply's In-Reply-To or References, or reported as
 * get_thread's message_id and in_reply_to: at most 900 bytes, so no header line passes RFC 5322's 998 (R2.2, SE4, SE7),
 * and no control character. Non-ASCII IDs (RFC 6532), quotes and backslashes are kept, as replies kept them before
 * (D33's check); only a forward's X-Forwarded-Message-Id is printable ASCII (FORWARDED_ID).
 */
const MAX_REPLY_ID_BYTES = 900;

export const replyableId = (id) => Buffer.byteLength(id) <= MAX_REPLY_ID_BYTES && !/\p{Cc}/u.test(id);

/** The first message ID in a header's text that a reply can name (replyableId: at most 900 bytes), or undefined. */
export const firstId = (value) => extractMessageIds(value).find(replyableId);
