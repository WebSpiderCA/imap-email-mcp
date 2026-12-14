/**
 * IMAP Email MCP Server: which accounts the environment configures (B21, D34, D41), read before anything else. One way
 * at a time: an accounts file (IMAP_ACCOUNTS_FILE), numbered variables (IMAP_<n>_NAME, IMAP_<n>_HOST, ...) or the
 * single-account variables, which make one account named `default` and are left to config.js as they always were.
 * Each account found here comes back as its settings under their single-account names (an environment of its own),
 * so config.js reads every account with the same code, defaults and checks as the single account. Nothing here reads
 * a password: the file may not hold one, and stored credentials are read only after every account has been checked.
 *
 * @license MIT
 */

import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, posix, resolve as resolvePath, sep as pathSep } from 'node:path';

/**
 * The per-account settings by their single-account names, and each one's type in an accounts file. A "password" is
 * allowed as a variable (IMAP_1_PASSWORD) but never in the file. Every setting config.js reads is here or in
 * SERVER_WIDE_SETTINGS (a test checks it).
 */
export const ACCOUNT_SETTINGS = {
  IMAP_HOST: 'string',
  IMAP_PORT: 'number',
  IMAP_TLS: 'boolean',
  IMAP_USER: 'string',
  IMAP_PASSWORD: 'password',
  IMAP_PASSWORD_CREDENTIAL: 'string',
  IMAP_TLS_REJECT_UNAUTHORIZED: 'boolean',
  IMAP_REQUIRE_TLS: 'boolean',
  IMAP_CONNECTION_TIMEOUT: 'number',
  IMAP_AUTH_TIMEOUT: 'number',
  IMAP_SOCKET_TIMEOUT: 'number',
  SMTP_HOST: 'string',
  SMTP_PORT: 'number',
  SMTP_SECURE: 'boolean',
  SMTP_USER: 'string',
  SMTP_PASSWORD: 'password',
  SMTP_PASSWORD_CREDENTIAL: 'string',
  SMTP_TLS_REJECT_UNAUTHORIZED: 'boolean',
  SMTP_REQUIRE_TLS: 'boolean',
  EMAIL_FROM: 'string',
  ALLOW_SEND: 'boolean',
  ALLOW_PERMANENT_DELETE: 'boolean',
  SMTP_SAVE_SENT: 'string',
  IMAP_DRAFTS_FOLDER: 'string',
  IMAP_SENT_FOLDER: 'string',
  IMAP_TRASH_FOLDER: 'string',
  SIGNATURE_FILE: 'string',
  ATTACHMENT_DIR: 'string',
  MAX_RECEIVED_BYTES: 'number',
  // The listings' ignore list and hide_automated's default (B24): a comma-separated string in the file too.
  IGNORE_SENDERS: 'string',
  HIDE_AUTOMATED: 'boolean',
};

/** The settings that are the server's, not an account's: set once, as plain variables, whichever way accounts are configured. */
export const SERVER_WIDE_SETTINGS = ['MAX_BODY_CHARS', 'MAX_ATTACHMENT_BYTES', 'IMAP_TOOLS', 'IMAP_STATE_DIR', 'IMAP_ACCOUNTS_FILE'];

/** At most 20 accounts, numbered 1 to 20 in the numbered way. */
export const MAX_ACCOUNTS = 20;

/** An accounts file is at most 1 MiB. */
const MAX_ACCOUNTS_FILE_BYTES = 1024 * 1024;

/** An account name: lower case, a letter or digit first, at most 32 characters. */
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Names no account may take: `all` is what B22's read tools take for every account. */
const RESERVED_NAMES = new Set(['all']);

/** The accounts file is opened read-only and never waits on a FIFO (where the platform has O_NONBLOCK). */
const READ_FILE = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK || 0);

/** The numbered variable's part after IMAP_<n>_ for each setting: IMAP_HOST -> HOST, SMTP_HOST -> SMTP_HOST. */
const SUFFIXES = new Map(Object.keys(ACCOUNT_SETTINGS).map((k) => [k.startsWith('IMAP_') ? k.slice(5) : k, k]));

/**
 * A numbered variable: IMAP_, digits, _, the rest (any case here; upper case is required and checked). The rest may be
 * empty, so IMAP_2_ is reported as not an account setting rather than ignored.
 */
const NUMBERED = /^IMAP_(\d+)_(.*)$/i;

const blank = (v) => v === undefined || v === null || String(v).trim() === '';

/** A name or key from the operator's settings, quoted for a message, at most 40 characters. */
const quoted = (s) => JSON.stringify(String(s).length > 40 ? `${String(s).slice(0, 40)}...` : String(s));

