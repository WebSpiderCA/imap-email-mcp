/**
 * IMAP Email MCP Server: the attachment folder (ATTACHMENT_DIR, D3): received/ (download_attachment's saves, safe
 * names, Mark-of-the-Web) and outbox/ (the files a message attaches, B10).
 *
 * @license MIT
 */

import { shortFilename } from './format.js';
import { detectExtension, detectMimeType } from 'nodemailer/lib/mime-funcs/mime-types';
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
} from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { execFile as nodeExecFile } from 'node:child_process';
import { MAX_SEND_BYTES, MAX_SEND_MIB } from './constants.js';
import { childEnvironment } from './credentials.js';
import { EncodingMismatch, FolderChanged, getErrorField, InputError } from './errors.js';
import { calendarMethod, CHARSET, decodedSize, PART_NUMBER } from './messageParts.js';
import { optionalString } from './validation.js';

/** The most files received/ may hold; download_attachment refuses to add more (config.maxReceivedFiles lowers it in tests). */
export const MAX_RECEIVED_FILES = 10000;

/** The most bytes one download_attachment call saves (config.downloadCallBytes lowers it in tests): 256 MiB. */
export const MAX_DOWNLOAD_CALL_BYTES = 256 * 1024 * 1024;

// Attachments go through one folder the operator chose: outbox/ (files the owner put there, which B10 may attach)
// and received/ (where download_attachment saves). No tool takes a path or a file name: a saved file's name is
// made from the attachment's filename, which is the sender's text, by safeFileName.

export const ATTACHMENT_SUBFOLDERS = ['outbox', 'received'];

/** The most files list_attachments lists per folder. */
export const MAX_LISTED_FILES = 500;

/** A saved file's name: at most 150 characters (code points), and 200 bytes as UTF-8 so ext4's 255 always fit it. */
export const MAX_NAME_CHARS = 150;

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

export const ATTACHMENTS_DISABLED = 'Attachments are disabled on this server (set ATTACHMENT_DIR to the folder for them).';

/** The folders each config resolved, so the real paths are found once (at startup, by prepareAttachments). */
const preparedFolders = new WeakMap();

/** `path` is a real folder: not a link or junction (lstat), not a file. */
function requireRealFolder(path, label) {
  let st;
  try {
    st = lstatSync(path);
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`${label} does not exist`);
    throw new Error(`${label} can't be read (${err.code || err.message})`);
  }
  if (st.isSymbolicLink()) throw new Error(`${label} is a symbolic link or junction; it must be a real folder`);
  if (!st.isDirectory()) throw new Error(`${label} is not a folder`);
}

/**
 * ATTACHMENT_DIR is an absolute path to a real folder (nothing is created); returns its label for messages. With
 * `subfolders`, an outbox/ or received/ already there is checked as prepareAttachmentDir checks it (B12, CO12), so
 * startup reports it before the passwords are read.
 */
export function checkAttachmentDir(dir, { subfolders = false } = {}) {
  const label = `ATTACHMENT_DIR "${dir}"`;
  if (!isAbsolute(dir)) throw new Error(`${label} must be an absolute path`);
  requireRealFolder(dir, label);
  if (subfolders) {
    const root = realpathSync.native(dir);
    for (const sub of ATTACHMENT_SUBFOLDERS) if (!missing(join(dir, sub))) checkSubfolder(dir, root, sub, label);
  }
  return label;
}

/** Nothing is at `path`, not even a dangling link (any other lstat failure is left to requireRealFolder to report). */
function missing(path) {
  try {
    lstatSync(path);
    return false;
  } catch (err) {
    return err.code === 'ENOENT';
  }
}

/** `sub` of `dir` is a real folder whose real path is directly inside `root` (ATTACHMENT_DIR's); returns that path. */
function checkSubfolder(dir, root, sub, label) {
  const path = join(dir, sub);
  const subLabel = `${label}: ${sub}`;
  requireRealFolder(path, subLabel);
  const real = realpathSync.native(path);
  if (dirname(real) !== root) throw new Error(`${subLabel} does not resolve to a folder inside ATTACHMENT_DIR`);
  return real;
}

/**
 * ATTACHMENT_DIR checked and its outbox/ and received/ created if missing: each must be a real folder (lstat: not a
 * link or junction), and the subfolders' real paths must be directly inside ATTACHMENT_DIR's. ATTACHMENT_DIR itself is
 * never created, so a typo doesn't make a new tree. Returns the paths as configured and as resolved.
 */
