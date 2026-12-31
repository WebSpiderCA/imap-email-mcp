/**
 * IMAP Email MCP Server (Enterprise Fork): an attachment's content in a result, without a file: images (B82).
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";

import { clearlyOver, fetchAttachment } from "./attachments.ts";
import { EncodingMismatch, getErrorMessage, ImapError, InputError } from "./errors.ts";
import { shortFilename } from "./format.ts";
import { ImageResult } from "./imageResult.ts";
import { decodedSize, type messageParts, PART_NUMBER } from "./messageParts.ts";

/** An attachment of a message's structure (messageParts'). Its name and type are the sender's text. */
type PartAttachment = ReturnType<typeof messageParts>["attachments"][number];

/** What of imapflow is used: one part's download. */
type DownloadClient = Pick<ImapFlow, "download">;

/** The most bytes of an image given in a result: 5 MiB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * The images given, by how their bytes start: a WebP is in a RIFF file, whose size stands between the two words. An SVG is
 * text that can have scripts and links in it, so it is none.
 */
const IMAGE_STARTS: readonly (readonly [type: string, start: string, then?: string])[] = [
	["image/png", "\x89PNG\r\n\x1a\n"],
	["image/jpeg", "\xff\xd8\xff"],
	["image/gif", "GIF87a"],
	["image/gif", "GIF89a"],
	["image/webp", "RIFF", "WEBP"],
];

/** Where the word WEBP stands in a RIFF file. */
const RIFF_TYPE_AT = 8;

/** As many of a file's first bytes as the longest of IMAGE_STARTS needs. */
const SIGNATURE_BYTES = 12;

/** The declared types that can be one of these images: many mail programs send any file as application/octet-stream. */
const MAYBE_IMAGE = /^(?:image\/(?!svg)|application\/octet-stream$)/;

/**
 * One attachment's bytes, for a result: at most `max`, fetched with BODY.PEEK, so nothing is marked read.
 *
 * @param client The connection, with the message's folder open read-only.
 * @param uid The message's UID: one validated UID.
 * @param a The attachment.
 * @param max The most bytes.
 * @param limit What the refusal of a larger one says the most is.
 * @return A promise of the bytes. Rejects with InputError for one over `max` (nothing is fetched when its stored size shows
 *   it), with ImapError when the server doesn't give it or its bytes can't be decoded, and with imapflow's error when the
 *   download fails.
 */
async function readBytes(
	client: DownloadClient,
	uid: number,
	a: PartAttachment,
	max: number,
	limit: string,
): Promise<Buffer> {
	const which = `Attachment ${a.index} of UID ${uid}`;
	if (clearlyOver(a, max)) throw new InputError(`${which} is about ${decodedSize(a)} bytes; ${limit}`);
	if (!PART_NUMBER.test(a.part)) throw new ImapError(`${which} can't be fetched: its part number is ${a.part}`);
	let found: Awaited<ReturnType<typeof fetchAttachment>>;
	try {
		found = await fetchAttachment(client, uid, a, max);
	} catch (err) {
		if (err instanceof EncodingMismatch) throw new ImapError(`${which} can't be read: ${getErrorMessage(err)}`);
		throw err;
	}
	if (!found) throw new ImapError(`The server returned no content for attachment ${a.index} of UID ${uid}`);
	if (found.length > max) throw new InputError(`${which} is over ${max} bytes; ${limit}`);
	return Buffer.concat(found.chunks, found.length);
}

/**
 * An attached image, for the assistant to look at (B82). What it is, is told by its bytes: the declared type only rules out
 * what can't be one. The bytes are passed on as they are, never decoded or changed here.
 *
 * @param client The connection, with the message's folder open read-only.
 * @param uid The message's UID: one validated UID.
 * @param a The attachment.
 * @return A promise of the image, with its index, filename, type and size. Rejects with InputError for an attachment that
 *   isn't one of these images or is over MAX_IMAGE_BYTES, and as readBytes rejects.
 */
export async function readImage(client: DownloadClient, uid: number, a: PartAttachment): Promise<ImageResult> {
	const filename = shortFilename(a.filename);
	/** Why an attachment isn't given. */
	const notImage = (why: string): InputError =>
		new InputError(
			`Attachment ${a.index} of UID ${uid} ${why}: inline: true gives only PNG, JPEG, GIF and WebP images`,
		);
	if (!MAYBE_IMAGE.test(a.content_type)) throw notImage(`is ${a.content_type}`);
	const limit = `the most that inline: true gives is ${MAX_IMAGE_BYTES} bytes`;
	const bytes = await readBytes(client, uid, a, MAX_IMAGE_BYTES, limit);
	const start = bytes.toString("latin1", 0, SIGNATURE_BYTES);
	const mimeType = IMAGE_STARTS.find(
		([, first, then = ""]) => start.startsWith(first) && start.startsWith(then, then ? RIFF_TYPE_AT : 0),
	)?.[0];
	if (!mimeType) throw notImage(`says it is ${a.content_type}, but its bytes are no such image`);
	const data = {
		index: a.index,
		...(filename !== undefined ? { filename } : {}),
		content_type: mimeType,
		size: bytes.length,
		inline: true,
	};
	return new ImageResult(data, { data: bytes.toString("base64"), mimeType });
}