/** Up to five variable names, then how many more. */
function someNames(names) {
  const sorted = [...names].sort();
  return sorted.length > 5 ? `${sorted.slice(0, 5).join(', ')} and ${sorted.length - 5} more` : sorted.join(', ');
}

/** What is wrong with an account name, or null. */
function accountNameProblem(name) {
  if (typeof name !== 'string' || !ACCOUNT_NAME.test(name)) {
    return `account name ${quoted(name)} must be 1 to 32 lower-case letters, digits, "_" or "-", starting with a letter or digit`;
  }
  if (RESERVED_NAMES.has(name)) return `account name "${name}" is reserved (it means every account)`;
  return null;
}

/** The setting's numbered variable for account n: IMAP_HOST -> IMAP_<n>_HOST, SMTP_HOST -> IMAP_<n>_SMTP_HOST. */
const numberedName = (n, setting) => `IMAP_${n}_${setting.startsWith('IMAP_') ? setting.slice(5) : setting}`;

/** The hint for a server-wide setting given per account. */
function serverWideHint(setting) {
  return SERVER_WIDE_SETTINGS.includes(setting) ? ` (${setting} is server-wide: set it once, as ${setting})` : '';
}

/**
 * The accounts the environment configures. `file` is IMAP_ACCOUNTS_FILE (config.js reads it). Returns `{ way:
 * 'single' }` when only the single-account variables (or nothing) are set, which config.js reads as today; otherwise
 * `{ way, accounts, problems }`, each account `{ name, label, prefix, env }`: `env` its settings under their
 * single-account names, `label` how a message names it, `prefix` its variables' prefix (numbered only).
 */
export function findAccounts(env, file) {
  const fileSet = !blank(file);
  const numbered = Object.keys(env).filter((k) => NUMBERED.test(k) && !blank(env[k]));
  const single = Object.keys(ACCOUNT_SETTINGS).filter((k) => !blank(env[k]));
  // More than one way set is an error, never an order of precedence (D41): a forgotten variable must not change which
  // mailbox a tool acts on.
  const ways = [
    fileSet && 'IMAP_ACCOUNTS_FILE',
    numbered.length && `numbered account variables (${someNames(numbered)})`,
    single.length && `single-account variables (${someNames(single)})`,
  ].filter(Boolean);
  if (ways.length > 1) {
    return {
      way: 'conflict',
      accounts: [],
      problems: [
        `Accounts are configured more than one way: ${ways.join(' and ')}. Use one: IMAP_ACCOUNTS_FILE, the numbered ` +
          'IMAP_<n>_ variables, or the single-account variables (the server-wide MAX_BODY_CHARS, MAX_ATTACHMENT_BYTES, ' +
          'IMAP_TOOLS and IMAP_STATE_DIR go with any of them)',
      ],
    };
  }
  if (fileSet) return readAccountsFile(String(file).trim());
  if (numbered.length) return numberedAccounts(env, numbered);
  return { way: 'single' };
}

/** IMAP_<n>_NAME and IMAP_<n>_<setting>, n from 1 to 20, each number with a NAME. */
function numberedAccounts(env, keys) {
  const problems = [];
  const byNumber = new Map();
  for (const key of keys) {
    const [, num, rest] = NUMBERED.exec(key);
    if (key !== key.toUpperCase()) {
      problems.push(`${key}: write the numbered account variables in upper case`);
      continue;
    }
    if (!/^(?:[1-9]|1\d|20)$/.test(num)) {
      problems.push(`${key}: accounts are numbered 1 to ${MAX_ACCOUNTS}, without a leading zero`);
      continue;
    }
    const setting = rest === 'NAME' ? 'NAME' : SUFFIXES.get(rest);
    if (!setting) {
      problems.push(`${key} is not an account setting${serverWideHint(rest) || serverWideHint(`IMAP_${rest}`)}`);
      continue;
    }
    if (!byNumber.has(num)) byNumber.set(num, { env: {}, keys: [] });
    const entry = byNumber.get(num);
    if (setting === 'NAME') entry.name = String(env[key]).trim();
    else entry.env[setting] = env[key];
    entry.keys.push(key);
  }
  const accounts = [];
  const numbers = [...byNumber.keys()].sort((a, b) => Number(a) - Number(b));
  const seen = new Map();
  for (const num of numbers) {
    const entry = byNumber.get(num);
    if (entry.name === undefined) {
      problems.push(`IMAP_${num}_NAME is not set, but ${someNames(entry.keys)} ${entry.keys.length > 1 ? 'are' : 'is'}: every numbered account needs a name`);
      continue;
    }
    const nameProblem = accountNameProblem(entry.name);
    if (nameProblem) {
      problems.push(`IMAP_${num}_NAME: ${nameProblem}`);
      continue;
    }
    if (seen.has(entry.name)) {
      problems.push(`IMAP_${seen.get(entry.name)}_NAME and IMAP_${num}_NAME are both "${entry.name}": account names must be unique`);
      continue;
    }
    seen.set(entry.name, num);
    accounts.push({ name: entry.name, label: `account "${entry.name}" (IMAP_${num}_*)`, prefix: `IMAP_${num}_`, env: entry.env });
  }
  return { way: 'numbered', accounts, problems };
}

