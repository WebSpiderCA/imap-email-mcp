/**
 * IMAP Email MCP Server (Enterprise Fork): the attachments a message brings and carries (D3): fetching one and saving it
 * in received/ within the limits (download_attachment), the files of outbox/ a message attaches (B10), and the ones a
 * stored draft keeps. What is done on disk is attachmentFolder.ts's.
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";
import type { ParsedMail } from "mailparser";
import { detectMimeType } from "nodemailer/lib/mime-funcs/mime-types";

import { attachmentFolders, ATTACHMENTS_DISABLED, MAX_NAME_TRIES } from "./attachmentFolder.ts";
import type {
	AttachmentFolder,
	FolderConfig,
	OutboxFile,
	OutboxFileConfig,
	ReceivedUsage,
} from "./attachmentFolder.ts";
import { MAX_SEND_BYTES, MAX_SEND_MIB } from "./constants.ts";
import { EncodingMismatch, FolderChanged, getErrorField, ImapError, InputError } from "./errors.ts";
import { shortFilename } from "./format.ts";
import { outboxNameProblem, riskyName, safeFileName, showName } from "./fileNames.ts";
import { MAX_READ_BYTES } from "./message.ts";
import { calendarMethod, CHARSET, decodedSize, messageParts, PART_NUMBER } from "./messageParts.ts";
import { optionalString } from "./validation.ts";
import type { AccountConfig, ToolArgs } from "../types/index.ts";

/** An entry of messageParts' attachments: a part of a message's structure, its values the sender's text. */
type PartAttachment = ReturnType<typeof messageParts>["attachments"][number];

/** What fetchAttachment reads of a part: its part number and its transfer encoding as the structure gives it. */
type FetchPart = Pick<PartAttachment, "part" | "encoding">;

/** What the size checks (clearlyOver, leastSize) read of a part: its transfer encoding and its size as stored. */
type SizedPart = Pick<PartAttachment, "encoding" | "size">;

/** What saveAttachment reads of a part: its index, filename and type, and what fetchAttachment and the size checks read. */
type SavePart = Pick<PartAttachment, "index" | "filename" | "content_type"> & FetchPart & SizedPart;

/** The client fetchAttachment downloads with: imapflow's, of which only download is used. */
type DownloadClient = Pick<ImapFlow, "download">;

/** What filesInText uses of the connection. */
type FilesClient = Pick<ImapFlow, "download" | "fetchOne">;

/** The transfer encoding a part's bytes need decoding from (decodingOf). */
type TransferDecoding = "base64" | "quoted-printable" | "none";

/** fetchAttachment's result: the attachment's bytes, transfer encoding decoded, in the chunks they came in, and how many. */
type FetchedAttachment = { chunks: Buffer[]; length: number };

/**
 * One download_attachment call's running totals, which saveAttachment updates: the bytes saved so far (`saved`), the
 * most one call saves (`max`), and what received/ held, at the call's first attachment, that this
 * process hadn't saved (`others`).
 */
type SaveCall = { saved: number; max: number; others?: ReceivedUsage };

/** What saveAttachment reads of an account's config: the size limits, and the settings only tests set. */
type SaveConfig = Pick<
	AccountConfig,
	"maxAttachmentBytes" | "maxReceivedFiles" | "maxReceivedBytes" | "receivedHook" | "markOptions"
>;

/** What every one of download_attachment's results starts with: the attachment's index and, when it has one, filename. */
type SaveEntry = { index: number; filename?: string };

/**
 * What became of one file for received/ (storeReceived): `failed` or `refused` with the reason, or `saved_as` ("received/<name>")
 * and `size` in bytes, with `risky` (present, and true, only for a name that runs code when opened) and `mark_failed`
 * (present only when the Mark-of-the-Web or quarantine mark could not be set).
 */
type Stored =
	{ failed: string } | { refused: string } | { saved_as: string; size: number; risky?: true; mark_failed?: string };

/** saveAttachment's result for one attachment: the attachment, and what became of it. */
type SaveResult = SaveEntry & Stored;

