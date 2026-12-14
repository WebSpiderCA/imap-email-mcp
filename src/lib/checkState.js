/**
 * IMAP Email MCP Server: the state of "new mail since the last check" (B23, D33, D41). IMAP_STATE_DIR's state.json
 * holds, per account and folder, the folder's UIDVALIDITY and the highest UID marked checked. It is read on every call
 * that uses it and written only by mark_checked: re-read, merged (the stored UID never moves backward), written to a
 * temporary file in the same folder, fsynced, and renamed over state.json, so a reader never sees half a file. It holds
 * no password, no message content, no subject and no address. A corrupt file is reported and treated as empty, never
 * trusted in part; a mark keeps it as state.json.corrupt-<time> and writes a fresh one. Nothing is stored on the mail
 * server.
 *
 * @license MIT
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ACCOUNT_NAME, duplicateKey, MAX_ACCOUNTS, othersMayWrite, OWNER_ONLY_ADVICE } from './accounts.js';
import { InputError } from './errors.js';

/** The setting, as every message about the state names it (never the path). */
export const STATE_VAR = 'IMAP_STATE_DIR';

/** The file in IMAP_STATE_DIR. */
export const STATE_FILE = 'state.json';

/** The file's format. */
export const STATE_VERSION = 1;

/** state.json is at most 1 MiB: a larger one is corrupt, and a mark that would make it larger is refused. */
export const MAX_STATE_BYTES = 1024 * 1024;

/** The most folders kept per account. */
export const MAX_STATE_FOLDERS = 500;

/** A folder name in the file: what parseFolder takes (no line break or NUL), at most this long. */
const MAX_FOLDER_NAME = 1000;

/** Whether `folder` can be a folder key in the file: the reader and the writer apply the same rule. */
const isFolderKey = (folder) => typeof folder === 'string' && folder.length > 0 && folder.length <= MAX_FOLDER_NAME && !/[\r\n\0]/.test(folder);

/** Whether `v` can be a folder's uidvalidity, and `n` its last_uid, in the file: the reader and the writer apply these too. */
const isUidValidity = (v) => typeof v === 'string' && /^\d{1,20}$/.test(v);

const isLastUid = (n) => Number.isSafeInteger(n) && n >= 0;

/** The highest UID IMAP has: a mark never stores more. */
const MAX_UID = 4294967295;

/** The file is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_FILE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/**
 * Why IMAP_STATE_DIR can't be used, for startup, or null. It need not exist yet: the first mark creates it, owner-only.
 * On Linux and macOS one that exists must be writable only by its owner, this user or root, as must every folder above
 * it (othersMayWrite; 2.3 audit, ST8): anyone else who could write it could rename a valid state.json with high marks
 * over it and silence new_only without a warning.
 */
export function stateDirProblem(dir, options) {
  if (!isAbsolute(dir)) return `${STATE_VAR} must be an absolute path`;
  let st;
  try {
    st = statSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return `${STATE_VAR} can't be checked (${err.code || 'error'})`;
  }
  if (!st.isDirectory()) return `${STATE_VAR} exists and is not a directory`;
  const writable = othersMayWrite(dir, options);
  if (!writable) return null;
  return `${STATE_VAR}${writable.at ? ': a folder above it' : ''} ${writable.problem}; ${OWNER_ONLY_ADVICE}`;
}

/**
 * Which mailbox an account's entry is for: the first 16 hex characters of SHA-256 over its IMAP host (any case),
 * port and user. An account pointed at another mailbox under the same name never uses the old numbers.
 */
