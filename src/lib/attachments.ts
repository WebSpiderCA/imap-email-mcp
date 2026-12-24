/**
 * IMAP Email MCP Server (Enterprise Fork): the attachment folder (ATTACHMENT_DIR, D3): received/ (download_attachment's
 * saves, safe names, Mark-of-the-Web) and outbox/ (the files a message attaches, B10).
 *
 * @license MIT
 */

import type { ImapFlow } from "imapflow";
import type { ParsedMail } from "mailparser";
import { detectExtension, detectMimeType } from "nodemailer/lib/mime-funcs/mime-types";

import type { BigIntStats, Stats } from "node:fs";
import {
	closeSync,
	constants as fsConstants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readSync,
	realpathSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { execFile as nodeExecFile } from "node:child_process";

import { MAX_SEND_BYTES, MAX_SEND_MIB } from "./constants.ts";
import { ConfigError, EmailMcpError, EncodingMismatch, FolderChanged, getErrorField, InputError } from "./errors.ts";
import { CHARSET, decodedSize, PART_NUMBER } from "./messageParts.ts";
import type { messageParts } from "./messageParts.ts";
import { optionalString } from "./validation.ts";
import type { AccountConfig, FileId, ToolArgs } from "../types/index.ts";

/** One of ATTACHMENT_DIR's two folders, from ATTACHMENT_SUBFOLDERS: `outbox` or `received`. */
type AttachmentSubfolder = (typeof ATTACHMENT_SUBFOLDERS)[number];

/**
 * ATTACHMENT_DIR's folders as prepareAttachmentDir found them (at startup): `rootPath`, `outboxPath` and
 * `receivedPath` as configured (ATTACHMENT_DIR, and it joined with each subfolder's name), and `root`, `outbox` and
 * `received` their real paths, which checkFolder compares against before every use.
 */
type AttachmentFolders = { rootPath: string; root: string } & Record<
	AttachmentSubfolder | `${AttachmentSubfolder}Path`,
	string
>;

/** What attachmentFolders reads of an account's config: ATTACHMENT_DIR. Its folders are kept per config object. */
type FolderConfig = Pick<AccountConfig, "attachmentDir">;

/** checkAttachmentDir's options: `subfolders` (default false) checks an outbox/ or received/ already there too. */
type CheckAttachmentDirOptions = { subfolders?: boolean };

/** folderChanged's options: `root` (default false) when the reason is ATTACHMENT_DIR itself, not the subfolder. */
type FolderChangedOptions = { root?: boolean };

/** markFromInternet's options (AccountConfig's `markOptions`, set only by tests): the platform and the execFile. */
type MarkOptions = NonNullable<AccountConfig["markOptions"]>;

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

/** The transfer encoding a part's bytes need decoding from (decodingOf). */
type TransferDecoding = "base64" | "quoted-printable" | "none";

/** fetchAttachment's result: the attachment's bytes, transfer encoding decoded, in the chunks they came in, and how many. */
type FetchedAttachment = { chunks: Buffer[]; length: number };

/** One file as list_attachments lists it: its name, its size in bytes and when it was modified (ISO 8601). */
type ListedFile = { name: string; size: number; modified: string };

/** listFolderFiles' result: how many files there are, how many outbox/ names were left out, and the files listed. */
type FolderListing = { total: number; skipped: number; files: ListedFile[] };

/** What received/ holds: its regular files' count and bytes. */
type ReceivedUsage = { files: number; bytes: number };

/**
 * One download_attachment call's running totals, which saveAttachment updates: the bytes saved so far (`saved`), the
 * most one call saves (`max`), and what received/ holds (`usage`: listed at the call's first attachment, then counted
 * forward).
 */
type SaveCall = { saved: number; max: number; usage?: ReceivedUsage };

/** What saveAttachment reads of an account's config: the size limits, and the settings only tests set. */
type SaveConfig = Pick<
	AccountConfig,
	"maxAttachmentBytes" | "maxReceivedFiles" | "maxReceivedBytes" | "receivedHook" | "markOptions"
>;

/** What every one of download_attachment's results starts with: the attachment's index and, when it has one, filename. */
type SaveEntry = { index: number; filename?: string };

/**
 * saveAttachment's result for one attachment: `failed` or `refused` with the reason, or `saved_as` ("received/<name>")
 * and `size` in bytes, with `risky` (present, and true, only for a name that runs code when opened) and `mark_failed`
 * (present only when the Mark-of-the-Web or quarantine mark could not be set).
 */
type SaveResult = SaveEntry &
	({ failed: string } | { refused: string } | { saved_as: string; size: number; risky?: true; mark_failed?: string });

/** What readOutboxFile reads of an account's config: the outbox test hook and the accounts file's path and id. */
type OutboxFileConfig = Pick<AccountConfig, "outboxHook" | "accountsFile" | "accountsFileId">;

/** What outboxAttachments reads of an account's config: ATTACHMENT_DIR, MAX_ATTACHMENT_BYTES and readOutboxFile's. */
type OutboxConfig = FolderConfig & Pick<AccountConfig, "maxAttachmentBytes"> & OutboxFileConfig;

/** One file read from outbox/: the name asked for, the file's real name, its bytes and their count. */
type OutboxFile = { name: string; filename: string; content: Buffer; size: number };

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

// Attachments go through one folder the operator chose: outbox/ (files the owner put there, which B10 may attach)
// and received/ (where download_attachment saves). No tool takes a path or a file name: a saved file's name is
// made from the attachment's filename, which is the sender's text, by safeFileName.

/** ATTACHMENT_DIR's two folders, made at startup when missing: outbox/ (files to attach) and received/ (saves). */
export const ATTACHMENT_SUBFOLDERS = ["outbox", "received"] as const;

/** The most files list_attachments lists per folder. */
export const MAX_LISTED_FILES = 500;

/** A saved file's name: at most 150 characters (code points), and 200 bytes as UTF-8 so ext4's 255 always fit it. */
export const MAX_NAME_CHARS = 150;

/** A saved file's name: at most 200 bytes as UTF-8 (with MAX_NAME_CHARS), so ext4's 255-byte limit always fits it. */
const MAX_NAME_BYTES = 200;

/** The most names download_attachment tries for one file: the name, then " (2)" to " (1000)". */
const MAX_NAME_TRIES = 1000;

/** The most attachments one download_attachment call tries (saved, refused or failed); the rest are saved by index. */
export const MAX_SAVES = 100;

/** Bytes per FETCH while an attachment downloads. */
const DOWNLOAD_CHUNK = 1024 * 1024;

/** The highest index download_attachment takes. */
export const MAX_PART_INDEX = 100000;

/** Create only: fail if the name exists (a file, folder or link), never follow a link at the name. */
const CREATE_NEW = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW || 0);