/** What outboxAttachments reads of an account's config: ATTACHMENT_DIR, MAX_ATTACHMENT_BYTES and readOutboxFile's. */
type OutboxConfig = FolderConfig & Pick<AccountConfig, "maxAttachmentBytes"> & OutboxFileConfig;

/** An attached file as MailComposer takes it: the bytes read (never a path), its real name, its type, base64. */
type FileAttachment = {
	filename: string;
	content: Buffer;
	contentType: string;
	contentDisposition: "attachment";
	contentTransferEncoding: "base64";
};

/** outboxAttachments' entry for one file: the name asked for, its size in bytes, and the attachment for MailComposer. */
type AttachedFile = { name: string; size: number; attachment: FileAttachment };

/** attachedList's entry: the name asked for, the real name when it differs (`attached_as`), and the size in bytes. */
type AttachedEntry = { name: string; attached_as?: string; size: number };

/**
 * A stored draft's attachment as keptAttachments gives it to MailComposer: the stored bytes, the filename (false for
 * none), the type, inline or attachment, and the Content-ID when it is kept.
 */
type KeptAttachment = {
	filename: string | false;
	content: Buffer;
	contentType: string;
	contentDisposition: "inline" | "attachment";
	cid?: string;
};

/** The most files received/ may hold; download_attachment refuses to add more (config.maxReceivedFiles lowers it in tests). */
export const MAX_RECEIVED_FILES = 10000;

/** The most bytes one download_attachment call saves (config.downloadCallBytes lowers it in tests): 256 MiB. */
export const MAX_DOWNLOAD_CALL_BYTES = 256 * 1024 * 1024;

/** The most attachments one download_attachment call tries (saved, refused or failed); the rest are saved by index. */
export const MAX_SAVES = 100;

/** Bytes per FETCH while an attachment downloads. */
const DOWNLOAD_CHUNK = 1024 * 1024;

/** The highest index download_attachment takes. */
export const MAX_PART_INDEX = 100000;

/** A Content-Type header as mailparser parses it, of which keptAttachments reads these; the values are the sender's. */
type ParsedType = { value?: unknown; params?: { charset?: unknown; method?: unknown } | null } | null | undefined;

/** `Number.isFinite` as a type guard, so a size that passes reads as a number: the same call, the same result. */
const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

/**
 * Whether the structure's size already shows an attachment is over `max` decoded bytes: base64 decodes to 3/4 of its
 * size (taken as at least 90% of that, for line breaks), quoted-printable to at least a third, anything else to its
 * size. A part that isn't clearly over is downloaded and measured.
 *
 * @param a The part: its transfer encoding and its size as stored.
 * @param max The most decoded bytes allowed.
 * @return True only when the size is a finite number (so `a.size` then reads as a number) and the least it decodes
 *   to is over `max`; false otherwise, and when the structure gave no size.
 */
export const clearlyOver = (a: SizedPart, max: number): a is SizedPart & { size: number } =>
	isFiniteNumber(a.size) &&
	(a.encoding === "base64" ? a.size * 0.75 * 0.9 : a.encoding === "quoted-printable" ? a.size / 3 : a.size) > max;

/**
 * The transfer encoding a part's bytes need decoding from: base64, quoted-printable, or none (7bit, 8bit, binary).
 *
 * @param encoding The transfer encoding as a header or the structure names it; undefined when it names none.
 * @return base64 or quoted-printable (trimmed, without case), else none.
 */
const decodingOf = (encoding: string | undefined): TransferDecoding => {
	const e = typeof encoding === "string" ? encoding.trim().toLowerCase() : "";
	return e === "base64" || e === "quoted-printable" ? e : "none";
};

