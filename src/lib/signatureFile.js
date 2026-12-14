/**
 * IMAP Email MCP Server: SIGNATURE_FILE, read from one handle: at startup to check it, and for every message composed.
 *
 * @license MIT
 */

import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, sep as pathSep } from 'node:path';

/** The largest SIGNATURE_FILE: 10 KB (10,240 bytes). */
const MAX_SIGNATURE_BYTES = 10 * 1024;

/** SIGNATURE_FILE is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_SIGNATURE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/**
 * The signature from SIGNATURE_FILE, read now (every compose reads it, so edits apply without a restart): UTF-8,
 * a leading BOM dropped, line breaks as \n, trailing line breaks trimmed. Null when SIGNATURE_FILE is unset or the
 * file is empty. A file that is missing, unreadable, not UTF-8 or over 10 KB is an error naming SIGNATURE_FILE.
 * The path is the operator's; no tool argument or email content ever chooses it. It must be absolute (CR7) and not
 * inside ATTACHMENT_DIR (FS10: a downloaded attachment must never become the signature). The file is opened once and
 * checked and read from that handle (FS5): a file swapped in after the check is never read, at most 10 KB + 1 byte
 * is read, and a FIFO never blocks. showPath: the error names the path (startup, for the operator); a tool result's
 * error names only SIGNATURE_FILE (FS6).
 */
export function readSignature(config, { showPath = false } = {}) {
  const file = config.signatureFile;
  if (!file) return null;
  const name = showPath ? `SIGNATURE_FILE "${file}"` : 'SIGNATURE_FILE';
  if (!isAbsolute(file)) throw new Error(`${name} must be an absolute path`);
  const tooBig = (bytes) => new Error(`${name} is ${bytes} bytes; the most is ${MAX_SIGNATURE_BYTES} (10 KB)`);
  let data;
  let fd;
  try {
    fd = openSync(file, READ_SIGNATURE);
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${name} is not a file`);
    if (st.size > MAX_SIGNATURE_BYTES) throw tooBig(st.size);
    const buf = Buffer.alloc(MAX_SIGNATURE_BYTES + 1);
    let length = 0;
    while (length < buf.length) {
      const n = readSync(fd, buf, length, buf.length - length, length);
      if (n === 0) break;
      length += n;
    }
    // It may have grown between the fstat and the read: one byte more than the cap is enough to know.
    if (length > MAX_SIGNATURE_BYTES) throw new Error(`${name} is over ${MAX_SIGNATURE_BYTES} bytes; the most is ${MAX_SIGNATURE_BYTES} (10 KB)`);
    data = buf.subarray(0, length);
    if (config.attachmentDir && signatureInAttachmentDir(file, config.attachmentDir)) {
      throw new Error(`${name} is inside ATTACHMENT_DIR; keep the signature outside the attachment folder`);
    }
    // With several accounts, no other account's ATTACHMENT_DIR either (B21): the server-wide list of every one's.
    if ((config.otherAttachmentDirs || []).some((dir) => signatureInAttachmentDir(file, dir))) {
      throw new Error(`${name} is inside another account's ATTACHMENT_DIR; keep the signature outside every attachment folder`);
    }
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`${name} does not exist`);
    if (err.code) throw new Error(`${name} can't be read (${err.code})`);
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error(`${name} is not UTF-8 text`);
  }
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return text || null;
}

/**
 * Whether the signature file's real path is ATTACHMENT_DIR's real path or inside it (any depth: outbox/, received/
 * or another folder there). An ATTACHMENT_DIR that can't be resolved (missing: validateConfig reports it) holds
 * nothing.
 */
export function signatureInAttachmentDir(file, dir) {
  let root;
  try {
    root = realpathSync.native(dir);
  } catch {
    return false;
  }
  // Windows paths are case-insensitive; realpath gives each its real case, but they are compared without case there.
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const r = fold(root);
  const p = fold(realpathSync.native(file));
  return p === r || p.startsWith(r.endsWith(pathSep) ? r : r + pathSep);
}
