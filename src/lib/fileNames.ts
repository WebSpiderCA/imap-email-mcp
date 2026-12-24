/**
 * IMAP Email MCP Server (Enterprise Fork): the rules on names of attachment files: the safe name a sender's attachment is
 * saved under in received/, whether a name's ending runs code, and which names of outbox/ may be attached; and which
 * paths a setting takes.
 *
 * @license MIT
 */

import { isAbsolute } from "node:path";

import { detectExtension } from "nodemailer/lib/mime-funcs/mime-types";

import { EmailMcpError } from "./errors.ts";

/**
 * A saved file's name: at most 150 characters (code points), and MAX_NAME_BYTES. The number writeReceived adds for a name
 * that is taken, " (2)" to " (1000)", comes on top.
 */
export const MAX_NAME_CHARS = 150;

/** A saved file's name: at most 200 bytes as UTF-8 (207 with writeReceived's number), so ext4's 255 always fit it. */
const MAX_NAME_BYTES = 200;

/** The longest name in attachments, in characters (code points). */
export const MAX_OUTBOX_NAME = 255;

/** A Windows reserved device name, with or without an extension (COM¹ and the like are COM1 after NFKC). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)\s*(\.|$)/i;

/** What safeFileName removes: control, format (bidi, zero-width), surrogate and line/paragraph separator characters, and <>:"|?*. */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>:"|?*]/gu;

/** A name's extension, kept when a name is cut or numbered: a final dot and 1 to 20 characters that aren't dots or spaces. */
const EXTENSION = /\.[^.\s]{1,20}$/u;

/** On Windows a path that names its drive or its network share; `/mail` and `\mail` are on the working directory's drive. */
const WITH_DRIVE = /^(?:[A-Za-z]:|[\\/]{2})/;

/**
 * Why a setting's path isn't the same place from every working directory, which a client chooses: it must be absolute, and
 * on Windows have its drive.
 *
 * @param path As the setting has it, trimmed.
 * @return What it must be, to follow the setting's name; null when it is.
 */
export function pathProblem(path: string): string | null {
	if (!isAbsolute(path)) return "must be an absolute path";
	if (process.platform !== "win32" || WITH_DRIVE.test(path)) return null;
	return "must be an absolute path with its drive, such as C:/mail";
}

/**
 * [stem, extension] ("x.pdf" → ["x", ".pdf"]; a name that is only an extension has none).
 *
 * @param name The file name.
 * @return The stem and the extension (EXTENSION, with its dot); the whole name and "" when it has none.
 */
export function splitExtension(name: string): [string, string] {
	const m = EXTENSION.exec(name);
	return m && m.index > 0 ? [name.slice(0, m.index), m[0]] : [name, ""];
}

/** A dot or a space, which a saved file's name neither starts nor ends with. */
const DOT_OR_SPACE = /[.\s]/;

/**
 * Leading dots and spaces, and trailing dots and spaces (which Windows drops), removed. Two loops, not a pattern with `$`,
 * whose time isn't in proportion to every name's length.
 *
 * @param name The file name (the sender's text).
 * @return The name without them.
 */
function trimName(name: string): string {
	let start = 0;
	let end = name.length;
	while (start < end && DOT_OR_SPACE.test(name.charAt(start))) start++;
	while (end > start && DOT_OR_SPACE.test(name.charAt(end - 1))) end--;
	return name.slice(start, end);
}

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

/** How much of a very long name's start and end safeFileName reads: far more than a saved name keeps. */
const LONG_NAME_START = 1000;
const LONG_NAME_END = 100;

/**
 * A very long filename's start and end (with its extension), of the part after the last / or \. Unicode normalization
 * needs far more than twice the time for twice the length of some names.
 *
 * @param filename The attachment's filename as the sender gave it.
 * @return The filename as it is when it isn't that long; else its two pieces as one name.
 */