/**
 * One attachment's bytes, transfer encoding decoded, text left in its own charset: { chunks, length }. At most
 * max + 1 bytes are downloaded (BODY.PEEK, so nothing is marked read), so a longer one reads as over the limit; the
 * chunks are kept as they came, so the attachment is held in memory once. imapflow decodes by the part's MIME header
 * (BODY[n.MIME]); when that header gives another encoding than the structure (a server that answers it empty would
 * otherwise get the still-encoded bytes saved), nothing is read and EncodingMismatch is thrown. Null when the server
 * returned nothing for the part.
 *
 * @param client The connection, with the message's folder open (read-only).
 * @param uid The message's UID (already a single validated UID).
 * @param a The part: its part number (PART_NUMBER, checked by the caller) and its transfer encoding.
 * @param max The most decoded bytes wanted: max + 1 are downloaded at most.
 * @return A promise of the bytes and their count, or null when the server returned no content. It rejects with
 *   EncodingMismatch (the stream destroyed, nothing read) when the header's and the structure's encodings differ, and
 *   with imapflow's error when the download fails.
 */
export async function fetchAttachment(
	client: DownloadClient,
	uid: number,
	a: FetchPart,
	max: number,
): Promise<FetchedAttachment | null> {
	const res = await client.download(String(uid), a.part, {
		uid: true,
		maxBytes: max + 1,
		chunkSize: DOWNLOAD_CHUNK,
		decodeText: false,
	});
	if (!res?.content) return null;
	if (decodingOf(res.meta?.encoding) !== decodingOf(a.encoding)) {
		res.content.destroy();
		throw new EncodingMismatch(
			`the server's header for it gives ${decodingOf(res.meta?.encoding)} as its transfer encoding but its structure ` +
				`gives ${decodingOf(a.encoding)}, so its bytes could not be decoded safely`,
		);
	}
	const chunks: Buffer[] = [];
	let length = 0;
	// Bounded: imapflow ends the stream at maxBytes.
	for await (const chunk of res.content) {
		// Readable's iterator is typed any; imapflow's content stream, with no encoding set, gives Buffers.
		const bytes: Buffer = chunk;
		chunks.push(bytes);
		length += bytes.length;
	}
	return { chunks, length };
}

/**
 * The least a part decodes to, from its structure size (clearlyOver's rule): what a quota check may count before it is fetched.
 *
 * @param a The part: its transfer encoding and its size as stored.
 * @return The least decoded bytes (rounded down); 0 when the size isn't a finite number.
 */
export const leastSize = (a: SizedPart): number =>
	isFiniteNumber(a.size)
		? Math.floor(
				a.encoding === "base64" ? a.size * 0.75 * 0.9 : a.encoding === "quoted-printable" ? a.size / 3 : a.size,
			)
		: 0;

/**
 * What received/ holds now, without listing it again.
 *
 * @param folder The account's attachment folder.
 * @param others What it held that this process hadn't saved, when it was listed.
 * @return The files and bytes, with all this process has saved.
 */
function heldNow(folder: AttachmentFolder, others: ReceivedUsage): ReceivedUsage {
	const own = folder.savedUsage();
	return { files: others.files + own.files, bytes: others.bytes + own.bytes };
}

/**
 * Why a file has no room: in received/ (files, then bytes), or in what one call may save. received/ is listed once, at the call's
 * first file (call.others: what this process didn't save itself), and every save of this process, other calls' at the same time too, is
 * added to that. Refused is a file that would take received/ past MAX_RECEIVED_BYTES or MAX_RECEIVED_FILES (2.1.1, FS2), or this call past its byte cap.
 *
 * @param config The account's config: MAX_RECEIVED_BYTES, and maxReceivedFiles (tests only).
 * @param folder The account's attachment folder.
 * @param bytes The file's size: the least it can be before it is fetched, its real one after.
 * @param call This call's running totals.
 * @return `refused` with the reason, `failed` when received/ can't be read, or null when there is room. Throws FolderChanged when
 *   ATTACHMENT_DIR or received/ changed.
 */