export function serverId(config) {
  const parts = [String(config.imap.host ?? '').toLowerCase(), Number(config.imap.port), String(config.imap.user ?? '')];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

const isPlainObject = (v) => kindOf(v) === 'object';

/** The keys of `obj` that are not `allowed`. */
const extraKeys = (obj, allowed) => Object.keys(obj).filter((k) => !allowed.includes(k));

/**
 * The file's text as state, or `{ problem }`: what makes it corrupt, naming no path and quoting nothing of it. The
 * maps are Maps, so an account or folder named `__proto__` is only a key.
 */
function parseState(text) {
  const bad = (problem) => ({ problem });
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return bad('is not valid JSON');
  }
  if (duplicateKey(text) !== null) return bad('has a key twice in one object');
  if (!isPlainObject(json)) return bad('is not a JSON object');
  if (extraKeys(json, ['version', 'accounts']).length) return bad('has a key other than version and accounts');
  if (json.version !== STATE_VERSION) return bad(`is not version ${STATE_VERSION}`);
  if (!isPlainObject(json.accounts)) return bad('has no accounts object');
  const names = Object.keys(json.accounts);
  if (names.length > MAX_ACCOUNTS) return bad(`has more than ${MAX_ACCOUNTS} accounts`);
  const accounts = new Map();
  for (const name of names) {
    const entry = json.accounts[name];
    if (!ACCOUNT_NAME.test(name)) return bad('has an account key that is not an account name');
    if (!isPlainObject(entry)) return bad("has an account that isn't an object");
    if (extraKeys(entry, ['server', 'folders']).length) return bad('has an account key other than server and folders');
    if (typeof entry.server !== 'string' || !/^[0-9a-f]{16}$/.test(entry.server)) return bad("has an account's server that isn't 16 hex characters");
    if (!isPlainObject(entry.folders)) return bad("has an account's folders that isn't an object");
    const folderNames = Object.keys(entry.folders);
    if (folderNames.length > MAX_STATE_FOLDERS) return bad(`has more than ${MAX_STATE_FOLDERS} folders in an account`);
    const folders = new Map();
    for (const folder of folderNames) {
      const f = entry.folders[folder];
      if (!isFolderKey(folder)) return bad('has a folder key that is not a folder name');
      if (!isPlainObject(f)) return bad("has a folder entry that isn't an object");
      if (extraKeys(f, ['uidvalidity', 'last_uid', 'checked_at']).length) return bad('has a folder key other than uidvalidity, last_uid and checked_at');
      if (!isUidValidity(f.uidvalidity)) return bad("has a folder's uidvalidity that isn't a string of digits");
      if (!isLastUid(f.last_uid)) return bad("has a folder's last_uid that isn't a whole number");
      if (typeof f.checked_at !== 'string' || f.checked_at.length > 64 || Number.isNaN(Date.parse(f.checked_at))) {
        return bad("has a folder's checked_at that isn't a date");
      }
      folders.set(folder, { uidvalidity: f.uidvalidity, last_uid: f.last_uid, checked_at: f.checked_at });
    }
    accounts.set(name, { server: entry.server, folders });
  }
  return { accounts };
}

/**
 * The stored state: `{ accounts }` (a Map of account name to `{ server, folders }`, folders a Map of folder to `{
 * uidvalidity, last_uid, checked_at }`), and `warning` when the file is corrupt (then accounts is empty). A missing
 * file (or folder) is empty state. A file that can't be opened otherwise, or isn't a file, fails the call.
 */
export function readState(dir) {
  const path = join(dir, STATE_FILE);
  let fd;
  try {
    fd = openSync(path, READ_FILE);
  } catch (err) {
    // Missing, or a part of the path isn't a folder (POSIX says ENOTDIR where Windows says ENOENT): no state yet; a
    // mark then fails to make the folder and says nothing was marked.
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { accounts: new Map() };
    throw new Error(`${STATE_VAR}: ${STATE_FILE} can't be read (${err.code || 'error'})`);
  }
  let data;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${STATE_VAR}: ${STATE_FILE} is not a file`);
    const buf = Buffer.alloc(MAX_STATE_BYTES + 1);
    let length = 0;
    while (length < buf.length) {
      const n = readSync(fd, buf, length, buf.length - length, length);
      if (n === 0) break;
      length += n;
    }
    data = buf.subarray(0, length);
  } catch (err) {
    if (err.code) throw new Error(`${STATE_VAR}: ${STATE_FILE} can't be read (${err.code})`);
    throw err;
  } finally {
    closeSync(fd);
  }
  const corrupt = (problem) => ({
    accounts: new Map(),
    warning:
      `${STATE_VAR}: ${STATE_FILE} ${problem}, so it was treated as empty (every folder as a first check); the next ` +
      `mark_checked keeps it as ${STATE_FILE}.corrupt-<time> and writes a fresh one`,
  });
  if (data.length > MAX_STATE_BYTES) return corrupt(`is over ${MAX_STATE_BYTES} bytes (1 MiB)`);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return corrupt('is not UTF-8 text');
  }
  const parsed = parseState(text);
  return parsed.problem ? corrupt(parsed.problem) : parsed;
}

/** The state as the file holds it: objects without a prototype, so `__proto__` is written as a key like any other. */
function serialize(accounts) {
  const out = Object.create(null);
  for (const [name, entry] of accounts) {
    const folders = Object.create(null);
    for (const [folder, f] of entry.folders) folders[folder] = { uidvalidity: f.uidvalidity, last_uid: f.last_uid, checked_at: f.checked_at };
    out[name] = { server: entry.server, folders };
  }
  return `${JSON.stringify({ version: STATE_VERSION, accounts: out }, null, 2)}\n`;
}