function readableName(filename: string): string {
	if (filename.length <= LONG_NAME_START + LONG_NAME_END) return filename;
	const name = trimName(filename.slice(Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\")) + 1));
	if (name.length <= LONG_NAME_START + LONG_NAME_END) return name;
	return name.slice(0, LONG_NAME_START) + name.slice(-LONG_NAME_END);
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
	let name = typeof filename === "string" ? readableName(filename).normalize("NFKC") : "";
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
 * what they hold), change the system's settings, or lead elsewhere as a shortcut does; compared without case. A saved file
 * keeps the sender's extension, but download_attachment says risky: true for one of these (2.1.1, FS1).
 *
 * The first group is 2.1.1's. The second (R3.0a) was chosen from the vendors' own lists as they were on 2026-12-24:
 * Outlook's blocked attachments (https://support.microsoft.com/en-us/office/blocked-attachments-in-outlook-434752e1-02d3-4e90-9124-8b81e49a8519),
 * Defender for Office 365's attachment filter (https://learn.microsoft.com/en-us/defender-office-365/anti-malware-protection-about),
 * Firefox's sExecutableExts (xpcom/io/nsLocalFileCommon.cpp) and kBinaryFileExtensions (ApplicationReputation.cpp,
 * https://github.com/mozilla-firefox/firefox) and Chromium's download_file_types.asciipb
 * (https://github.com/chromium/chromium/tree/main/components/safe_browsing/content/resources/download_file_types). Left
 * out of those: archives, certificates, web pages, documents without macros, data, and endings that ordinary files have
 * too, whatever a list says (.cdr, a drawing; .dart; .definition; .mat; .out). The last line is on none of them:
 * a remote desktop connection, a Linux program, an editor extension and Word's backup format.
 */
const RISKY_EXTENSIONS = new Set(
	(
		"exe com scr pif cpl msi msp mst msc bat cmd ps1 psm1 psd1 ps1xml psc1 vbs vbe js jse wsf wsh wsc ws hta lnk url " +
		"library-ms searchconnector-ms settingcontent-ms scf inf reg chm hlp gadget application appref-ms appx appxbundle " +
		"msix msixbundle jar jnlp dll ocx sys drv xll xlam xla ppam docm dotm xlsm xltm xlsb pptm potm ppsm sldm doc dot xls xlt " +
		"ppt pot pps iso img " +
		"vhd vhdx udf app command tool pkg mpkg dmg terminal workflow action scpt applescript sh bash zsh csh ksh py pyw " +
		"pl rb php run apk deb rpm desktop " +
		// Windows: programs, scripts, settings and shortcuts
		"appcontent-ms asx bas bgi cdxml cpi diagcab diagcfg diagpkg fxp hpj htc ins inx isp isu job mmc mof msh msh1 msh2 " +
		"mshxml msh1xml msh2xml msu ops osd pcd plg prf prg printerexport ps2 ps2xml psc2 psdm1 pssc rgs sct search-ms shb " +
		"shs theme u3p udl vb vbp vbscript vsmacros vsw vxd webpnp website wsb xbap xnk xrm-ms " +
		// Office: Access, macros in Visio's and older formats, queries, OneNote
		"accda accdb accde accdr ade adp mad maf mag mam maq mar mas mau mav maw mda mdb mde mdt mdw mdz docb iqy one oxt " +
		"ppa slk vsd vsdm vss vssm vst vstm xlm xlw " +
		// macOS: scripts, shortcuts, profiles and disk images
		"afploc atloc caction configprofile dc42 diskcopy42 dmgpart dvdr dylib fileloc ftploc imgpart " +
		"inetloc internetconnect kext mobileconfig ndif networkconnect osas osax scptd seplugin smi sparsebundle sparseimage " +
		"toast udif webloc wflow xip " +
		// Linux, and what runs on several systems
		"air class crx dex efi elf pet pup pyc pyd pyo pyz pyzw service shar slp spl swf tcsh " +
		"appimage rdp vsix wbk"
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

/** A name as an error shows it: JSON-quoted (so a control character is visible), cut at 80 characters. */
export const showName = (name: string): string => {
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
export function outboxNameProblem(name: unknown): string | null {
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