export function roomProblem(
	config: SaveConfig,
	folder: AttachmentFolder,
	bytes: number,
	call: SaveCall,
): { refused: string } | { failed: string } | null {
	let usage: ReceivedUsage;
	try {
		if (!call.others) {
			const [held, own] = [folder.receivedUsage(), folder.savedUsage()];
			call.others = { files: held.files - own.files, bytes: held.bytes - own.bytes };
		}
		usage = heldNow(folder, call.others);
	} catch (err) {
		if (err instanceof FolderChanged) throw err;
		return { failed: String(getErrorField(err, "message")) };
	}
	const maxFiles = config.maxReceivedFiles ?? MAX_RECEIVED_FILES;
	if (usage.files >= maxFiles)
		return { refused: `received/ holds ${usage.files} files; the most is ${maxFiles}: remove some first` };
	if (usage.bytes + bytes > config.maxReceivedBytes) {
		return {
			refused: `received/ holds ${usage.bytes} bytes and this is ${bytes > 0 ? `${bytes}` : "more"}; the most it holds is ${config.maxReceivedBytes} bytes (MAX_RECEIVED_BYTES): remove files from received/ first`,
		};
	}
	if (call.saved + bytes > call.max) {
		return {
			refused: `this call saved ${call.saved} bytes already; one call saves at most ${call.max} bytes: save it in another call (with index)`,
		};
	}
	return null;
}

/**
 * Write one file into received/, when there is room for it, and mark it as from the internet (markFromInternet).
 *
 * @param config The account's config: as roomProblem's, and the settings only tests set.
 * @param folder The account's attachment folder.
 * @param name Its safe name (safeFileName's); a number is added when it is taken.
 * @param data What to write.
 * @param call This call's running totals, updated with the file saved.
 * @return A promise of what became of it. `mark_failed` gives the reason when the mark failed, and a name that runs code has `risky: true`
 *   (FS1). It rejects with FolderChanged when ATTACHMENT_DIR or received/ changed.
 */
export async function storeReceived(
	config: SaveConfig,
	folder: AttachmentFolder,
	name: string,
	data: FetchedAttachment,
	call: SaveCall,
): Promise<Stored> {
	// Checked with the real size, just before the write: nothing else runs between the two.
	const noRoom = roomProblem(config, folder, data.length, call);
	if (noRoom) return noRoom;
	let saved: string | null;
	try {
		saved = folder.writeReceived(name, data.chunks, config.receivedHook);
	} catch (err) {
		if (err instanceof FolderChanged) throw err;
		return { failed: String(getErrorField(err, "message")) };
	}
	if (!saved) return { failed: `${MAX_NAME_TRIES} files with this name already exist in received/` };
	call.saved += data.length;
	const mark = await folder.markReceived(saved, config.markOptions);
	return {
		saved_as: `received/${saved}`,
		size: data.length,
		...(riskyName(saved) ? { risky: true } : {}),
		...(typeof mark === "string" ? { mark_failed: mark } : {}),
	};
}

/**
 * download_attachment's result for one attachment: saved_as and size, or refused / failed with the reason (roomProblem,
 * storeReceived). `call` counts the bytes this call saved (call.saved, against call.max) and what received/ holds.
 *
 * @param client The connection, with the message's folder open read-only (BODY.PEEK: nothing is marked read).
 * @param config The account's config: MAX_ATTACHMENT_BYTES, MAX_RECEIVED_BYTES, and the test-only settings.
 * @param folder The account's attachment folder.
 * @param uid The message's UID (already a single validated UID).
 * @param a The attachment (messageParts'); its filename and type are the sender's text, used only for the safe name.
 * @param call This call's running totals, updated with the file saved.
 * @return A promise of the result: `saved_as` and `size` (with `risky` and `mark_failed` when they apply), or
 *   `refused` (a limit) or `failed` with the reason. It rejects with FolderChanged when ATTACHMENT_DIR or received/
 *   changed, so the caller stops the rest.
 */