/** The JSON value's kind for a message: null, array, or its typeof. */
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

const isPlainObject = (v) => kindOf(v) === 'object';

/**
 * The first key that appears twice in one object of a valid JSON text, or null. JSON.parse keeps the last silently,
 * so a second entry for an account (or a second IMAP_HOST in one) would otherwise win without a word.
 */
export function duplicateKey(text) {
  const stack = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const top = stack[stack.length - 1];
      if (expectKey && top) {
        const key = JSON.parse(text.slice(i, j + 1));
        if (top.has(key)) return key;
        top.add(key);
        expectKey = false;
      }
      i = j;
    } else if (c === '{') {
      stack.push(new Set());
      expectKey = true;
    } else if (c === '[') {
      stack.push(null);
      expectKey = false;
    } else if (c === '}' || c === ']') {
      stack.pop();
      expectKey = false;
    } else if (c === ',') {
      expectKey = Boolean(stack[stack.length - 1]);
    } else if (c === ':') {
      expectKey = false;
    }
  }
  return null;
}

/**
 * The file's bytes, read from one handle: a regular file of at most 1 MiB. `id` gets the file's device and file id
 * (bigints), for the attachment check (accountsFileId).
 */
function readSmallFile(path, where, id = {}) {
  let fd;
  try {
    fd = openSync(path, READ_FILE);
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${where} is not a file`);
    const big = fstatSync(fd, { bigint: true });
    Object.assign(id, { dev: big.dev, ino: big.ino });
    if (st.size > MAX_ACCOUNTS_FILE_BYTES) throw new Error(`${where} is ${st.size} bytes; the most is ${MAX_ACCOUNTS_FILE_BYTES} (1 MiB)`);
    const buf = Buffer.alloc(MAX_ACCOUNTS_FILE_BYTES + 1);
    let length = 0;
    while (length < buf.length) {
      const n = readSync(fd, buf, length, buf.length - length, length);
      if (n === 0) break;
      length += n;
    }
    if (length > MAX_ACCOUNTS_FILE_BYTES) throw new Error(`${where} is over ${MAX_ACCOUNTS_FILE_BYTES} bytes (1 MiB), the most`);
    return buf.subarray(0, length);
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`${where} does not exist`);
    if (err.code) throw new Error(`${where} can't be read (${err.code})`);
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * On Linux and macOS, why someone other than this user could change `path`, as OpenSSH checks its own files (2.3
 * audit, AC4 and ST8), or null: its real path, and every folder above it, must be owned by this user or root and not be
 * writable by group or others. A folder above it with the sticky bit (/tmp) may be writable by others when root or this
 * user owns it: no one else can then rename or replace what is in it. `{ problem, at }`, `at` being the folder above it
 * at fault (null for the path itself). When the path as given goes through a symlink, the folders that hold each of its
 * steps count too (2.3 review): whoever may write one could replace the link, or a folder on the way, with their own.
 * Null on Windows, which has no such modes (the README says to check the file's ACL), and for a path that can't be
 * resolved (missing: the caller's own check says so). `options` are for the tests.
 */
export function othersMayWrite(path, { platform = process.platform, uid = process.getuid?.(), realpath = realpathSync.native, stat = statSync } = {}) {
  if (platform === 'win32' || typeof uid !== 'number') return null;
  let real;
  try {
    real = realpath(path);
  } catch {
    return null;
  }
  const checked = new Set();
  // The first problem of `start` and every folder above it (each real path checked once: its folders were too).
  const chain = (start) => {
    for (let p = start; !checked.has(p); p = posix.dirname(p)) {
      checked.add(p);
      const at = p === real ? null : p;
      let st;
      try {
        st = stat(p);
      } catch (err) {
        return { problem: `can't be checked (${err?.code || 'error'})`, at };
      }
      if (st.uid !== 0 && st.uid !== uid) return { problem: 'is owned by another user', at };
      const sticky = at !== null && st.isDirectory() && (st.mode & 0o1000) !== 0;
      if ((st.mode & 0o022) !== 0 && !sticky) return { problem: 'is writable by group or others', at };
      if (posix.dirname(p) === p) return null;
    }
    return null;
  };
  const found = chain(real);
  if (found || real === path) return found;
  for (let step = path; posix.dirname(step) !== step; step = posix.dirname(step)) {
    const holder = posix.dirname(step);
    let p;
    try {
      p = realpath(holder);
    } catch (err) {
      return { problem: `can't be checked (${err?.code || 'error'})`, at: holder };
    }
    const problem = chain(p);
    if (problem) return problem;
  }
  return null;
}

/** The advice after othersMayWrite: what to change. */
export const OWNER_ONLY_ADVICE = 'only your user (or root) may own it and every folder above it, and only the owner may write them (chmod go-w)';

/**
 * IMAP_ACCOUNTS_FILE: an absolute path to UTF-8 JSON, `{ "accounts": { "<name>": { "<setting>": value } } }`, the
 * settings by their single-account names, each of its type (string, number, boolean), no passwords. Every account's
 * settings are checked and turned into the strings the variables would hold, so config.js applies the same defaults
 * and checks. On Linux and macOS the file, and every folder above it, must be writable only by its owner, this user or
 * root (othersMayWrite): it decides which host each stored password is sent to. A problem stops here: the file is all
 * or nothing. `file` is the path, for the check against every ATTACHMENT_DIR (accountsFileProblems), and `fileId` the
 * file's device and file id as read, so it is never attached, even moved into an outbox/ later (attachments.js).
 */
function readAccountsFile(path) {
  const where = `IMAP_ACCOUNTS_FILE "${path}"`;
  const fileId = {};
  const fail = (problem) => ({ way: 'file', file: path, fileId, accounts: [], problems: [problem] });
  if (!isAbsolute(path)) return fail(`${where} must be an absolute path`);
  const writable = othersMayWrite(path);
  if (writable) {
    const what = writable.at ? `: the folder "${writable.at}" above it ${writable.problem}` : ` ${writable.problem}`;
    return fail(`${where}${what}; someone else could point its accounts at their own server: ${OWNER_ONLY_ADVICE}`);
  }
  let text;
  try {
    const data = readSmallFile(path, where, fileId);
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^﻿/, '');
    } catch {
      return fail(`${where} is not UTF-8 text`);
    }
  } catch (err) {
    return fail(err.message);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (err) {
    // Only where: the parser's message may quote the file's text.
    const at = /at position (\d+)(?: \(line (\d+) column (\d+)\))?/.exec(String(err?.message));
    const place = at ? (at[2] ? ` at line ${at[2]} column ${at[3]}` : ` at character ${at[1]}`) : '';
    return fail(`${where} is not valid JSON${place}`);
  }
  const twice = duplicateKey(text);
  if (twice !== null) return fail(`${where}: the key ${quoted(twice)} appears twice in one object`);
  const shape = `${where} must hold { "accounts": { "<name>": { "IMAP_HOST": "...", ... } } }`;
  if (!isPlainObject(json)) return fail(shape);
  const extra = Object.keys(json).filter((k) => k !== 'accounts');
  if (extra.length) return fail(`${where}: unknown key ${quoted(extra[0])} (the file holds only "accounts")`);
  if (!isPlainObject(json.accounts)) return fail(shape);
  const entries = Object.entries(json.accounts);
  if (!entries.length) return fail(`${where} lists no accounts`);
  if (entries.length > MAX_ACCOUNTS) return fail(`${where} lists ${entries.length} accounts; the most is ${MAX_ACCOUNTS}`);
  const problems = [];
  const accounts = [];
  for (const [name, settings] of entries) {
    const nameProblem = accountNameProblem(name);
    if (nameProblem) {
      problems.push(`IMAP_ACCOUNTS_FILE: ${nameProblem}`);
      continue;
    }
    const label = `account "${name}" (IMAP_ACCOUNTS_FILE)`;
    if (!isPlainObject(settings)) {
      problems.push(`${label} must be an object of settings (got ${kindOf(settings)})`);
      continue;
    }
    const accountEnv = {};
    let ok = true;
    for (const [key, value] of Object.entries(settings)) {
      const type = Object.hasOwn(ACCOUNT_SETTINGS, key) ? ACCOUNT_SETTINGS[key] : null;
      let problem = null;
      if (type === 'password') {
        problem = `${key} is not allowed in the file (no passwords in it): set ${key}_CREDENTIAL to a stored credential's name`;
      } else if (!type) {
        problem = `unknown setting ${quoted(key)}${serverWideHint(key)}`;
      } else if (kindOf(value) !== type) {
        problem = `${key} must be a ${type} (got ${kindOf(value)})`;
      } else if (type === 'number' && !Number.isSafeInteger(value)) {
        // JSON reads 1e21 as a number; as text ("1e+21") it would pass config.js's positive-whole-number check. Only a
        // value too large is told the limit; a negative or fractional one (-1e21, -1.5) is told what config.js says.
        const limit = value > Number.MAX_SAFE_INTEGER ? ` of at most ${Number.MAX_SAFE_INTEGER}` : '';
        problem = `${key} must be a positive whole number${limit} (got ${quoted(value)})`;
      }
      if (problem) {
        problems.push(`${label}: ${problem}`);
        ok = false;
        continue;
      }
      accountEnv[key] = String(value);
    }
    if (ok) accounts.push({ name, label, prefix: null, env: accountEnv });
  }
  return { way: 'file', file: path, fileId, accounts: problems.length ? [] : accounts, problems };
}

/**
 * Every setting's single-account name in a message, longest first so IMAP_PASSWORD never matches inside
 * IMAP_PASSWORD_CREDENTIAL; a quoted value ("...", JSON-escaped) is matched whole first, so a setting name inside the
 * operator's value is left as written.
 */
const SETTING_NAMES = new RegExp(
  `"(?:[^"\\\\]|\\\\.)*"|\\b(${Object.keys(ACCOUNT_SETTINGS).sort((a, b) => b.length - a.length).join('|')})\\b`,
  'g'
);

/**
 * A problem with one account, as startup prints it: its label first, and in the numbered way each setting named by
 * that account's variable (IMAP_HOST -> IMAP_2_HOST). The single account's problems are unchanged.
 */
export function accountProblem(account, message) {
  if (!account.label) return message;
  const n = account.prefix ? account.prefix.slice(5, -1) : null;
  return `${account.label}: ${n ? message.replace(SETTING_NAMES, (match, setting) => (setting ? numberedName(n, setting) : match)) : message}`;
}

/** The path as compared: resolved, without a trailing separator, and without case where the file system ignores it. */
function comparable(path) {
  const p = resolvePath(path);
  return process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p;
}

/** The forms a folder is compared in: as written (resolved) and, when it exists, its real path. */
function forms(dir) {
  const out = [comparable(dir)];
  try {
    out.push(comparable(realpathSync.native(dir)));
  } catch {
    // Missing: the account's own check reports it.
  }
  return out;
}

const within = (p, root) => p === root || p.startsWith(root.endsWith(pathSep) ? root : root + pathSep);

/**
 * IMAP_ACCOUNTS_FILE inside an account's ATTACHMENT_DIR (2.3 audit, AC3): a file there could be attached from outbox/
 * and mailed out with every account's hosts, users, credential names and switches, so startup refuses it, as it
 * refuses a SIGNATURE_FILE there. Compared as written and by real path, as crossAccountProblems compares the folders.
 */
export function accountsFileProblems(file, accounts) {
  if (!file || !isAbsolute(file)) return [];
  const own = forms(file);
  return accounts
    .filter((a) => a.attachmentDir && isAbsolute(a.attachmentDir))
    .filter((a) => forms(a.attachmentDir).some((dir) => own.some((f) => within(f, dir))))
    .map(
      (a) =>
        `IMAP_ACCOUNTS_FILE "${file}" is inside ${a.label}'s ATTACHMENT_DIR "${a.attachmentDir}": keep it outside every ` +
        'attachment folder, since a file there can be attached and mailed out'
    );
}

/**
 * The check between accounts (B21): no two accounts share or nest an ATTACHMENT_DIR (each outbox/ and received/
 * belongs to one account). A SIGNATURE_FILE inside another account's ATTACHMENT_DIR is the account's own problem
 * (readSignature, given every other account's folder).
 */
export function crossAccountProblems(accounts) {
  const problems = [];
  const withDir = accounts.filter((a) => a.attachmentDir && isAbsolute(a.attachmentDir));
  for (let i = 0; i < withDir.length; i++) {
    for (let j = i + 1; j < withDir.length; j++) {
      const [a, b] = [withDir[i], withDir[j]];
      const fa = forms(a.attachmentDir);
      const fb = forms(b.attachmentDir);
      if (fa.some((x) => fb.some((y) => within(x, y) || within(y, x)))) {
        problems.push(
          `${a.label} and ${b.label}: ATTACHMENT_DIR "${a.attachmentDir}" and "${b.attachmentDir}" are the same folder ` +
            'or one is inside the other: give each account a folder of its own'
        );
      }
    }
  }
  return problems;
}