function prepareAttachmentDir(dir) {
  const label = checkAttachmentDir(dir);
  const folders = { rootPath: dir, root: realpathSync.native(dir) };
  for (const sub of ATTACHMENT_SUBFOLDERS) {
    const path = join(dir, sub);
    try {
      // Owner-only where the platform has modes (2.1.1, FS8).
      mkdirSync(path, { mode: 0o700 });
    } catch (err) {
      if (err.code !== 'EEXIST') throw new Error(`${label}: ${sub} can't be created (${err.code || err.message})`);
    }
    folders[`${sub}Path`] = path;
    folders[sub] = checkSubfolder(dir, folders.root, sub, label);
  }
  return folders;
}

/** The attachment folders for this config, resolved on first use (prepareAttachments, at startup); an error when unset. */
export function attachmentFolders(config) {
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
 */
const folderChanged = (sub, reason, { root = false } = {}) =>
  root
    ? `ATTACHMENT_DIR is no longer the folder the server started with (${reason}), so nothing more was done with its ` +
      `${sub}/. Put the real folder back at ATTACHMENT_DIR's path (the server takes it again there), or fix ` +
      'ATTACHMENT_DIR and restart the server.'
    : `The attachment folder's ${sub}/ is no longer the folder the server started with (${reason}), so nothing more was ` +
      `done with it. Put the real folder back at ATTACHMENT_DIR's ${sub}/ (the server takes it again at the same path), ` +
      'or fix ATTACHMENT_DIR and restart the server.';

/** `sub` (outbox or received) is still a real folder at the real path found at startup, and so is ATTACHMENT_DIR. */
export function checkFolder(folders, sub) {
  let reason;
  let root = true;
  try {
    requireRealFolder(folders.rootPath, 'ATTACHMENT_DIR');
    if (realpathSync.native(folders.rootPath) !== folders.root) reason = "ATTACHMENT_DIR's real path is not the one found at startup";
    else {
      root = false;
      requireRealFolder(folders[`${sub}Path`], sub);
      if (realpathSync.native(folders[`${sub}Path`]) !== folders[sub]) reason = `${sub}'s real path is not the one found at startup`;
    }
  } catch (err) {
    // requireRealFolder's own errors name only a label; a file-system error's message names the path, so only its
    // code is shown (2.1.1, FS6).
    reason = err.code ? `its real path can't be found (${err.code})` : err.message;
  }
  if (reason) throw new FolderChanged(folderChanged(sub, reason, { root }));
}

/** A Windows reserved device name, with or without an extension (COM¹ and the like are COM1 after NFKC). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)\s*(\.|$)/i;

/** What safeFileName removes: control, format (bidi, zero-width), surrogate and line/paragraph separator characters, and <>:"|?*. */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>:"|?*]/gu;

/** A name's extension, kept when a name is cut or numbered: a final dot and 1 to 20 characters that aren't dots or spaces. */
const EXTENSION = /\.[^.\s]{1,20}$/u;

/** [stem, extension] ("x.pdf" → ["x", ".pdf"]; a name that is only an extension has none). */
function splitExtension(name) {
  const m = EXTENSION.exec(name);
  return m && m.index > 0 ? [name.slice(0, m.index), m[0]] : [name, ''];
}

/** A dot or a space, which a saved file's name neither starts nor ends with. */
const DOT_OR_SPACE = /[.\s]/;

/**
 * Leading dots and spaces, and trailing dots and spaces (which Windows drops), removed. Two loops, not a pattern with `$`,
 * whose time isn't in proportion to every name's length.
 */
function trimName(name) {
  let start = 0;
  let end = name.length;
  while (start < end && DOT_OR_SPACE.test(name[start])) start++;
  while (end > start && DOT_OR_SPACE.test(name[end - 1])) end--;
  return name.slice(start, end);
}

const nameFits = (name) => Buffer.byteLength(name) <= MAX_NAME_BYTES && [...name].length <= MAX_NAME_CHARS;

const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * A name cut to MAX_NAME_CHARS characters and MAX_NAME_BYTES bytes, keeping its extension; cut between grapheme
 * clusters, so no character loses its accent, joiner or skin-tone modifier.
 */
function fitName(name) {
  if (nameFits(name)) return name;
  let [stem, ext] = splitExtension(name);
  if (!nameFits(ext)) [stem, ext] = [name, ''];
  let cut = '';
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
 * A very long filename's start and end (with its extension), of the part after the last / or \; any other as it is.
 * Unicode normalization needs far more than twice the time for twice the length of some names.
 */
function readableName(filename) {
  if (filename.length <= LONG_NAME_START + LONG_NAME_END) return filename;
  const name = trimName(filename.slice(Math.max(filename.lastIndexOf('/'), filename.lastIndexOf('\\')) + 1));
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
 */
export function safeFileName(filename, index, contentType) {
  let name = typeof filename === 'string' ? readableName(filename).normalize('NFKC') : '';
  name = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  name = fitName(trimName(name.replace(UNSAFE_CHARS, '')));
  if (!name) {
    const ext = typeof contentType === 'string' ? detectExtension(contentType.toLowerCase()) : '';
    const known = /^[a-z0-9]{1,10}$/.test(ext) && (ext !== 'bin' || contentType === 'application/octet-stream');
    // Never an executable type from the sender's Content-Type (application/x-msdownload would give .exe): 2.1.1, FS1.
    name = `attachment-${index}${known && !RISKY_EXTENSIONS.has(ext) ? `.${ext}` : ''}`;
  }
  if (RESERVED_NAME.test(name)) name = `_${name}`;
  if (/[\\/\0]/.test(name) || name === '.' || name === '..') throw new Error('unsafe file name'); // unreachable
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
    'exe com scr pif cpl msi msp mst msc bat cmd ps1 psm1 psd1 ps1xml psc1 vbs vbe js jse wsf wsh wsc ws hta lnk url ' +
    'library-ms searchconnector-ms settingcontent-ms scf inf reg chm hlp gadget application appref-ms appx appxbundle ' +
    'msix msixbundle jar jnlp dll ocx sys drv xll xlam xla ppam docm dotm xlsm xltm xlsb pptm potm ppsm sldm doc dot xls xlt ' +
    'ppt pot pps iso img ' +
    'vhd vhdx udf app command tool pkg mpkg dmg terminal workflow action scpt applescript sh bash zsh csh ksh py pyw ' +
    'pl rb php run apk deb rpm desktop ' +
    // Windows: programs, scripts, settings and shortcuts
    'appcontent-ms asx bas bgi cdxml cpi diagcab diagcfg diagpkg fxp hpj htc ins inx isp isu job mmc mof msh msh1 msh2 ' +
    'mshxml msh1xml msh2xml msu ops osd pcd plg prf prg printerexport ps2 ps2xml psc2 psdm1 pssc rgs sct search-ms shb ' +
    'shs theme u3p udl vb vbp vbscript vsmacros vsw vxd webpnp website wsb xbap xnk xrm-ms ' +
    // Office: Access, macros in Visio's and older formats, queries, OneNote
    'accda accdb accde accdr ade adp mad maf mag mam maq mar mas mau mav maw mda mdb mde mdt mdw mdz docb iqy one oxt ' +
    'ppa slk vsd vsdm vss vssm vst vstm xlm xlw ' +
    // macOS: scripts, shortcuts, profiles and disk images
    'afploc atloc caction configprofile dc42 diskcopy42 dmgpart dvdr dylib fileloc ftploc imgpart ' +
    'inetloc internetconnect kext mobileconfig ndif networkconnect osas osax scptd seplugin smi sparsebundle sparseimage ' +
    'toast udif webloc wflow xip ' +
    // Linux, and what runs on several systems
    'air class crx dex efi elf pet pup pyc pyd pyo pyz pyzw service shar slp spl swf tcsh ' +
    'appimage rdp vsix wbk'
  ).split(' ')
);

/** Whether a saved name's last extension runs code when opened (RISKY_EXTENSIONS); "x.pdf.exe" is an .exe. */
export function riskyName(name) {
  const m = /\.([^.]+)$/.exec(String(name));
  return Boolean(m) && RISKY_EXTENSIONS.has(m[1].toLowerCase());
}

/** The Windows Mark-of-the-Web: Internet zone (3), so SmartScreen, Protected View and the macro block apply. */
const ZONE_IDENTIFIER = '[ZoneTransfer]\r\nZoneId=3\r\n';

/**
 * Marks a file download_attachment saved as come from the internet (2.1.1, FS1): on Windows the Zone.Identifier
 * stream (ZoneId=3), on macOS the com.apple.quarantine attribute, set by the fixed /usr/bin/xattr through execFile (no
 * shell; Node can't set an extended attribute itself). Elsewhere there is no such mark. Resolves true when marked,
 * false when the platform has none, or the reason it failed (a FAT/exFAT drive has no streams, say); never throws.
 * `platform` and `execFile` are injectable for tests.
 */
export async function markFromInternet(path, { platform = process.platform, execFile = nodeExecFile } = {}) {
  if (platform === 'win32') {
    const stream = `${path}:Zone.Identifier`;
    let fd;
    let failed;
    try {
      fd = openSync(stream, 'w', 0o600);
      writeAll(fd, [Buffer.from(ZONE_IDENTIFIER, 'latin1')]);
    } catch (err) {
      failed = `the Zone.Identifier mark could not be written (${getErrorField(err, 'code') || 'error'})`;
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
  if (platform === 'darwin') {
    // flags 0081 (downloaded; the user hasn't opened it yet), the time in hex seconds, the agent's name.
    const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};imap-email-mcp;`;
    return new Promise((resolve) => {
      try {
        execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, path], { timeout: 10000, windowsHide: true, env: childEnvironment(process.env) }, (err) =>
          resolve(err ? `the quarantine attribute could not be set (${typeof err.code === 'number' ? `exit ${err.code}` : err.code || 'error'})` : true)
        );
      } catch (err) {
        resolve(`the quarantine attribute could not be set (${err.code || 'error'})`);
      }
    });
  }
  return false;
}

/** Every byte of each chunk written to `fd`, in order. */
function writeAll(fd, chunks) {
  for (const data of chunks) {
    for (let done = 0; done < data.length; ) done += writeSync(fd, data, done, data.length - done);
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
 */
function removeCreated(fd, target, shown) {
  let mine;
  let there;
  try {
    mine = fstatSync(fd, { bigint: true });
    there = lstatSync(target, { bigint: true });
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    return ` ${shown} was left: it could not be checked (${err.code || err.message}); remove it yourself if it is incomplete.`;
  }
  if (mine.ino === 0n) {
    return ` ${shown} was left: this file system gives no file ids, so the server can't prove it is the file it created; remove it yourself if it is incomplete.`;
  }
  if (!there.isFile() || there.ino !== mine.ino || there.dev !== mine.dev) {
    return ` ${shown} was left: it is no longer the file the server created.`;
  }
  try {
    unlinkSync(target);
    return '';
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    return ` ${shown} was left: it could not be removed (${err.code || err.message}); remove it yourself if it is incomplete.`;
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
 */
function writeReceived(folders, name, chunks, hook) {
  const [stem, ext] = splitExtension(name);
  for (let n = 1; n <= MAX_NAME_TRIES; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    checkFolder(folders, 'received');
    const target = join(folders.received, candidate);
    if (dirname(target) !== folders.received) throw new Error('unsafe file name'); // unreachable: no separator
    let fd;
    try {
      fd = openSync(target, CREATE_NEW, 0o600);
    } catch (err) {
      let taken = err.code === 'EEXIST';
      try {
        taken ||= Boolean(lstatSync(target));
      } catch {
        // not there: a real failure
      }
      if (taken) continue;
      throw new Error(`could not create received/${candidate} (${err.code || err.message})`);
    }
    hook?.('created', candidate);
    let real;
    try {
      real = realpathSync.native(target);
    } catch (err) {
      const left = removeCreated(fd, target, `received/${candidate}`);
      closeSync(fd);
      throw new Error(`could not check received/${candidate} (${err.code || err.message})${left ? `.${left}` : ''}`);
    }
    if (dirname(real) !== folders.received) {
      // Nothing is written. The empty file, wherever the path led, is removed only if it is still the one created.
      const left = removeCreated(fd, target, `received/${candidate}`);
      closeSync(fd);
      throw new FolderChanged(`${folderChanged('received', 'a file created in it resolved to another folder')}${left}`);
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
      throw new FolderChanged(`${folderChanged('received', 'the file at its name in it is not the file the server created')}${left}`);
    }
    try {
      writeAll(fd, chunks);
    } catch (err) {
      // No partial file is left behind, unless the server can't prove it is the one it created (D16): then it is named.
      const left = removeCreated(fd, target, `received/${candidate}`);
      closeSync(fd);
      throw new Error(`could not write received/${candidate} (${err.code || err.message})${left ? `.${left}` : ''}`);
    }
    closeSync(fd);
    const own = savedUsage(folders);
    own.files++;
    for (const chunk of chunks) own.bytes += chunk.length;
    return candidate;
  }
  return null;
}

/**
 * Whether the structure's size already shows an attachment is over `max` decoded bytes: base64 decodes to 3/4 of its
 * size (taken as at least 90% of that, for line breaks), quoted-printable to at least a third, anything else to its
 * size. A part that isn't clearly over is downloaded and measured.
 */
const clearlyOver = (a, max) =>
  Number.isFinite(a.size) &&
  (a.encoding === 'base64' ? a.size * 0.75 * 0.9 : a.encoding === 'quoted-printable' ? a.size / 3 : a.size) > max;

/** The transfer encoding a part's bytes need decoding from: base64, quoted-printable, or none (7bit, 8bit, binary). */
const decodingOf = (encoding) => {
  const e = typeof encoding === 'string' ? encoding.trim().toLowerCase() : '';
  return e === 'base64' || e === 'quoted-printable' ? e : 'none';
};

/**
 * One attachment's bytes, transfer encoding decoded, text left in its own charset: { chunks, length }. At most
 * max + 1 bytes are downloaded (BODY.PEEK, so nothing is marked read), so a longer one reads as over the limit; the
 * chunks are kept as they came, so the attachment is held in memory once. imapflow decodes by the part's MIME header
 * (BODY[n.MIME]); when that header gives another encoding than the structure (a server that answers it empty would
 * otherwise get the still-encoded bytes saved), nothing is read and EncodingMismatch is thrown. Null when the server
 * returned nothing for the part.
 */
export async function fetchAttachment(client, uid, a, max) {
  const res = await client.download(String(uid), a.part, { uid: true, maxBytes: max + 1, chunkSize: DOWNLOAD_CHUNK, decodeText: false });
  if (!res?.content) return null;
  if (decodingOf(res.meta?.encoding) !== decodingOf(a.encoding)) {
    res.content.destroy();
    throw new EncodingMismatch(
      `the server's header for it gives ${decodingOf(res.meta?.encoding)} as its transfer encoding but its structure ` +
        `gives ${decodingOf(a.encoding)}, so its bytes could not be decoded safely`
    );
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of res.content) {
    chunks.push(chunk);
    length += chunk.length;
  }
  return { chunks, length };
}

/**
 * The names in outbox/ or received/ (its real path, after checkFolder). A read error is reported by its code only, never
 * with the path its message carries (2.1.1, FS6).
 */
function folderNames(folders, sub) {
  checkFolder(folders, sub);
  try {
    return readdirSync(folders[sub]);
  } catch (err) {
    throw new FolderChanged(folderChanged(sub, `it can't be read (${err.code || 'error'})`));
  }
}

/**
 * list_attachments' list for outbox/ or received/: the regular files directly in it (lstat: links, junctions, folders
 * and anything else skipped), newest first, at most MAX_LISTED_FILES. In outbox/ a name that can never be attached
 * (outboxNameProblem: a hidden file, a device name, ...) is left out and counted in skipped (2.1.1, FS9).
 */
export function listFolderFiles(folders, sub) {
  const files = [];
  let skipped = 0;
  for (const name of folderNames(folders, sub)) {
    let st;
    try {
      st = lstatSync(join(folders[sub], name));
    } catch {
      continue; // removed meanwhile
    }
    if (!st.isFile()) continue;
    if (sub === 'outbox' && outboxNameProblem(name)) {
      skipped++;
      continue;
    }
    files.push({ name, size: st.size, modified: st.mtime.toISOString(), time: st.mtimeMs });
  }
  files.sort((a, b) => b.time - a.time || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { total: files.length, skipped, files: files.slice(0, MAX_LISTED_FILES).map(({ time, ...f }) => f) };
}

/** What this process has saved in each received/ since it started, by the folder's real path: several accounts, or servers in one process, may share it. */
const savedHere = new Map();

/** That count for one received/: `{ files, bytes }`, the object itself, which writeReceived counts up. */
function savedUsage(folders) {
  if (!savedHere.has(folders.received)) savedHere.set(folders.received, { files: 0, bytes: 0 });
  return savedHere.get(folders.received);
}

/** What received/ holds now: what others had put there when the call counted it, and what this process has saved. */
function heldNow(folders, others) {
  const own = savedUsage(folders);
  return { files: others.files + own.files, bytes: others.bytes + own.bytes };
}

/** What received/ holds now: its regular files' count and bytes (FS2's quota). */
function receivedUsage(folders) {
  let files = 0;
  let bytes = 0;
  for (const name of folderNames(folders, 'received')) {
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

/** The least a part decodes to, from its structure size (clearlyOver's rule): what a quota check may count before it is fetched. */
export const leastSize = (a) =>
  Number.isFinite(a.size) ? Math.floor(a.encoding === 'base64' ? a.size * 0.75 * 0.9 : a.encoding === 'quoted-printable' ? a.size / 3 : a.size) : 0;

/**
 * download_attachment's result for one attachment: saved_as and size, or refused / failed with the reason. `call`
 * counts the bytes this call saved (call.saved, against call.max) and what received/ holds (call.usage: listed at the
 * call's first attachment, then counted forward, so a call lists the folder once, not twice per attachment). Refused too (2.1.1, FS2): a file that would take
 * received/ past MAX_RECEIVED_BYTES or MAX_RECEIVED_FILES, or this call past its byte cap. A saved file is marked as
 * from the internet (markFromInternet; mark_failed gives the reason when that failed) and, when its
 * extension runs code (riskyName), has risky: true (FS1).
 */
export async function saveAttachment(client, config, folders, uid, a, call) {
  const max = config.maxAttachmentBytes;
  const entry = { index: a.index, ...(a.filename !== undefined ? { filename: shortFilename(a.filename) } : {}) };
  const limit = `the most is ${max} bytes (MAX_ATTACHMENT_BYTES)`;
  const quota = (bytes, usage) => {
    const maxFiles = config.maxReceivedFiles ?? MAX_RECEIVED_FILES;
    if (usage.files >= maxFiles) return `received/ holds ${usage.files} files; the most is ${maxFiles}: remove some first`;
    if (usage.bytes + bytes > config.maxReceivedBytes) {
      return `received/ holds ${usage.bytes} bytes and this is ${bytes > 0 ? `${bytes}` : 'more'}; the most it holds is ${config.maxReceivedBytes} bytes (MAX_RECEIVED_BYTES): remove files from received/ first`;
    }
    if (call.saved + bytes > call.max) return `this call saved ${call.saved} bytes already; one call saves at most ${call.max} bytes: save it in another call (with index)`;
    return null;
  };
  let refusal;
  try {
    // received/ is listed once per call (call.others), then counted forward with every call's own saves.
    // What this process has saved since it started is counted apart, so calls at the same time stay under it together.
    if (!call.others) {
      const held = receivedUsage(folders);
      const own = savedUsage(folders);
      call.others = { files: held.files - own.files, bytes: held.bytes - own.bytes };
    }
    refusal = quota(leastSize(a), heldNow(folders, call.others));
  } catch (err) {
    if (err instanceof FolderChanged) throw err;
    return { ...entry, failed: err.message };
  }
  if (refusal) return { ...entry, refused: refusal };
  if (clearlyOver(a, max)) {
    const size = a.encoding === 'quoted-printable' ? `at least ${Math.ceil(a.size / 3)}` : `about ${decodedSize(a)}`;
    return { ...entry, refused: `it is ${size} bytes; ${limit}` };
  }
  if (!PART_NUMBER.test(a.part)) return { ...entry, failed: `its part number (${a.part}) can't be fetched` };
  let data;
  try {
    data = await fetchAttachment(client, uid, a, max);
  } catch (err) {
    if (err instanceof EncodingMismatch) {
      // Its bytes can't be decoded here, but a base64 part's structure size measures it: over the limit is a refusal.
      if (decodingOf(a.encoding) === 'base64' && decodedSize(a) > max) return { ...entry, refused: `it is about ${decodedSize(a)} bytes; ${limit}` };
      return { ...entry, failed: `not saved: ${err.message}` };
    }
    return { ...entry, failed: `could not be downloaded (${err.message})` };
  }
  if (!data) return { ...entry, failed: 'the server returned no content for it' };
  if (data.length > max) return { ...entry, refused: `it is over ${max} bytes; ${limit}` };
  let saved;
  try {
    // Checked again with the real size, just before the write.
    refusal = quota(data.length, heldNow(folders, call.others));
    if (refusal) return { ...entry, refused: refusal };
    saved = writeReceived(folders, safeFileName(a.filename, a.index, a.content_type), data.chunks, config.receivedHook);
    if (!saved) return { ...entry, failed: `${MAX_NAME_TRIES} files with this name already exist in received/` };
  } catch (err) {
    if (err instanceof FolderChanged) throw err;
    return { ...entry, failed: err.message };
  }
  call.saved += data.length;
  const mark = await markFromInternet(join(folders.received, saved), config.markOptions);
  return {
    ...entry,
    saved_as: `received/${saved}`,
    size: data.length,
    ...(riskyName(saved) ? { risky: true } : {}),
    ...(typeof mark === 'string' ? { mark_failed: mark } : {}),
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
const showName = (name) => {
  const chars = [...name];
  return JSON.stringify(chars.length > 80 ? `${chars.slice(0, 80).join('')}...` : name);
};

/**
 * Why `name` is not a plain file name in outbox/, or null when it is one: a non-empty string of at most 255
 * characters without /, \, :, NUL, control characters or lone surrogates, and without <>"|?* (not file name characters
 * on Windows); not "." or "..", no leading dot, no trailing dot or space (Windows drops those, so the name would open
 * another file), not a Windows device name (CON, NUL, COM1, ... with any extension, also after NFKC).
 */
function outboxNameProblem(name) {
  if (typeof name !== 'string' || name === '') return 'it must be a non-empty file name';
  // A code point is one or two UTF-16 units, so only a string between the cap and twice it needs counting.
  if (name.length > 2 * MAX_OUTBOX_NAME || [...name].length > MAX_OUTBOX_NAME) return `it is longer than ${MAX_OUTBOX_NAME} characters`;
  if (/[/\\]/.test(name)) return 'it has a / or \\: give the bare name, not a path';
  if (name.includes(':')) return 'it has a ":" (a drive or a stream name)';
  if (/[\p{Cc}\p{Cs}]/u.test(name)) return 'it has a control character';
  if (/[<>"|?*]/.test(name)) return 'it has one of <>"|?*';
  if (name === '.' || name === '..') return 'it is not a file name';
  if (name.startsWith('.')) return 'it starts with a dot (hidden files are never attached)';
  if (/[. ]$/.test(name)) return 'it ends with a dot or a space';
  if (RESERVED_NAME.test(name) || RESERVED_NAME.test(name.normalize('NFKC'))) return 'it is a Windows device name';
  return null;
}

/**
 * The attachments argument: undefined when not given (absent or null); otherwise a list of 0 to 10 distinct names,
 * each a plain file name (outboxNameProblem). An error without ATTACHMENT_DIR, so no file is ever looked for.
 */
function parseAttachments(config, args) {
  const value = optionalString(args, 'attachments');
  if (value === undefined) return undefined;
  if (!config.attachmentDir) throw new InputError(ATTACHMENTS_DISABLED);
  if (!Array.isArray(value)) throw new InputError('attachments must be a list of file names in outbox/ (from list_attachments)');
  if (value.length > MAX_ATTACHMENTS) {
    throw new InputError(`attachments takes at most ${MAX_ATTACHMENTS} files (got ${value.length}); nothing was saved or sent`);
  }
  const seen = new Set();
  for (const [i, name] of value.entries()) {
    const problem = outboxNameProblem(name);
    if (problem) {
      const shown = typeof name === 'string' ? showName(name) : `a ${name === null ? 'null' : Array.isArray(name) ? 'list' : typeof name}`;
      throw new InputError(`attachments[${i}] (${shown}) is not a file name in outbox/: ${problem}. Nothing was saved or sent.`);
    }
    if (seen.has(name)) throw new InputError(`attachments names ${showName(name)} twice; nothing was saved or sent`);
    seen.add(name);
  }
  return value;
}

/**
 * The `size` bytes of `fd` (its fstat size, already checked against the limit), read into one buffer from the start,
 * with one byte of room to see the file grow; null when the handle didn't give exactly `size` bytes: a file whose size
 * changes (it grew or was cut after the check) is never attached half-written. A rewrite that keeps the same length
 * during the read is not detected.
 */
function readHandle(fd, size) {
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
 */
function isAccountsFile(config, fst) {
  const same = (id) => id?.ino !== undefined && id.dev === fst.dev && id.ino === fst.ino;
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
 */
function readOutboxFile(config, folders, name, max, why, ids) {
  checkFolder(folders, 'outbox');
  config.outboxHook?.('start', name);
  const path = join(folders.outbox, name);
  if (dirname(path) !== folders.outbox) throw new InputError('unsafe file name'); // unreachable: no separator
  const label = `outbox/${name}`;
  const refuse = (reason) => new InputError(`${label} ${reason}; nothing was saved or sent`);
  const linked = 'is a symbolic link or junction: only a real file in outbox/ can be attached';
  let st;
  try {
    st = lstatSync(path, { bigint: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw refuse('does not exist (see list_attachments)');
    throw refuse(`can't be read (${err.code || err.message})`);
  }
  if (st.isSymbolicLink()) throw refuse(linked);
  if (st.isDirectory()) throw refuse('is a folder: only a file directly in outbox/ can be attached');
  if (!st.isFile()) throw refuse('is not a regular file');
  config.outboxHook?.('checked', name);
  let fd;
  try {
    fd = openSync(path, READ_OUTBOX);
  } catch (err) {
    if (err.code === 'ELOOP') throw refuse(linked);
    if (err.code === 'ENOENT') throw refuse('does not exist (see list_attachments)');
    throw refuse(`can't be opened (${err.code || err.message})`);
  }
  try {
    const fst = fstatSync(fd, { bigint: true });
    if (!fst.isFile()) throw refuse('is not a regular file');
    if (fst.ino === 0n) throw refuse("is on a file system that gives no file ids, so it can't be checked");
    if (fst.dev !== st.dev || fst.ino !== st.ino) throw refuse('changed while it was being checked');
    if (fst.nlink !== 1n) throw refuse(`has ${fst.nlink} hard links: only a file with no other link can be attached`);
    if (isAccountsFile(config, fst)) throw refuse('is the accounts file (IMAP_ACCOUNTS_FILE), which is never attached');
    config.outboxHook?.('resolving', name);
    let real;
    let again;
    try {
      real = realpathSync.native(path);
      again = lstatSync(real, { bigint: true });
    } catch (err) {
      throw refuse(`can't be checked (${err.code || err.message})`);
    }
    if (dirname(real) !== folders.outbox) throw refuse('resolves to a file outside outbox/');
    if (!again.isFile() || again.dev !== fst.dev || again.ino !== fst.ino) throw refuse('changed while it was being checked');
    const filename = basename(real);
    const realProblem = filename === name ? null : outboxNameProblem(filename);
    if (realProblem) throw refuse(`is another name for ${showName(filename)}, which can't be attached: ${realProblem}`);
    const id = `${fst.dev}:${fst.ino}`;
    if (ids.has(id)) {
      throw new InputError(`attachments names one file twice (${showName(ids.get(id))} and ${showName(name)}); nothing was saved or sent`);
    }
    if (fst.size > BigInt(max)) throw refuse(`is ${fst.size} bytes; ${why}`);
    config.outboxHook?.('opened', name);
    const content = readHandle(fd, Number(fst.size));
    if (!content) throw refuse('changed while it was being read (its size is not the one checked)');
    ids.set(id, name);
    return { name, filename, content, size: content.length };
  } finally {
    closeSync(fd);
  }
}

/** An attached file's type, from its name's extension; one a file part can't carry is application/octet-stream. */
function attachmentType(name) {
  const type = String(detectMimeType(name) || '').toLowerCase();
  return MIME_TYPE.test(type) && ATTACHABLE_TYPE.test(type) ? type : 'application/octet-stream';
}

/**
 * The files named in `names`, read from outbox/ in order (readOutboxFile): [{ name, size, attachment }], where
 * attachment is for MailComposer: content is the bytes read (never a path), the filename is the file's real name
 * (its own case, never a short 8.3 name; MailComposer encodes it, RFC 2231), the type comes from its extension, base64.
 * Each file is at most MAX_ATTACHMENT_BYTES and all of them together at most MAX_SEND_BYTES, so no more than that is
 * ever held. Two names for one file (say, differing only in case) are an error before the second is read.
 */
function readAttachments(config, names) {
  const folders = attachmentFolders(config);
  const files = [];
  const ids = new Map();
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
      contentDisposition: 'attachment',
      contentTransferEncoding: 'base64',
    },
  }));
}

/** The attachments argument checked and its files read, before anything is saved or sent; undefined when not given. */
export function outboxAttachments(config, args) {
  const names = parseAttachments(config, args);
  return names === undefined ? undefined : readAttachments(config, names);
}

/**
 * A result's list of the files attached: the name asked for and size in bytes, plus attached_as, the file's real name
 * the message carries, when that differs (a case variant or a short 8.3 name).
 */
export const attachedList = (files) =>
  files.map((f) => ({ name: f.name, ...(f.attachment.filename !== f.name ? { attached_as: f.attachment.filename } : {}), size: f.size }));

/**
 * A stored draft's attachments (mailparser's), for update_draft to keep: the stored bytes, never a file. The filename
 * loses any control character; the type is the one the part declares (mailparser guesses one from the filename for
 * application/octet-stream), with its charset and a calendar file's method, and one that isn't a bare type/subtype becomes application/octet-stream;
 * a Content-ID is kept only as printable characters without <>, so an embedded image stays embedded. MailComposer
 * encodes them.
 */
export function keptAttachments(parsed) {
  return (parsed.attachments || []).map((a) => {
    const declared = a.headers?.get?.('content-type');
    const type = String(declared?.value || a.contentType || '').toLowerCase();
    const charset = declared?.params?.charset;
    const method = calendarMethod(type, declared?.params?.method);
    const filename = typeof a.filename === 'string' ? a.filename.replace(/[\p{Cc}]/gu, '') : '';
    const cid = typeof a.cid === 'string' && /^[\x21-\x3b\x3d\x3f-\x7e]+$/.test(a.cid) ? a.cid : undefined;
    return {
      ...(filename ? { filename } : { filename: false }),
      content: a.content,
      contentType: !MIME_TYPE.test(type)
        ? 'application/octet-stream'
        : type +
          (typeof charset === 'string' && CHARSET.test(charset) ? `; charset=${charset}` : '') +
          (method ? `; method=${method}` : ''),
      contentDisposition: a.contentDisposition === 'inline' ? 'inline' : 'attachment',
      ...(cid ? { cid } : {}),
    };
  });
}