export async function saveAttachment(
	client: DownloadClient,
	config: SaveConfig,
	folder: AttachmentFolder,
	uid: number,
	a: SavePart,
	call: SaveCall,
): Promise<SaveResult> {
	const max = config.maxAttachmentBytes;
	const filename = shortFilename(a.filename);
	const entry: SaveEntry = { index: a.index, ...(filename !== undefined ? { filename } : {}) };
	const limit = `the most is ${max} bytes (MAX_ATTACHMENT_BYTES)`;
	const noRoom = roomProblem(config, folder, leastSize(a), call);
	if (noRoom) return { ...entry, ...noRoom };
	if (clearlyOver(a, max)) {
		const size = a.encoding === "quoted-printable" ? `at least ${Math.ceil(a.size / 3)}` : `about ${decodedSize(a)}`;
		return { ...entry, refused: `it is ${size} bytes; ${limit}` };
	}
	if (!PART_NUMBER.test(a.part)) return { ...entry, failed: `its part number (${a.part}) can't be fetched` };
	let data: FetchedAttachment | null;
	try {
		data = await fetchAttachment(client, uid, a, max);
	} catch (err) {
		if (err instanceof EncodingMismatch) {
			// Its bytes can't be decoded here, but a base64 part's structure size measures it: over the limit is a refusal.
			// decodedSize is undefined when the structure gave no size: then nothing measures it, so it is not refused.
			const decoded = decodingOf(a.encoding) === "base64" ? decodedSize(a) : undefined;
			if (decoded !== undefined && decoded > max)
				return { ...entry, refused: `it is about ${decoded} bytes; ${limit}` };
			return { ...entry, failed: `not saved: ${err.message}` };
		}
		return { ...entry, failed: `could not be downloaded (${getErrorField(err, "message")})` };
	}
	if (!data) return { ...entry, failed: "the server returned no content for it" };
	if (data.length > max) return { ...entry, refused: `it is over ${max} bytes; ${limit}` };
	const name = safeFileName(a.filename, a.index, a.content_type);
	return { ...entry, ...(await storeReceived(config, folder, name, data, call)) };
}

// create_draft, update_draft and send_email take `attachments`: bare names of files in outbox/, the files the owner
// put there (list_attachments shows them). A name is never a path. Each file is checked by name (lstat), opened,
// checked again on the handle (fstat: the same regular file, no other hard link) and by its real path, then read from
// that handle, so a file swapped in after the checks is never what gets attached. Every file is read before the
// message is built; nothing is read again later (update_draft keeps a draft's attachments from the stored message,
// send_draft sends the draft as saved).

/** The most files one message attaches from outbox/. */
export const MAX_ATTACHMENTS = 10;

/** A MIME type as a bare type/subtype token (RFC 2045), nothing after it. */
export const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** The top-level types an attached file is labelled with: a message/ or multipart/ part can't be base64-encoded. */
const ATTACHABLE_TYPE = /^(application|audio|font|image|model|text|video)\//;

/**
 * The attachments argument: undefined when not given (absent or null); otherwise a list of 0 to 10 distinct names,
 * each a plain file name (outboxNameProblem). An error without ATTACHMENT_DIR, so no file is ever looked for.
 *
 * @param config The account's config: its ATTACHMENT_DIR.
 * @param args The call's arguments (untrusted).
 * @return The names, in the order given; undefined when `attachments` is absent or null. Throws InputError, before
 *   any file is looked for, without ATTACHMENT_DIR, for a value that isn't a list, more than MAX_ATTACHMENTS names,
 *   a name that isn't a plain file name (naming its index and the problem) or a name given twice.
 */
function parseAttachments(config: FolderConfig, args: ToolArgs): string[] | undefined {
	const value = optionalString(args, "attachments");
	if (value === undefined) return undefined;
	if (!config.attachmentDir) throw new InputError(ATTACHMENTS_DISABLED);
	if (!Array.isArray(value))
		throw new InputError("attachments must be a list of file names in outbox/ (from list_attachments)");
	// Array.isArray types the list any[]: each entry is read as unknown until outboxNameProblem has passed it.
	const list: unknown[] = value;
	if (list.length > MAX_ATTACHMENTS) {
		throw new InputError(
			`attachments takes at most ${MAX_ATTACHMENTS} files (got ${list.length}); nothing was saved or sent`,
		);
	}
	const seen = new Set<string>();
	for (const [i, name] of list.entries()) {
		const problem = outboxNameProblem(name);
		// Defensive: outboxNameProblem gives a problem for anything but a string, so the typeof adds no case; it types name.
		if (problem !== null || typeof name !== "string") {
			const shown =
				typeof name === "string"
					? showName(name)
					: `a ${name === null ? "null" : Array.isArray(name) ? "list" : typeof name}`;
			throw new InputError(
				`attachments[${i}] (${shown}) is not a file name in outbox/: ${problem}. Nothing was saved or sent.`,
			);
		}
		if (seen.has(name)) throw new InputError(`attachments names ${showName(name)} twice; nothing was saved or sent`);
		seen.add(name);
	}
	// Every name, in the order given: a Set keeps the order names were added, and a name given twice was refused.
	return [...seen];
}