/**
 * A corrupt state.json kept beside it as state.json.corrupt-<ISO time, colons replaced>, never deleted or overwritten.
 * The name is claimed first by creating it exclusively (a taken one gets -1, -2, …), so another process keeping its
 * own copy at the same moment can't take the same name; the file is then renamed over its own empty claim.
 */
function keepCorrupt(dir, now) {
  const base = join(dir, `${STATE_FILE}.corrupt-${now.toISOString().replace(/:/g, '-')}`);
  let target = base;
  for (let n = 1; ; n++) {
    try {
      closeSync(openSync(target, 'wx', 0o600));
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      target = `${base}-${n}`;
    }
  }
  try {
    renameSync(join(dir, STATE_FILE), target);
  } catch (err) {
    try {
      unlinkSync(target);
    } catch {
      // Already gone.
    }
    throw err;
  }
}

/** `text` written to a temporary file in `dir` (owner-only), fsynced, then renamed over state.json. */
function writeAtomically(dir, text) {
  const tmp = join(dir, `${STATE_FILE}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
  const data = Buffer.from(text, 'utf8');
  let fd;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    let written = 0;
    while (written < data.length) written += writeSync(fd, data, written, data.length - written);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, join(dir, STATE_FILE));
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      // Not made, or already renamed.
    }
    throw err;
  }
}

/**
 * mark_checked: this account's entry for `folder` set to `uid` under `uidvalidity`, and the UID stored returned. The
 * file is re-read first and merged: for the same server and UIDVALIDITY the larger UID is kept, so the stored UID
 * never moves backward, and every other entry (accounts no longer configured too) is kept as it is. An entry for
 * another server is replaced whole. Refused, nothing written, past MAX_ACCOUNTS accounts, MAX_STATE_FOLDERS folders or
 * MAX_STATE_BYTES; a file or folder that can't be written fails naming IMAP_STATE_DIR, saying nothing was marked.
 */
export function markChecked(dir, { account, server, folder, uidvalidity, uid, now = new Date() }) {
  const failed = (err) =>
    new Error(`${STATE_VAR}: the state could not be written (${err?.code || err?.message || 'error'}), so nothing was marked checked`);
  // The server names the folder (box.path): one the reader would reject is refused here, before anything is made, so
  // a mark never writes a file the next read calls corrupt.
  if (!isFolderKey(folder)) {
    throw new InputError(
      `${STATE_VAR} can't store this folder's name (at most ${MAX_FOLDER_NAME} characters, no line break or NUL), so nothing was marked checked`
    );
  }
  // The UID and UIDVALIDITY come from the server's answers too: one the reader would reject (a FETCH row without a
  // UID makes NaN, written as null) is refused the same way, so one account's server can never make the file
  // corrupt, and so empty, for every account (2.3 audit, ST2).
  if (!isLastUid(uid) || uid > MAX_UID || !isUidValidity(uidvalidity)) {
    throw new InputError(
      `${STATE_VAR} can't store what the server gave for this folder (a UID that isn't a whole number from 0 to ${MAX_UID}, or a ` +
        'UIDVALIDITY that isn\'t one of up to 20 digits), so nothing was marked checked'
    );
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw failed(err);
  }
  const current = readState(dir);
  const accounts = current.accounts;
  let entry = accounts.get(account);
  if (!entry || entry.server !== server) {
    if (!entry && accounts.size >= MAX_ACCOUNTS) {
      throw new InputError(`${STATE_VAR} holds ${MAX_ACCOUNTS} accounts, the most, so account "${account}" was not marked checked`);
    }
    entry = { server, folders: new Map() };
  }
  const old = entry.folders.get(folder);
  if (!old && entry.folders.size >= MAX_STATE_FOLDERS) {
    throw new InputError(
      `${STATE_VAR} holds ${MAX_STATE_FOLDERS} folders for account "${account}", the most, so this folder was not marked checked`
    );
  }
  const lastUid = old && old.uidvalidity === uidvalidity ? Math.max(old.last_uid, uid) : uid;
  entry.folders.set(folder, { uidvalidity, last_uid: lastUid, checked_at: now.toISOString() });
  accounts.set(account, entry);
  const text = serialize(accounts);
  if (Buffer.byteLength(text) > MAX_STATE_BYTES) {
    throw new InputError(`${STATE_VAR}: the state would pass ${MAX_STATE_BYTES} bytes (1 MiB), so nothing was marked checked`);
  }
  try {
    if (current.warning) keepCorrupt(dir, now);
    writeAtomically(dir, text);
  } catch (err) {
    throw failed(err);
  }
  return lastUid;
}