/** The error every attachment tool and argument gives when the account has no ATTACHMENT_DIR. */
export const ATTACHMENTS_DISABLED =
	"Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).";

/** The folders each config resolved, so the real paths are found once (at startup, by prepareAttachments). */
const preparedFolders = new WeakMap<FolderConfig, AttachmentFolders>();

/** A Content-Type header as mailparser parses it, of which keptAttachments reads these; the values are the sender's. */
type ParsedType = { value?: unknown; params?: { charset?: unknown } | null } | null | undefined;

/** `Number.isFinite` as a type guard, so a size that passes reads as a number: the same call, the same result. */
const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

/**
 * `path` is a real folder: not a link or junction (lstat), not a file.
 *
 * @param path The folder's path.
 * @param label How an error names it ("ATTACHMENT_DIR", `ATTACHMENT_DIR "<dir>": outbox`, "received", ...).
 * Throws ConfigError starting with `label` when nothing is there ("does not exist"), it can't be read (the system
 * error's code, else its message, in brackets), it is a symbolic link or junction, or it is not a folder.
 */
function requireRealFolder(path: string, label: string): void {
	let st: Stats;
	try {
		st = lstatSync(path);
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") throw new ConfigError(`${label} does not exist`, { cause: err });
		throw new ConfigError(`${label} can't be read (${getErrorField(err, "code") || getErrorField(err, "message")})`, {
			cause: err,
		});
	}
	if (st.isSymbolicLink()) throw new ConfigError(`${label} is a symbolic link or junction; it must be a real folder`);
	if (!st.isDirectory()) throw new ConfigError(`${label} is not a folder`);
}

/**
 * ATTACHMENT_DIR is an absolute path to a real folder (nothing is created); returns its label for messages. With
 * `subfolders`, an outbox/ or received/ already there is checked as prepareAttachmentDir checks it (B12, CO12), so
 * startup reports it before the passwords are read.
 *
 * @param dir ATTACHMENT_DIR as configured (config.ts: validateConfig, at startup).
 * @param options `subfolders`: also check an outbox/ or received/ already there; false by default.
 * @return Its label for messages: `ATTACHMENT_DIR "<dir>"`. Throws ConfigError starting with that label when the path
 *   isn't absolute or isn't a real folder (requireRealFolder), and, with `subfolders`, when a subfolder there isn't a
 *   real folder whose real path is directly inside ATTACHMENT_DIR's (checkSubfolder); a file system error from finding
 *   a real path is thrown as it is. Throws TypeError when `options` is null.
 */
export function checkAttachmentDir(dir: string, { subfolders = false }: CheckAttachmentDirOptions = {}): string {
	const label = `ATTACHMENT_DIR "${dir}"`;
	if (!isAbsolute(dir)) throw new ConfigError(`${label} must be an absolute path`);
	requireRealFolder(dir, label);
	if (subfolders) {
		const root = realpathSync.native(dir);
		for (const sub of ATTACHMENT_SUBFOLDERS) if (!missing(join(dir, sub))) checkSubfolder(dir, root, sub, label);
	}
	return label;
}

/**
 * Nothing is at `path`, not even a dangling link (any other lstat failure is left to requireRealFolder to report).
 *
 * @param path The path to look at.
 * @return True only when lstat fails with ENOENT; false when anything is there or lstat fails otherwise.
 */
function missing(path: string): boolean {
	try {
		lstatSync(path);
		return false;
	} catch (err) {
		return getErrorField(err, "code") === "ENOENT";
	}
}

/**
 * `sub` of `dir` is a real folder whose real path is directly inside `root` (ATTACHMENT_DIR's); returns that path.
 *
 * @param dir ATTACHMENT_DIR as configured.
 * @param root ATTACHMENT_DIR's real path.
 * @param sub The subfolder: outbox or received.
 * @param label ATTACHMENT_DIR's label for messages (checkAttachmentDir's).
 * @return The subfolder's real path. Throws ConfigError starting with `<label>: <sub>` when it isn't a real folder
 *   (requireRealFolder) or doesn't resolve to a folder directly inside ATTACHMENT_DIR; a file system error from
 *   finding its real path is thrown as it is.
 */
function checkSubfolder(dir: string, root: string, sub: AttachmentSubfolder, label: string): string {
	const path = join(dir, sub);
	const subLabel = `${label}: ${sub}`;
	requireRealFolder(path, subLabel);
	const real = realpathSync.native(path);
	if (dirname(real) !== root) throw new ConfigError(`${subLabel} does not resolve to a folder inside ATTACHMENT_DIR`);
	return real;
}

/**
 * ATTACHMENT_DIR checked and its outbox/ and received/ created if missing: each must be a real folder (lstat: not a
 * link or junction), and the subfolders' real paths must be directly inside ATTACHMENT_DIR's. ATTACHMENT_DIR itself is
 * never created, so a typo doesn't make a new tree. Returns the paths as configured and as resolved.
 *
 * @param dir ATTACHMENT_DIR as configured.
 * @return Its folders, as configured and as resolved. Throws ConfigError as checkAttachmentDir and checkSubfolder do,
 *   and `<label>: <sub> can't be created (<code or message>)` when a subfolder can't be made (any failure but EEXIST).
 */
function prepareAttachmentDir(dir: string): AttachmentFolders {
	const label = checkAttachmentDir(dir);
	// Each subfolder's two fields are set by the loop below before the object is returned (or the loop throws).
	const folders = { rootPath: dir, root: realpathSync.native(dir) } as AttachmentFolders;
	for (const sub of ATTACHMENT_SUBFOLDERS) {
		const path = join(dir, sub);
		try {
			// Owner-only where the platform has modes (2.1.1, FS8).
			mkdirSync(path, { mode: 0o700 });
		} catch (err) {
			if (getErrorField(err, "code") !== "EEXIST")
				throw new ConfigError(
					`${label}: ${sub} can't be created (${getErrorField(err, "code") || getErrorField(err, "message")})`,
					{ cause: err },
				);
		}
		const pathKey: `${AttachmentSubfolder}Path` = `${sub}Path`;
		folders[pathKey] = path;
		folders[sub] = checkSubfolder(dir, folders.root, sub, label);
	}
	return folders;
}