/**
 * An attached file's type, from its name's extension; one a file part can't carry is application/octet-stream.
 *
 * @param name The file's real name.
 * @return The type (lower case) when it is a bare type/subtype of an attachable top-level type; else
 *   application/octet-stream.
 */
function attachmentType(name: string): string {
	const type = String(detectMimeType(name) || "").toLowerCase();
	return MIME_TYPE.test(type) && ATTACHABLE_TYPE.test(type) ? type : "application/octet-stream";
}

/**
 * The files named in `names`, read from outbox/ in order (readOutboxFile): [{ name, size, attachment }], where
 * attachment is for MailComposer: content is the bytes read (never a path), the filename is the file's real name
 * (its own case, never a short 8.3 name; MailComposer encodes it, RFC 2231), the type comes from its extension, base64.
 * Each file is at most MAX_ATTACHMENT_BYTES and all of them together at most MAX_SEND_BYTES, so no more than that is
 * ever held. Two names for one file (say, differing only in case) are an error before the second is read.
 *
 * @param config The account's config: ATTACHMENT_DIR, MAX_ATTACHMENT_BYTES and readOutboxFile's settings.
 * @param names The names (parseAttachments'). Bounded: at most MAX_ATTACHMENTS.
 * @return One entry per name, in order. Throws as attachmentFolders and readOutboxFile do.
 */
function readAttachments(config: OutboxConfig, names: readonly string[]): AttachedFile[] {
	const folder = attachmentFolders(config);
	const files: OutboxFile[] = [];
	const ids = new Map<string, string>();
	let total = 0;
	for (const name of names) {
		const left = MAX_SEND_BYTES - total;
		const perFile = config.maxAttachmentBytes <= left;
		const max = perFile ? config.maxAttachmentBytes : left;
		const why = perFile
			? `the most is ${config.maxAttachmentBytes} bytes (MAX_ATTACHMENT_BYTES)`
			: total
				? `with the files before it the attachments come to over ${MAX_SEND_BYTES} bytes (${MAX_SEND_MIB}), the most one message carries`
				: `the most one message carries is ${MAX_SEND_BYTES} bytes (${MAX_SEND_MIB})`;
		const file = folder.readOutboxFile(config, name, max, why, ids);
		total += file.size;
		files.push(file);
	}
	return files.map((f) => ({
		name: f.name,
		size: f.size,
		attachment: {
			filename: f.filename,
			content: f.content,
			contentType: attachmentType(f.filename),
			contentDisposition: "attachment",
			contentTransferEncoding: "base64",
		},
	}));
}

/**
 * The attachments argument checked and its files read, before anything is saved or sent; undefined when not given.
 *
 * @param config The account's config: ATTACHMENT_DIR, MAX_ATTACHMENT_BYTES and the outbox settings.
 * @param args The call's arguments (untrusted): `attachments` is read.
 * @return The files read (readAttachments), or undefined when `attachments` is absent or null. Throws InputError or
 *   FolderChanged as parseAttachments and readAttachments do, before anything is saved or sent.
 */
export function outboxAttachments(config: OutboxConfig, args: ToolArgs): AttachedFile[] | undefined {
	const names = parseAttachments(config, args);
	return names === undefined ? undefined : readAttachments(config, names);
}

