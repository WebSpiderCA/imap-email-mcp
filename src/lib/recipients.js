/**
 * IMAP Email MCP Server: the to, cc and bcc that a call gives, read whole or refused, and the sender's address. nodemailer leaves out what it can't read, without a word, so every address in the caller's text is checked to be
 * one that it read.
 *
 * @license MIT
 */

import addressparser from 'nodemailer/lib/addressparser';

import { InputError } from './errors.js';
import { formatAddresses, shortText } from './format.js';
import { textArg } from './validation.js';

/** What ends a line in the caller's text. An address each on its own line is a list, as with commas. */
const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/;

/** A quoted string, also one that isn't closed: matched to the end, so that a long run of quotes is read only once. */
const QUOTED = /"(?:[^"\\]|\\.)*(?:"|\\?$)/gs;

/** What stands before a quoted name: the start of an entry. */
const ENTRY_START = /(?:^|[,;:])$/;

/** What follows a quoted name: its address, or the colon of a group. */
const AFTER_NAME = /\s*[<:]/y;

/** A quoted string inside a name, as in `Ann "ann@x.com" Lee <ann@x.com>`: closed, and without list syntax or a `<`. */
const NAME_PART = /^"[^<>,;:]*"$/;

/** What follows it: more words of the name, none with an "@", and the address. */
const REST_OF_NAME = /\s*(?:[^\s<>(),;:"@]+\s+)*</y;

/** A domain: a name, or an address in brackets that are closed. */
const DOMAIN_TEXT = String.raw`(?:\[[^\s\p{Cc}[\]\\]+\]|[^\s\p{Cc}<>()[\]"',;:@\\]+)`;

/** An address without quotes: one "@", and no white space, control character or list syntax. */
const PLAIN_ADDRESS = new RegExp(String.raw`^[^\s\p{Cc}<>()[\]",;:@\\]+@${DOMAIN_TEXT}$`, 'u');

/** An address with a quoted local part. */
const QUOTED_ADDRESS = new RegExp(String.raw`^"(?:[^"\\]|\\.)*"@${DOMAIN_TEXT}$`, 'su');

/** What follows a quoted local part. */
const DOMAIN = /@[^\s<>(),;"]+/y;

/** A run of text without white space or list syntax. A colon is list syntax too, but not in an address's [IPv6:...]. */
const WORD = /[^\s<>(),;"]+/g;

/** The most characters (code points) of an entry that a refusal quotes. */
const MAX_QUOTED_ENTRY = 200;

/**
 * The error for a recipient that can't be read.
 *
 * @param field The argument.
 * @param entry The entry, as the caller wrote it.
 * @return The InputError, for the caller to throw.
 */
const unreadable = (field, entry) =>
  new InputError(
    `${field}: ${JSON.stringify(shortText(entry, MAX_QUOTED_ENTRY))} can't be read as a recipient, so nothing was saved ` +
      'or sent. Separate addresses with commas, or give each its own line; put a name that holds an address in double quotes.'
  );

/** A word and the address in `<...>` after it. The lookbehind starts it at the word's first character only. */
const NAMED = /(?<![^\s<>(),;"])([^\s<>(),;"]+)(?=\s*<\s*([^\s<>]+)\s*>)/g;

/** An address as nodemailer means it, to compare: `"ann"@x.com` is `ann@x.com`, and `"a\ b"@x.com` is `"a b"@x.com`. */
const unquoted = (address) =>
  address.replace(/^"((?:[^"\\]|\\.)*)"(?=@)/s, (_match, local) => local.replace(/\\(.)/gs, '$1'));

/**
 * What looks like an address in a text, wherever it stands outside a quoted name, which goes from the start of an entry to
 * its `<` or a group's `:`, or is a part of a name (NAME_PART). Any other quote, such as one that isn't closed, can hide a recipient from the parser, so its
 * text is searched too.
 *
 * @param text A line of the caller's recipients.
 * @return `quoted`: the addresses with a quoted local part. `words`: every other word with an "@" inside it; not a name that repeats its own address in other letters, as in `Ann@X.com <ann@x.com>`.
 */
function findAddresses(text) {
  const quoted = [];
  const rest = text
    .replace(QUOTED, (string, offset) => {
      DOMAIN.lastIndex = AFTER_NAME.lastIndex = REST_OF_NAME.lastIndex = offset + string.length;
      const domain = DOMAIN.exec(text)?.[0];
      if (domain) quoted.push(string + domain);
      const isName =
        (AFTER_NAME.test(text) && ENTRY_START.test(text.slice(0, offset).trimEnd().slice(-1))) ||
        (/^\s?$/.test(text.charAt(offset - 1)) && NAME_PART.test(string) && REST_OF_NAME.test(text));
      return domain || isName ? ' ' : string;
    })
    .replace(NAMED, (word, _word, address) =>
      word.replace(/^'|'$/g, '').toLowerCase() === address.toLowerCase() ? ' ' : word
    );
  const words = [...rest.matchAll(WORD)]
    .flatMap(([word]) => {
      const literal = word.indexOf('@[');
      return literal === -1 ? word.split(':') : [word.slice(word.lastIndexOf(':', literal) + 1)];
    })
    .filter((word) => /.@./.test(word));
  return { quoted, words };
}

/** An empty group as header text. formatAddresses writes a name with an `@` as such a group already. */
export function emptyGroup(name) {
  const text = formatAddresses([{ name }]) ?? '';
  return `${text.replace(/:;$/, '')}:;`;
}

/**
 * Whether nodemailer read an address that the text has. With quotes out of place it joins pieces of a list into one local
 * part, which it quotes, or takes a quoted string for the whole address.
 *
 * @param address The address, as nodemailer read it.
 * @param quoted The text's addresses with a quoted local part, as `unquoted` gives them.
 * @return True when it is one local part and one domain, and one with quotes is among `quoted`.
 */
const isWhole = (address, quoted) =>
  PLAIN_ADDRESS.test(address) || (QUOTED_ADDRESS.test(address) && quoted.has(unquoted(address)));

/** What may stand before a quoted string whose quotes are in place, and after it; "@" follows a quoted local part. */
const BEFORE_QUOTED = /^[\s<>(),;:."]?$/;
const AFTER_QUOTED = /^[\s<>(),;:.@"]?$/;

/** An address to name in an error, more or less: white space may stand around its "@". The bound keeps the search short. */
const SOME_ADDRESS = /(?:"[^"]{1,64}"|[^\s<>(),;:"@]{1,64})\s{0,9}@\s{0,9}[^\s<>(),;:"@]+/g;

/** How many "@" a text has. */
const countAts = (text) => text.split('@').length - 1;

/**
 * Find the end of a quoted string or a comment.
 *
 * @param text The text it is in.
 * @param start Where its opening character stands.
 * @return The index after its last character; -1 when it isn't closed.
 */
function closedAt(text, start) {
  const isComment = text.charAt(start) === '(';
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '\\') i++;
    else if (isComment && char === '(') depth++;
    else if (char === (isComment ? ')' : '"') && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Count the recipients in a header whose quotes and comments are all in place (RFC 5322).
 *
 * @param value The header's value, or a line of recipients.
 * @return How many entries have an "@" outside quoted strings and comments, so `ann@x.com <ann@x.com>` is one; null when a
 *   quote stands inside a word, as in `5" pipes`, when a quote or a comment isn't closed, or for a stray `)` or backslash.
 */
function countRecipients(value) {
  let count = 0;
  let hasAt = false; // whether the entry has an "@" already
  for (let i = 0; i < value.length; ) {
    const char = value.charAt(i);
    if (char === '"' || char === '(') {
      const end = closedAt(value, i);
      if (end === -1) return null;
      if (char === '"' && !(BEFORE_QUOTED.test(value.charAt(i - 1)) && AFTER_QUOTED.test(value.charAt(end)))) return null;
      i = end;
      continue;
    }
    // Neither has a place here, and programs differ in what they make of it.
    if (char === '\\' || char === ')') return null;
    if (char === '@' && !hasAt) count++;
    if (char === '@') hasAt = true;
    else if (char === ',' || char === ';') hasAt = false;
    i++;
  }
  return count;
}

/**
 * A recipient that the text has and the parser didn't read: a quote out of place hides it in the name of the next, as in
 * `5" pipes <ann@x.com>, 6" pipes <bob@x.com>`, which is Bob alone. Only the numbers are compared, so it doesn't matter how
 * it is written. In a text with a quote out of place every "@" counts, also one in a name or a comment: what is a name
 * there is a guess.
 *
 * @param values The field's headers as the message has them, or a line of the caller's recipients.
 * @param read What the parser read from them, a group's members in its place.
 * @return The address, or the whole text when it can't be told which one; undefined when none is hidden, and for a text
 *   without a quote.
 */
export function hiddenRecipient(values, read) {
  const text = values.join(', ');
  if (!text.includes('"')) return undefined;
  const counts = values.map(countRecipients);
  const isHidden = counts.includes(null)
    ? countAts(text) > countAts(read.map((r) => r.address).join()) || read.some((r) => r.name.includes('@'))
    : counts.reduce((sum, count) => sum + count, 0) > read.filter((r) => r.address.includes('@')).length;
  if (!isHidden) return undefined;
  const addresses = new Set(read.map((r) => unquoted(r.address)));
  return text.match(SOME_ADDRESS)?.find((address) => !addresses.has(unquoted(address))) ?? text;
}

/**
 * An address that a line has and a reading of it lacks: two addresses without a comma between them are read as one, or as
 * none.
 *
 * @param line One line of the caller's recipients.
 * @param read What the parser made of it: its recipients' addresses, each through `unquoted`.
 * @return The address as it stands in the line, outside a quoted name (findAddresses); undefined when none is lacking.
 */
function lostAddress(line, read) {
  const { quoted, words } = findAddresses(line);
  return (
    quoted.find((text) => !read.has(unquoted(text))) ??
    words.find(
      (text) => !(read.has(text) || read.has(text.replace(/^'|'$/g, ''))) || text.indexOf('@') !== text.lastIndexOf('@')
    )
  );
}

/**
 * The recipients in one line, in order, a group's members in its place.
 *
 * @param field The argument, for the error.
 * @param line The text up to a line break.
 * @return The recipients. Throws InputError for an entry without an address, for a group with neither a name nor
 *   anyone in it, and for an address in the line, outside the
 *   quoted strings, that isn't one of them: two addresses without a comma between them are read as one, or as none.
 */
function parseLine(field, line) {
  const out = [];
  const { quoted } = findAddresses(line);
  const quotedLocals = new Set(quoted.map(unquoted));
  for (const entry of addressparser(line)) {
    if (entry.group && !entry.group.length) {
      if (!entry.name) throw unreadable(field, line.trim());
      out.push(emptyGroup(entry.name));
    }
    // nodemailer flattens a group in a group, so a group's members are never groups.
    for (const { name, address } of entry.group ?? [entry]) {
      if (!isWhole(address, quotedLocals)) throw unreadable(field, name || line.trim());
      out.push({ name, address });
    }
  }
  const read = new Set(flatRecipients(out).map((r) => unquoted(r.address)));
  const lost = lostAddress(line, read) ?? hiddenRecipient([line], flatRecipients(out));
  if (lost !== undefined) throw unreadable(field, lost);
  return out;
}

/**
 * A call's to, cc or bcc. A line break separates as a comma does.
 *
 * @param args The call's arguments (untrusted).
 * @param field The argument to read.
 * @return The recipients, every one in the text; [] when it is blank; undefined when it isn't given. Throws InputError
 *   when it isn't text, when an entry can't be read as a recipient (nothing is dropped), or when it names no one at all.
 */
export function recipientsArg(args, field) {
  const text = textArg(args, field);
  if (text === undefined) return undefined;
  const list = text.split(LINE_BREAKS).flatMap((line) => parseLine(field, line));
  if (!list.length && text.trim()) throw unreadable(field, text.trim());
  return list;
}

/**
 * The address a sender's text holds, such as EMAIL_FROM's. It is nodemailer's reading, so an email from a text without one
 * goes out without a From.
 *
 * @param from The text; undefined for none.
 * @return The first address in it, never a display name; undefined when it holds none.
 */
export const senderAddress = (from) => addressparser(from || '', { flatten: true }).find((a) => a.address)?.address;

/** The recipients that have an address: all but the empty groups. */
export const flatRecipients = (list) => list.filter((r) => typeof r !== 'string');