/**
 * The attachment folders for this config, resolved on first use (prepareAttachments, at startup); an error when unset.
 *
 * @param config The account's config: its ATTACHMENT_DIR. The folders are kept per config object, so they are found
 *   once.
 * @return The folders, as configured and as resolved at the first call. Throws InputError (ATTACHMENTS_DISABLED)
 *   when ATTACHMENT_DIR is unset, and prepareAttachmentDir's errors at the first call.
 */
export function attachmentFolders(config: FolderConfig): AttachmentFolders {
	if (!config.attachmentDir) throw new InputError(ATTACHMENTS_DISABLED);
	let folders = preparedFolders.get(config);
	if (!folders) {
		folders = prepareAttachmentDir(config.attachmentDir);
		preparedFolders.set(config, folders);
	}
	return folders;
}

/**
 * The error for a changed folder. `root`: the reason is ATTACHMENT_DIR itself, so the advice names it, not `sub`/.
 *
 * @param sub The subfolder the call was using: outbox or received.
 * @param reason Why it is no longer the folder found at startup.
 * @param options `root`: the reason is ATTACHMENT_DIR itself; false by default.
 * @return The message, with the advice to put the real folder back or fix ATTACHMENT_DIR and restart.
 */
const folderChanged = (
	sub: AttachmentSubfolder,
	reason: string,
	{ root = false }: FolderChangedOptions = {},
): string =>
	root
		? `ATTACHMENT_DIR is no longer the folder the server started with (${reason}), so nothing more was done with its ` +
			`${sub}/. Put the real folder back at ATTACHMENT_DIR's path (the server takes it again there), or fix ` +
			"ATTACHMENT_DIR and restart the server."
		: `The attachment folder's ${sub}/ is no longer the folder the server started with (${reason}), so nothing more was ` +
			`done with it. Put the real folder back at ATTACHMENT_DIR's ${sub}/ (the server takes it again at the same path), ` +
			"or fix ATTACHMENT_DIR and restart the server.";

/**
 * `sub` (outbox or received) is still a real folder at the real path found at startup, and so is ATTACHMENT_DIR.
 *
 * @param folders The folders found at startup (attachmentFolders).
 * @param sub The subfolder to check.
 * Throws FolderChanged (folderChanged's message) when ATTACHMENT_DIR or `sub` is no longer a real folder at its
 * configured path, its real path is not the one found at startup, or the check fails in any other way.
 */
export function checkFolder(folders: AttachmentFolders, sub: AttachmentSubfolder): void {
	// unknown: a caught error's message is used as it is, as before (only requireRealFolder's ConfigErrors and Node's reach it).
	let reason: unknown;
	let cause: unknown;
	let root = true;
	try {
		requireRealFolder(folders.rootPath, "ATTACHMENT_DIR");
		if (realpathSync.native(folders.rootPath) !== folders.root)
			reason = "ATTACHMENT_DIR's real path is not the one found at startup";
		else {
			root = false;
			const pathKey: `${AttachmentSubfolder}Path` = `${sub}Path`;
			requireRealFolder(folders[pathKey], sub);
			if (realpathSync.native(folders[pathKey]) !== folders[sub])
				reason = `${sub}'s real path is not the one found at startup`;
		}
	} catch (err) {
		// requireRealFolder's own errors name only a label; a file-system error's message names the path, so only its
		// code is shown (2.1.1, FS6).
		cause = err;
		reason = getErrorField(err, "code")
			? `its real path can't be found (${getErrorField(err, "code")})`
			: getErrorField(err, "message") || "it could not be checked";
	}
	if (reason) throw new FolderChanged(folderChanged(sub, `${reason}`, { root }), { cause });
}

/** A Windows reserved device name, with or without an extension (COM¹ and the like are COM1 after NFKC). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)\s*(\.|$)/i;

/** What safeFileName removes: control, format (bidi, zero-width), surrogate and line/paragraph separator characters, and <>:"|?*. */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>:"|?*]/gu;

/** A name's extension, kept when a name is cut or numbered: a final dot and 1 to 20 characters that aren't dots or spaces. */
const EXTENSION = /\.[^.\s]{1,20}$/u;

/**
 * [stem, extension] ("x.pdf" → ["x", ".pdf"]; a name that is only an extension has none).
 *
 * @param name The file name.
 * @return The stem and the extension (EXTENSION, with its dot); the whole name and "" when it has none.
 */
function splitExtension(name: string): [string, string] {
	const m = EXTENSION.exec(name);
	return m && m.index > 0 ? [name.slice(0, m.index), m[0]] : [name, ""];
}

/** Leading dots and spaces, and trailing dots and spaces (which Windows drops), removed. */
const trimName = (name: string): string => name.replace(/^[.\s]+/u, "").replace(/[.\s]+$/u, "");

/** Whether a name fits a saved file's caps: MAX_NAME_BYTES bytes as UTF-8 and MAX_NAME_CHARS code points. */
const nameFits = (name: string): boolean =>
	Buffer.byteLength(name) <= MAX_NAME_BYTES && [...name].length <= MAX_NAME_CHARS;