/**
 * A result's list of the files attached: the name asked for and size in bytes, plus attached_as, the file's real name
 * the message carries, when that differs (a case variant or a short 8.3 name).
 *
 * @param files outboxAttachments' files.
 * @return One entry per file, in order.
 */
export const attachedList = (files: readonly AttachedFile[]): AttachedEntry[] =>
	files.map((f) => ({
		name: f.name,
		...(f.attachment.filename !== f.name ? { attached_as: f.attachment.filename } : {}),
		size: f.size,
	}));

/**
 * A stored draft's attachments (mailparser's), for update_draft to keep: the stored bytes, never a file. The filename
 * loses any control character; the type is the one the part declares (mailparser guesses one from the filename for
 * application/octet-stream), with its charset and a calendar file's method, and one that isn't a bare type/subtype becomes application/octet-stream;
 * a Content-ID is kept only as printable characters without <>, so an embedded image stays embedded; one that says no
 * disposition, as Outlook writes it, is inline as messageParts reads it (mailparser calls it an attachment). MailComposer
 * encodes them.
 *
 * @param parsed The stored draft as mailparser parsed it (email content: its names and types are data).
 * @return One entry per attachment, in order (none when it has none).
 */
export function keptAttachments(parsed: Pick<ParsedMail, "attachments">): KeptAttachment[] {
	return (parsed.attachments || []).map((a) => {
		const declared = a.headers?.get?.("content-type") as ParsedType;
		const type = String(declared?.value || a.contentType || "").toLowerCase();
		const charset = declared?.params?.charset;
		const method = calendarMethod(type, declared?.params?.method);
		const filename = typeof a.filename === "string" ? a.filename.replace(/[\p{Cc}]/gu, "") : "";
		const cid = typeof a.cid === "string" && /^[\x21-\x3b\x3d\x3f-\x7e]+$/.test(a.cid) ? a.cid : undefined;
		const isEmbedded =
			a.related && cid !== undefined && type.startsWith("image/") && !a.headers?.has?.("content-disposition");
		return {
			...(filename ? { filename } : { filename: false }),
			content: a.content,
			contentType: !MIME_TYPE.test(type)
				? "application/octet-stream"
				: type +
					(typeof charset === "string" && CHARSET.test(charset) ? `; charset=${charset}` : "") +
					(method ? `; method=${method}` : ""),
			contentDisposition: a.contentDisposition === "inline" || isEmbedded ? "inline" : "attachment",
			...(cid ? { cid } : {}),
		};
	});
}

/**
 * The text files of a stored draft that mailparser reads as part of its text, so that keptAttachments lacks them: a
 * text/plain or text/html part with a filename that isn't marked attachment. A new text would lose them. In a draft
 * whose only text is such a part, that part is the text.
 *
 * @param client The connection, with the draft's folder open.
 * @param uid The draft's UID (already a single validated UID).
 * @return A promise of the files, as attachments for update_draft to keep. It rejects with ImapError when the server
 *   doesn't give one, as fetchAttachment does, and with imapflow's error when a FETCH fails.
 */
export async function filesInText(client: FilesClient, uid: number): Promise<KeptAttachment[]> {
	const msg = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
	const { text, html, attachments } = messageParts((msg && msg.bodyStructure) || undefined);
	if (!text && !html) return [];
	const files: KeptAttachment[] = [];
	for (const a of attachments) {
		if (!a.filename || !/^text\/(?:plain|html)$/.test(a.content_type)) continue;
		if (a.disposition !== undefined && a.disposition !== "inline") continue;
		const data = PART_NUMBER.test(a.part) ? await fetchAttachment(client, uid, a, MAX_READ_BYTES) : null;
		if (!data) throw new ImapError(`The server didn't give attachment ${a.index} of the draft; the draft is unchanged`);
		files.push({
			filename: a.filename.replace(/[\p{Cc}]/gu, "") || false,
			content: Buffer.concat(data.chunks, data.length),
			contentType: a.charset ? `${a.content_type}; charset=${a.charset}` : a.content_type,
			contentDisposition: "attachment",
		});
	}
	return files;
}