/** Splits a name into grapheme clusters (fitName cuts between them). */
const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * A name cut to MAX_NAME_CHARS characters and MAX_NAME_BYTES bytes, keeping its extension; cut between grapheme
 * clusters, so no character loses its accent, joiner or skin-tone modifier.
 *
 * @param name The name (already without unsafe characters, and trimmed).
 * @return The name as it is when it fits; else its stem cut and the extension kept (the whole name cut when the
 *   extension alone doesn't fit), trimmed again. Bounded: one pass over the stem's grapheme clusters.
 */
function fitName(name: string): string {
	if (nameFits(name)) return name;
	let [stem, ext] = splitExtension(name);
	if (!nameFits(ext)) [stem, ext] = [name, ""];
	let cut = "";
	for (const { segment } of GRAPHEMES.segment(stem)) {
		if (!nameFits(cut + segment + ext)) break;
		cut += segment;
	}
	return trimName(trimName(cut) + ext);
}

/**
 * The name an attachment is saved under, from its filename (the sender's text, never a path): Unicode NFKC (so
 * full-width slashes, dots and colons are the ASCII ones), the part after the last / or \, without control and format
 * characters or <>:"|?* (so no drive letter, stream name or line break), leading dots and spaces and trailing dots and
 * spaces stripped, cut to 150 characters (and 200 bytes) keeping the extension, a Windows reserved name (CON, NUL,
 * COM1, ...) prefixed with "_". Nothing left: attachment-<index>, with an extension from the content type when known.
 * The result is one plain file name: no separator, never "." or "..".
 *
 * @param filename The attachment's filename as the sender gave it (email content: data, never a path); undefined
 *   when it has none.
 * @param index The attachment's index (0-based, messageParts'), for the name made when nothing is left.
 * @param contentType The part's content type, for the extension of that name; never an executable type's
 *   (RISKY_EXTENSIONS), and `bin` only for application/octet-stream.
 * @return One plain file name. Throws EmailMcpError ("unsafe file name") if the result were to hold a separator or NUL
 *   or be "." or ".." (unreachable: a Defensive check).
 */
export function safeFileName(filename: string | undefined, index?: number, contentType?: string): string {
	let name = typeof filename === "string" ? filename.normalize("NFKC") : "";
	name = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
	name = fitName(trimName(name.replace(UNSAFE_CHARS, "")));
	if (!name) {
		const ext = typeof contentType === "string" ? detectExtension(contentType.toLowerCase()) : "";
		const known = /^[a-z0-9]{1,10}$/.test(ext) && (ext !== "bin" || contentType === "application/octet-stream");
		// Never an executable type from the sender's Content-Type (application/x-msdownload would give .exe): 2.1.1, FS1.
		name = `attachment-${index}${known && !RISKY_EXTENSIONS.has(ext) ? `.${ext}` : ""}`;
	}
	if (RESERVED_NAME.test(name)) name = `_${name}`;
	if (/[\\/\0]/.test(name) || name === "." || name === "..") throw new EmailMcpError("unsafe file name"); // unreachable
	return name;
}

/**
 * Extensions that run code when opened (Windows executables, scripts, shortcuts and installers; macOS apps and
 * installers; Office files that can hold macros, the 97-2003 formats (.doc, .xls, .ppt) too; disk images that hide
 * what they hold), compared without case. A saved file keeps the sender's extension, but download_attachment says
 * risky: true for one of these (2.1.1, FS1).
 */
const RISKY_EXTENSIONS = new Set(
	(
		"exe com scr pif cpl msi msp mst msc bat cmd ps1 psm1 psd1 ps1xml psc1 vbs vbe js jse wsf wsh wsc ws hta lnk url " +
		"library-ms searchconnector-ms settingcontent-ms scf inf reg chm hlp gadget application appref-ms appx appxbundle " +
		"msix msixbundle jar jnlp dll ocx sys drv xll xlam xla ppam docm dotm xlsm xltm xlsb pptm potm ppsm sldm doc dot xls xlt " +
		"ppt pot pps iso img " +
		"vhd vhdx udf app command tool pkg mpkg dmg terminal workflow action scpt applescript sh bash zsh csh ksh py pyw " +
		"pl rb php run apk deb rpm desktop"
	).split(" "),
);

/**
 * Whether a saved name's last extension runs code when opened (RISKY_EXTENSIONS); "x.pdf.exe" is an .exe.
 *
 * @param name The saved file's name.
 * @return True when the text after its last dot is in RISKY_EXTENSIONS (without case); false otherwise, and for a
 *   name with no dot or ending in one.
 */
export function riskyName(name: string): boolean {
	const ext = /\.([^.]+)$/.exec(String(name))?.[1];
	return ext !== undefined && RISKY_EXTENSIONS.has(ext.toLowerCase());
}

/** The Windows Mark-of-the-Web: Internet zone (3), so SmartScreen, Protected View and the macro block apply. */
const ZONE_IDENTIFIER = "[ZoneTransfer]\r\nZoneId=3\r\n";

/**
 * Marks a file download_attachment saved as come from the internet (2.1.1, FS1): on Windows the Zone.Identifier
 * stream (ZoneId=3), on macOS the com.apple.quarantine attribute, set by the fixed /usr/bin/xattr through execFile (no
 * shell; Node can't set an extended attribute itself). Elsewhere there is no such mark. Resolves true when marked,
 * false when the platform has none, or the reason it failed (a FAT/exFAT drive has no streams, say; a stream made but
 * not written is removed again); a failed mark never throws (only a null `options` rejects: see the return). `platform`
 * and `execFile` are injectable for tests.
 *
 * @param path The saved file's path (in received/; never chosen by email content).
 * @param options `platform` (default process.platform) and `execFile` (default Node's), for tests.
 * @return A promise of true when marked, false when the platform has no such mark, or the reason it failed (with the
 *   error's code, or the exit code). It rejects with a TypeError only when `options` is null; an execFile that throws
 *   or calls back with an error gives the reason.
 */
export async function markFromInternet(
	path: string,
	{ platform = process.platform, execFile = nodeExecFile }: MarkOptions = {},
): Promise<boolean | string> {
	if (platform === "win32") {
		const stream = `${path}:Zone.Identifier`;
		let fd: number | undefined;
		let failed: string | undefined;
		try {
			fd = openSync(stream, "w", 0o600);
			writeAll(fd, [Buffer.from(ZONE_IDENTIFIER, "latin1")]);
		} catch (err) {
			failed = `the Zone.Identifier mark could not be written (${getErrorField(err, "code") || "error"})`;
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
		if (failed === undefined) return true;
		try {
			// Only the stream: the file it is on stays.
			if (fd !== undefined) unlinkSync(stream);
		} catch {
			// The stream stays, empty or part-written; the result says the mark failed either way.
		}
		return failed;
	}
	if (platform === "darwin") {
		// flags 0081 (downloaded; the user hasn't opened it yet), the time in hex seconds, the agent's name.
		const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};imap-email-mcp;`;
		return new Promise((resolve) => {
			try {
				execFile(
					"/usr/bin/xattr",
					["-w", "com.apple.quarantine", value, path],
					{ timeout: 10000, windowsHide: true },
					(err) =>
						resolve(
							err
								? `the quarantine attribute could not be set (${typeof err.code === "number" ? `exit ${err.code}` : err.code || "error"})`
								: true,
						),
				);
			} catch (err) {
				resolve(`the quarantine attribute could not be set (${getErrorField(err, "code") || "error"})`);
			}
		});
	}
	return false;
}

/**
 * Every byte of each chunk written to `fd`, in order.
 *
 * @param fd The open file.
 * @param chunks The bytes to write. Bounded: each pass writes at least one byte or writeSync throws.
 */
function writeAll(fd: number, chunks: readonly Buffer[]): void {
	for (const data of chunks) {
		for (let done = 0; done < data.length;) done += writeSync(fd, data, done, data.length - done);
	}
}

/**
 * Removes the file this call created and still holds open (`fd`) at `target`, only when the entry at `target` is that
 * same file (device and file id): a path that may lead somewhere else since is never used to remove anything else.
 * Called before `fd` is closed. Returns '' when the file was removed (or is gone), otherwise a sentence for the error
 * naming the file left (`shown`, e.g. "received/x.pdf") and why. On a file system that reports no file ids (inode 0:
 * FAT/exFAT, some network shares) the server can't prove the file is the one it created, so it is left (D16).
 * The check and the unlink are two steps by path (Node can't remove a file by its handle), so a file put at the name
 * between them would be removed instead: that needs a local process racing the server inside received/, which the
 * owner's own account controls (2.1.1, FS7: documented, not closed).
 *
 * @param fd The handle of the file this call created.
 * @param target The path it was created at.
 * @param shown How the sentence names it ("received/<name>").
 * @return '' when removed or gone; otherwise " <shown> was left: <why>." (with a leading space). Never throws.
 */
function removeCreated(fd: number, target: string, shown: string): string {
	let mine: BigIntStats;
	let there: BigIntStats;
	try {
		mine = fstatSync(fd, { bigint: true });
		there = lstatSync(target, { bigint: true });
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return "";
		return ` ${shown} was left: it could not be checked (${getErrorField(err, "code") || getErrorField(err, "message")}); remove it yourself if it is incomplete.`;
	}
	if (mine.ino === 0n) {
		return ` ${shown} was left: this file system gives no file ids, so the server can't prove it is the file it created; remove it yourself if it is incomplete.`;
	}
	if (!there.isFile() || there.ino !== mine.ino || there.dev !== mine.dev) {
		return ` ${shown} was left: it is no longer the file the server created.`;
	}
	try {
		unlinkSync(target);
		return "";
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT") return "";
		return ` ${shown} was left: it could not be removed (${getErrorField(err, "code") || getErrorField(err, "message")}); remove it yourself if it is incomplete.`;
	}
}

/**
 * Saves `chunks` as a new file in received/, named `name` or, when that is taken, "<stem> (2)<ext>" up to " (1000)".
 * Each try checks received/ is still the folder found at startup, creates the file exclusively (never overwriting,
 * never following a link at the name) and checks the created file's real directory is received/'s real path before
 * writing, and then (2.1.1, FS3) that the entry at that real path is the file the handle holds (device and file id), so
 * received/ swapped for a junction and back between the create and the check can't send the bytes to a file outside.
 * The file is created owner-only (0600 where the platform has modes: FS8). A file created and then not written (a
 * check failed, or the write did) is removed again if it is still the file created (removeCreated); a file it can't
 * remove is left and named in the error. Returns the name written, or null when every name was taken. Throws
 * FolderChanged when the folder changed. `hook` (tests only) runs after the create ('created', candidate).
 *
 * @param folders The folders found at startup.
 * @param name The name to save under (safeFileName's: one plain file name).
 * @param chunks The bytes to write.
 * @param hook config.receivedHook (tests only); undefined otherwise.
 * @return The name written, or null when all MAX_NAME_TRIES names were taken. Bounded: at most MAX_NAME_TRIES tries.
 *   Throws FolderChanged as checkFolder does, or when the created file resolved to another folder or is not the file
 *   at its real path; EmailMcpError "could not create|check|write received/<name> (<code or message>)" when that step
 *   failed (with the file left named, when it is), and "unsafe file name" if the name held a separator (unreachable).
 */
function writeReceived(
	folders: AttachmentFolders,
	name: string,
	chunks: readonly Buffer[],
	hook: AccountConfig["receivedHook"],
): string | null {
	const [stem, ext] = splitExtension(name);
	for (let n = 1; n <= MAX_NAME_TRIES; n++) {
		const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
		checkFolder(folders, "received");
		const target = join(folders.received, candidate);
		if (dirname(target) !== folders.received) throw new EmailMcpError("unsafe file name"); // unreachable: no separator
		let fd: number;
		try {
			fd = openSync(target, CREATE_NEW, 0o600);
		} catch (err) {
			let taken = getErrorField(err, "code") === "EEXIST";
			try {
				taken ||= Boolean(lstatSync(target));
			} catch {
				// not there: a real failure
			}
			if (taken) continue;
			throw new EmailMcpError(
				`could not create received/${candidate} (${getErrorField(err, "code") || getErrorField(err, "message")})`,
				{ cause: err },
			);
		}
		hook?.("created", candidate);
		let real: string;
		try {
			real = realpathSync.native(target);
		} catch (err) {
			const left = removeCreated(fd, target, `received/${candidate}`);
			closeSync(fd);
			throw new EmailMcpError(
				`could not check received/${candidate} (${getErrorField(err, "code") || getErrorField(err, "message")})${left ? `.${left}` : ""}`,
				{ cause: err },
			);
		}
		if (dirname(real) !== folders.received) {
			// Nothing is written. The empty file, wherever the path led, is removed only if it is still the one created.
			const left = removeCreated(fd, target, `received/${candidate}`);
			closeSync(fd);
			throw new FolderChanged(`${folderChanged("received", "a file created in it resolved to another folder")}${left}`);
		}
		let same = true;
		try {
			const mine = fstatSync(fd, { bigint: true });
			const there = lstatSync(real, { bigint: true });
			// A file system without file ids (inode 0: FAT/exFAT) can't be compared: the real-path check is all there is.
			if (mine.ino !== 0n) same = there.isFile() && there.ino === mine.ino && there.dev === mine.dev;
		} catch {
			same = false; // nothing (or nothing readable) at the real path: not the file created
		}
		if (!same) {
			const left = removeCreated(fd, target, `received/${candidate}`);
			closeSync(fd);
			throw new FolderChanged(
				`${folderChanged("received", "the file at its name in it is not the file the server created")}${left}`,
			);
		}
		try {
			writeAll(fd, chunks);
		} catch (err) {
			// No partial file is left behind, unless the server can't prove it is the one it created (D16): then it is named.
			const left = removeCreated(fd, target, `received/${candidate}`);
			closeSync(fd);
			throw new EmailMcpError(
				`could not write received/${candidate} (${getErrorField(err, "code") || getErrorField(err, "message")})${left ? `.${left}` : ""}`,
				{ cause: err },
			);
		}
		closeSync(fd);
		return candidate;
	}
	return null;
}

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
const clearlyOver = (a: SizedPart, max: number): a is SizedPart & { size: number } =>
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
 * The names in outbox/ or received/ (its real path, after checkFolder). A read error is reported by its code only, never
 * with the path its message carries (2.1.1, FS6).
 *
 * @param folders The folders found at startup.
 * @param sub The subfolder to list.
 * @return Every name in it (readdir's order). Throws FolderChanged as checkFolder does, or when it can't be read.
 */
function folderNames(folders: AttachmentFolders, sub: AttachmentSubfolder): string[] {
	checkFolder(folders, sub);
	try {
		return readdirSync(folders[sub]);
	} catch (err) {
		throw new FolderChanged(folderChanged(sub, `it can't be read (${getErrorField(err, "code") || "error"})`), {
			cause: err,
		});
	}
}

/**
 * list_attachments' list for outbox/ or received/: the regular files directly in it (lstat: links, junctions, folders
 * and anything else skipped), newest first, at most MAX_LISTED_FILES. In outbox/ a name that can never be attached
 * (outboxNameProblem: a hidden file, a device name, ...) is left out and counted in skipped (2.1.1, FS9).
 *
 * @param folders The folders found at startup.
 * @param sub The subfolder to list.
 * @return `total` (the regular files counted), `skipped` (outbox/ names left out) and `files` (name, size, modified;
 *   newest first, then by name). Throws FolderChanged as folderNames does.
 */
export function listFolderFiles(folders: AttachmentFolders, sub: AttachmentSubfolder): FolderListing {
	const files: (ListedFile & { time: number })[] = [];
	let skipped = 0;
	for (const name of folderNames(folders, sub)) {
		let st: Stats;
		try {
			st = lstatSync(join(folders[sub], name));
		} catch {
			continue; // removed meanwhile
		}
		if (!st.isFile()) continue;
		if (sub === "outbox" && outboxNameProblem(name)) {
			skipped++;
			continue;
		}
		files.push({ name, size: st.size, modified: st.mtime.toISOString(), time: st.mtimeMs });
	}
	files.sort((a, b) => b.time - a.time || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	return { total: files.length, skipped, files: files.slice(0, MAX_LISTED_FILES).map(({ time, ...f }) => f) };
}

/**
 * What received/ holds now: its regular files' count and bytes (FS2's quota).
 *
 * @param folders The folders found at startup.
 * @return The count and bytes of the regular files directly in received/. Throws FolderChanged as folderNames does.
 */
function receivedUsage(folders: AttachmentFolders): ReceivedUsage {
	let files = 0;
	let bytes = 0;
	for (const name of folderNames(folders, "received")) {
		try {
			const st = lstatSync(join(folders.received, name));
			if (st.isFile()) {
				files++;
				bytes += st.size;
			}
		} catch {
			// removed meanwhile
		}
	}
	return { files, bytes };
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
 * download_attachment's result for one attachment: saved_as and size, or refused / failed with the reason. `call`
 * counts the bytes this call saved (call.saved, against call.max) and what received/ holds (call.usage: listed at the
 * call's first attachment, then counted forward, so a call lists the folder once, not twice per attachment). Refused too (2.1.1, FS2): a file that would take
 * received/ past MAX_RECEIVED_BYTES or MAX_RECEIVED_FILES, or this call past its byte cap. A saved file is marked as
 * from the internet (markFromInternet; mark_failed gives the reason when that failed) and, when its
 * extension runs code (riskyName), has risky: true (FS1).
 *
 * @param client The connection, with the message's folder open read-only (BODY.PEEK: nothing is marked read).
 * @param config The account's config: MAX_ATTACHMENT_BYTES, MAX_RECEIVED_BYTES, and the test-only settings.
 * @param folders The folders found at startup.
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
	folders: AttachmentFolders,
	uid: number,
	a: SavePart,
	call: SaveCall,
): Promise<SaveResult> {
	const max = config.maxAttachmentBytes;
	const entry: SaveEntry = { index: a.index, ...(a.filename !== undefined ? { filename: a.filename } : {}) };
	const limit = `the most is ${max} bytes (MAX_ATTACHMENT_BYTES)`;
	const quota = (bytes: number, usage: ReceivedUsage): string | null => {
		const maxFiles = config.maxReceivedFiles ?? MAX_RECEIVED_FILES;
		if (usage.files >= maxFiles)
			return `received/ holds ${usage.files} files; the most is ${maxFiles}: remove some first`;
		if (usage.bytes + bytes > config.maxReceivedBytes) {
			return `received/ holds ${usage.bytes} bytes and this is ${bytes > 0 ? `${bytes}` : "more"}; the most it holds is ${config.maxReceivedBytes} bytes (MAX_RECEIVED_BYTES): remove files from received/ first`;
		}
		if (call.saved + bytes > call.max)
			return `this call saved ${call.saved} bytes already; one call saves at most ${call.max} bytes: save it in another call (with index)`;
		return null;
	};
	let refusal: string | null;
	try {
		// received/ is listed once per call (call.usage), then counted forward with this call's own saves.
		call.usage ??= receivedUsage(folders);
		refusal = quota(leastSize(a), call.usage);
	} catch (err) {
		if (err instanceof FolderChanged) throw err;
		return { ...entry, failed: String(getErrorField(err, "message")) };
	}
	if (refusal) return { ...entry, refused: refusal };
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
	let saved: string | null;
	try {
		// Checked again with the real size, just before the write.
		refusal = quota(data.length, call.usage);
		if (refusal) return { ...entry, refused: refusal };
		saved = writeReceived(folders, safeFileName(a.filename, a.index, a.content_type), data.chunks, config.receivedHook);
		if (!saved) return { ...entry, failed: `${MAX_NAME_TRIES} files with this name already exist in received/` };
	} catch (err) {
		if (err instanceof FolderChanged) throw err;
		return { ...entry, failed: String(getErrorField(err, "message")) };
	}
	call.saved += data.length;
	call.usage.files++;
	call.usage.bytes += data.length;
	const mark = await markFromInternet(join(folders.received, saved), config.markOptions);
	return {
		...entry,
		saved_as: `received/${saved}`,
		size: data.length,
		...(riskyName(saved) ? { risky: true } : {}),
		...(typeof mark === "string" ? { mark_failed: mark } : {}),
	};
}

// create_draft, update_draft and send_email take `attachments`: bare names of files in outbox/, the files the owner
// put there (list_attachments shows them). A name is never a path. Each file is checked by name (lstat), opened,
// checked again on the handle (fstat: the same regular file, no other hard link) and by its real path, then read from
// that handle, so a file swapped in after the checks is never what gets attached. Every file is read before the
// message is built; nothing is read again later (update_draft keeps a draft's attachments from the stored message,
// send_draft sends the draft as saved).

/** The most files one message attaches from outbox/. */
export const MAX_ATTACHMENTS = 10;

/** The longest name in attachments, in characters (code points). */
export const MAX_OUTBOX_NAME = 255;

/** Read only; never through a link at the name (where the platform has O_NOFOLLOW), never waiting on a FIFO swapped in. */
const READ_OUTBOX = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_NONBLOCK || 0);

/** Bytes per read while a file is read from outbox/. */
const READ_CHUNK = 1024 * 1024;

/** A MIME type as a bare type/subtype token (RFC 2045), nothing after it. */
export const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** The top-level types an attached file is labelled with: a message/ or multipart/ part can't be base64-encoded. */
const ATTACHABLE_TYPE = /^(application|audio|font|image|model|text|video)\//;

/** A name as an error shows it: JSON-quoted (so a control character is visible), cut at 80 characters. */
const showName = (name: string): string => {
	const chars = [...name];
	return JSON.stringify(chars.length > 80 ? `${chars.slice(0, 80).join("")}...` : name);
};

/**
 * Why `name` is not a plain file name in outbox/, or null when it is one: a non-empty string of at most 255
 * characters without /, \, :, NUL, control characters or lone surrogates, and without <>"|?* (not file name characters
 * on Windows); not "." or "..", no leading dot, no trailing dot or space (Windows drops those, so the name would open
 * another file), not a Windows device name (CON, NUL, COM1, ... with any extension, also after NFKC).
 *
 * @param name A name from the attachments argument (untrusted, any type) or from outbox/ itself.
 * @return The problem, as a clause for the error; null when it is a plain file name (and so a string).
 */
function outboxNameProblem(name: unknown): string | null {
	if (typeof name !== "string" || name === "") return "it must be a non-empty file name";
	// A code point is one or two UTF-16 units, so only a string between the cap and twice it needs counting.
	if (name.length > 2 * MAX_OUTBOX_NAME || [...name].length > MAX_OUTBOX_NAME)
		return `it is longer than ${MAX_OUTBOX_NAME} characters`;
	if (/[/\\]/.test(name)) return "it has a / or \\: give the bare name, not a path";
	if (name.includes(":")) return 'it has a ":" (a drive or a stream name)';
	if (/[\p{Cc}\p{Cs}]/u.test(name)) return "it has a control character";
	if (/[<>"|?*]/.test(name)) return 'it has one of <>"|?*';
	if (name === "." || name === "..") return "it is not a file name";
	if (name.startsWith(".")) return "it starts with a dot (hidden files are never attached)";
	if (/[. ]$/.test(name)) return "it ends with a dot or a space";
	if (RESERVED_NAME.test(name) || RESERVED_NAME.test(name.normalize("NFKC"))) return "it is a Windows device name";
	return null;
}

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
 * The `size` bytes of `fd` (its fstat size, already checked against the limit), read into one buffer from the start,
 * with one byte of room to see the file grow; null when the handle didn't give exactly `size` bytes: a file whose size
 * changes (it grew or was cut after the check) is never attached half-written. A rewrite that keeps the same length
 * during the read is not detected.
 *
 * @param fd The handle that was checked.
 * @param size Its fstat size in bytes.
 * @return The bytes, or null when the handle gave fewer or more than `size`. Bounded: each pass reads at least one
 *   byte into the size + 1 byte buffer, or ends the loop.
 */
function readHandle(fd: number, size: number): Buffer | null {
	const buf = Buffer.allocUnsafe(size + 1);
	let length = 0;
	while (length < buf.length) {
		// readSync(fd, buffer, offset in the buffer, length, position in the file)
		const n = readSync(fd, buf, length, Math.min(READ_CHUNK, buf.length - length), length);
		if (n === 0) break;
		length += n;
	}
	return length === size ? buf.subarray(0, size) : null;
}

/**
 * Whether the file the handle holds (`fst`, its bigint fstat) is IMAP_ACCOUNTS_FILE (2.3 audit, AC3): the device and
 * file id of the file read at startup, or of the file at that path now. Startup refuses the path inside any
 * ATTACHMENT_DIR; this catches the file moved or renamed into outbox/ later (a hard link is refused anyway). A copy is
 * another file, and only the user can put one there.
 *
 * @param config The account's config: the accounts file's path and its id as read at startup (several accounts from
 *   a file only).
 * @param fst The handle's fstat, with bigint ids.
 * @return True when the device and file id match either; false otherwise, and when the path can't be read now.
 */
function isAccountsFile(config: Pick<AccountConfig, "accountsFile" | "accountsFileId">, fst: BigIntStats): boolean {
	const same = (id: FileId | undefined): boolean => id?.ino !== undefined && id.dev === fst.dev && id.ino === fst.ino;
	if (same(config.accountsFileId)) return true;
	if (!config.accountsFile) return false;
	try {
		return same(statSync(config.accountsFile, { bigint: true }));
	} catch {
		return false;
	}
}

/**
 * One file from outbox/, read from the handle that was checked: { name, filename, content, size }. outbox/ must still
 * be the folder found at startup (checkFolder). The name must be a regular file there (lstat: not a link, junction or
 * folder); the handle opened from it must be a regular file with the same device and file id as the lstat (so nothing
 * was swapped in between) and one link (a hard link could reach a file kept elsewhere); the name's real path must be
 * directly in outbox/'s real path, and the real name must pass the name rule too (on Windows a short 8.3 name such as
 * HIDDEN~1 reaches .hidden); and the file must not be one already in `ids` (file id -> the name that read it; two
 * names for one file, checked before this one is read). At most `max` bytes are taken: a file over that is an error,
 * and so is one whose size changes while it is read. The attachment's filename is the real name. After the real path
 * is found, the entry there is lstat'ed again and must be the file the handle holds (2.1.1, FS4): outbox/ swapped for a
 * junction before the lstat and back before the realpath can't attach a file from elsewhere. `config.outboxHook`, a
 * test hook, runs after the folder check ('start'), after the lstat ('checked'), before the realpath ('resolving') and
 * before the read ('opened'). Every error names outbox/<name>.
 *
 * @param config The account's config: the outbox test hook and the accounts file (never attached).
 * @param folders The folders found at startup.
 * @param name The name asked for (parseAttachments has checked it is a plain file name).
 * @param max The most bytes this file may have.
 * @param why The clause an error gives for a file over `max` (which limit it is).
 * @param ids The files already read in this call (device:file id -> the name that read it); this file is added.
 * @return The file. Throws FolderChanged as checkFolder does, and InputError naming outbox/<name> ("...; nothing was
 *   saved or sent") for each refusal above, or naming both names when one file is named twice.
 */
function readOutboxFile(
	config: OutboxFileConfig,
	folders: AttachmentFolders,
	name: string,
	max: number,
	why: string,
	ids: Map<string, string>,
): OutboxFile {
	checkFolder(folders, "outbox");
	config.outboxHook?.("start", name);
	const path = join(folders.outbox, name);
	if (dirname(path) !== folders.outbox) throw new InputError("unsafe file name"); // unreachable: no separator
	const label = `outbox/${name}`;
	const refuse = (reason: string, cause?: unknown): InputError =>
		new InputError(`${label} ${reason}; nothing was saved or sent`, { cause });
	const linked = "is a symbolic link or junction: only a real file in outbox/ can be attached";
	let st: BigIntStats;
	try {
		st = lstatSync(path, { bigint: true });
	} catch (err) {
		if (getErrorField(err, "code") === "ENOENT" || getErrorField(err, "code") === "ENOTDIR")
			throw refuse("does not exist (see list_attachments)", err);
		throw refuse(`can't be read (${getErrorField(err, "code") || getErrorField(err, "message")})`, err);
	}
	if (st.isSymbolicLink()) throw refuse(linked);
	if (st.isDirectory()) throw refuse("is a folder: only a file directly in outbox/ can be attached");
	if (!st.isFile()) throw refuse("is not a regular file");
	config.outboxHook?.("checked", name);
	let fd: number;
	try {
		fd = openSync(path, READ_OUTBOX);
	} catch (err) {
		if (getErrorField(err, "code") === "ELOOP") throw refuse(linked, err);
		if (getErrorField(err, "code") === "ENOENT") throw refuse("does not exist (see list_attachments)", err);
		throw refuse(`can't be opened (${getErrorField(err, "code") || getErrorField(err, "message")})`, err);
	}
	try {
		const fst = fstatSync(fd, { bigint: true });
		if (!fst.isFile()) throw refuse("is not a regular file");
		if (fst.ino === 0n) throw refuse("is on a file system that gives no file ids, so it can't be checked");
		if (fst.dev !== st.dev || fst.ino !== st.ino) throw refuse("changed while it was being checked");
		if (fst.nlink !== 1n) throw refuse(`has ${fst.nlink} hard links: only a file with no other link can be attached`);
		if (isAccountsFile(config, fst)) throw refuse("is the accounts file (IMAP_ACCOUNTS_FILE), which is never attached");
		config.outboxHook?.("resolving", name);
		let real: string;
		let again: BigIntStats;
		try {
			real = realpathSync.native(path);
			again = lstatSync(real, { bigint: true });
		} catch (err) {
			throw refuse(`can't be checked (${getErrorField(err, "code") || getErrorField(err, "message")})`, err);
		}
		if (dirname(real) !== folders.outbox) throw refuse("resolves to a file outside outbox/");
		if (!again.isFile() || again.dev !== fst.dev || again.ino !== fst.ino)
			throw refuse("changed while it was being checked");
		const filename = basename(real);
		const realProblem = filename === name ? null : outboxNameProblem(filename);
		if (realProblem) throw refuse(`is another name for ${showName(filename)}, which can't be attached: ${realProblem}`);
		const id = `${fst.dev}:${fst.ino}`;
		if (ids.has(id)) {
			throw new InputError(
				`attachments names one file twice (${showName(ids.get(id)!)} and ${showName(name)}); nothing was saved or sent`,
			);
		}
		if (fst.size > BigInt(max)) throw refuse(`is ${fst.size} bytes; ${why}`);
		config.outboxHook?.("opened", name);
		const content = readHandle(fd, Number(fst.size));
		if (!content) throw refuse("changed while it was being read (its size is not the one checked)");
		ids.set(id, name);
		return { name, filename, content, size: content.length };
	} finally {
		closeSync(fd);
	}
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
	const folders = attachmentFolders(config);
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
		const file = readOutboxFile(config, folders, name, max, why, ids);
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
 * application/octet-stream), with its charset, and one that isn't a bare type/subtype becomes application/octet-stream;
 * a Content-ID is kept only as printable characters without <>, so an embedded image stays embedded. MailComposer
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
		const filename = typeof a.filename === "string" ? a.filename.replace(/[\p{Cc}]/gu, "") : "";
		const cid = typeof a.cid === "string" && /^[\x21-\x3b\x3d\x3f-\x7e]+$/.test(a.cid) ? a.cid : undefined;
		return {
			...(filename ? { filename } : { filename: false }),
			content: a.content,
			contentType: !MIME_TYPE.test(type)
				? "application/octet-stream"
				: typeof charset === "string" && CHARSET.test(charset)
					? `${type}; charset=${charset}`
					: type,
			contentDisposition: a.contentDisposition === "inline" ? "inline" : "attachment",
			...(cid ? { cid } : {}),
		};
	});
}
