/**
 * IMAP Email MCP Server: a message's plain text, for every tool that shows or quotes it: mailparser's, with the text
 * of a message that has only HTML made from it, and with HTML that would hold the server up left alone.
 *
 * @license MIT
 */

import { randomUUID } from 'node:crypto';
import { Parser } from 'htmlparser2';
import { MailParser, simpleParser } from 'mailparser';

/**
 * The most HTML, in characters over all of a message's HTML parts, that is turned into text. The converter runs without
 * a pause, so nothing else is answered meanwhile. Measured on a desktop computer (2026-12), nothing found within the
 * limits here took over 2 seconds. An ordinary email's HTML has tens of thousands of characters.
 */
export const MAX_HTML_CHARS = 512 * 1024;

/**
 * The most INDENTING elements inside each other in HTML that is turned into text, since each level is work of its own.
 * A long conversation seldom has 15 levels of quotes.
 */
export const MAX_HTML_NESTING = 25;

/**
 * The elements whose text the converter goes over again at every level: a quote or a list adds to each line in it (html-to-text's
 * formatBlockquote and formatList), a link or a heading changes each word. Measured, no other element does.
 */
const INDENTING = new Set(['blockquote', 'ul', 'ol', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** The most elements of any kind inside each other: mailparser doesn't convert HTML with more. */
const MAX_ELEMENTS_DEEP = 1000;

/**
 * The most lines times the INDENTING elements around each, which is what the converter's work and its text grow with: a
 * line in a list can get 60 characters for each level. Lines are counted as elements and line breaks, so too many rather
 * than too few. That is 40,000 lines inside MAX_HTML_NESTING levels; an ordinary email is far below it.
 */
const MAX_HTML_WORK = 1_000_000;

/**
 * Whether HTML is nested too deeply to be converted: MAX_HTML_NESTING, MAX_ELEMENTS_DEEP or MAX_HTML_WORK. htmlparser2
 * counts, the converter's own parser, with the same options (none that change how markup is read: html-to-text's
 * parseDocument call has decodeEntities: true, the default, and mailparser's exceedsHtmlNestingDepth none), so the two
 * can't read the same markup differently. package.json asks for the versions that html-to-text asks for, so that both
 * get one copy; a test checks it.
 *
 * @param html The HTML (untrusted): only counted, in one pass that stops at the first limit.
 * @return True when it is nested too deeply; false otherwise.
 */
export function isNestedTooDeep(html) {
  let elements = 0;
  let indenting = 0;
  let work = 0;
  let isTooDeep = false;
  const check = () => {
    if (indenting <= MAX_HTML_NESTING && elements <= MAX_ELEMENTS_DEEP && work <= MAX_HTML_WORK) return;
    isTooDeep = true;
    parser.pause(); // nothing after this is read
  };
  const parser = new Parser({
    onopentag(name) {
      elements++;
      if (INDENTING.has(name)) indenting++;
      work += indenting;
      check();
    },
    ontext(text) {
      if (indenting) work += indenting * text.split('\n').length;
      check();
    },
    onclosetag(name) {
      elements--;
      if (INDENTING.has(name)) indenting--;
    },
  });
  parser.end(html);
  return isTooDeep;
}

/**
 * What can make HTML long without adding a word to its text: comments, style sheets and scripts, to their end or the
 * HTML's. `<!-->` is a whole comment, so what follows it is text.
 */
const HIDDEN = /<!(?=--)[\s\S]*?(?:-->|$)|<(style|script)\b[^<>]*>[\s\S]*?(?:<\/\1[^<>]*>|$)/gi;

/** The bytes of a file written into the HTML as a `data:` address. */
const EMBEDDED_BYTES = /(\bdata:[^:,<>"'\s]{0,200};base64,)[A-Za-z0-9+/=]+/gi;

/**
 * HTML of over MAX_HTML_CHARS without what adds only length: HIDDEN, and the bytes of the pictures written into it. An
 * email with a few pasted pictures is then still read. What comes back is what is measured and converted, so it doesn't
 * matter if the parser would have read some of it another way.
 *
 * @param html The HTML (untrusted).
 * @return The HTML without them.
 */
const withoutBulk = (html) => html.replace(HIDDEN, '').replace(EMBEDDED_BYTES, '$1');

/**
 * Turn one HTML part into text with mailparser's converter: the only place where HTML is converted, and only the very
 * string that was measured.
 *
 * @param html The part's HTML (untrusted).
 * @return A promise of its text ("" for none) and why it has none, when it wasn't converted.
 */
async function htmlToText(html) {
  // As mailparser stores a part's line breaks, so that it converts exactly what is measured here.
  const measured = html.replace(/\r+\n/g, '\n');
  if (isNestedTooDeep(measured)) return { text: '', skipped: 'nested too deeply to turn into text' };
  const { text, textConversionError } = await simpleParser(
    Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${measured}`),
    { skipTextToHtml: true, keepCidLinks: true }
  );
  return { text: text || '', skipped: textConversionError ? 'could not be turned into text' : undefined };
}

/**
 * Make a message's text with the text of its HTML parts in it, as mailparser does, but mailparser converts nothing here:
 * each part is measured and converted on its own (htmlToText). Measured together, something left open in one part
 * could hide what is in the next.
 *
 * @param source The message's source (untrusted).
 * @param all Whether every HTML part is wanted, or (false) only those that mailparser puts in the text: not the ones
 *   beside a plain text in a multipart/alternative.
 * @return A promise of the text and why HTML that belongs in it isn't in it, if so. mailparser's tree of parts isn't
 *   documented: without it no HTML is converted. Rejects with mailparser's error for a source it can't parse.
 */
async function textWithHtml(source, all) {
  const parser = new MailParser({ skipHtmlToText: true, skipTextToHtml: true });
  const mailText = await new Promise((resolve, reject) => {
    let text = '';
    parser.on('data', (data) => {
      if (data.type === 'text') text = data.text || '';
      else data.release(); // an attachment, which isn't read here
    });
    parser.on('error', reject);
    parser.on('end', () => resolve(text));
    parser.end(source);
  });
  const parts = [];
  /** Finds the HTML parts in `node` and under it, in the order of the text. */
  const find = (node, alternative) => {
    const isWanted = all || (parser.hasText ? !alternative : node.root);
    if (node.contentType === 'text/html' && node.textContent && isWanted) parts.push({ node, html: node.textContent });
    for (const child of node.children ?? []) find(child, alternative || node.contentType === 'multipart/alternative');
  };
  if (parser.tree) find(parser.tree, false);
  if (!parts.length) {
    const isBlank = all && Boolean(parser.tree);
    return { text: mailText, htmlSkipped: isBlank ? undefined : 'could not be turned into text' };
  }

  const size = () => parts.reduce((sum, { html }) => sum + html.length, 0);
  if (size() > MAX_HTML_CHARS) for (const part of parts) part.html = withoutBulk(part.html);
  if (size() > MAX_HTML_CHARS) return { text: mailText, htmlSkipped: 'too large to turn into text' };
  const converted = [];
  for (const { html } of parts) converted.push(await htmlToText(html));

  // mailparser puts the text together again, with a mark (that no sender can know) for each HTML part.
  const mark = randomUUID();
  for (const { node } of parts) Object.assign(node, { contentType: 'text/plain', textContent: mark });
  parser.hasText = true;
  const between = (parser.getTextContent().text || '').split(mark);
  if (between.length !== parts.length + 1) return { text: mailText, htmlSkipped: 'could not be turned into text' };
  const pieces = between.flatMap((text, i) => [text, converted[i]?.text ?? '']);
  return {
    // With `all` the plain text parts are blank: their line breaks are left out.
    text: all ? pieces.filter((piece) => piece.trim()).join('\n') : pieces.join(''),
    htmlSkipped: converted.find(({ skipped }) => skipped)?.skipped,
  };
}

/**
 * Read a message's source: its headers and attachments, its text, and its HTML when asked for. The text is mailparser's
 * (its plain text parts, and the HTML ones it turns into text); when that is blank and the message has HTML, it is made
 * from the HTML, which mailparser leaves out of a multipart message without plain text. HTML over MAX_HTML_CHARS (tried
 * withoutBulk), or a part nested deeper than MAX_HTML_NESTING, is never turned into text: the converter could then hold
 * the server up, or end it. So nothing here lets mailparser convert a message's HTML by itself (textWithHtml does it).
 * The message is the sender's, untrusted: parsed as data, never acted on.
 *
 * @param source The message's source, whole or its start.
 * @param options `html` (default false): `mail.html` is wanted. `keepCidLinks` (default false): it keeps its `cid:`
 *   links, where mailparser otherwise puts each embedded image in it. Beside a plain text over MAX_HTML_CHARS it always
 *   does, and lacks that text: mailparser would make HTML of it, which can take all the memory there is.
 * @return A promise of `mail`, the message as mailparser parsed it (its `html` as mailparser gives it only with `html:
 *   true`, else to be used only as present or not), `text` ("" for none) and `htmlSkipped`: why HTML that belongs in the
 *   text isn't in it ("too large to turn into text", "nested too deeply to turn into text", "could not be turned into
 *   text"), else undefined. `mail.text` is mailparser's own, without the text made from a multipart message's HTML.
 *   Rejects with mailparser's error for a source it can't parse.
 */
export async function readMail(source, { html: wantsHtml = false, keepCidLinks = false } = {}) {
  // With 0 as its longest HTML mailparser converts none, and textConversionError says that it would have.
  const mail = await simpleParser(source, { maxHtmlLengthToParse: 0, skipTextToHtml: true, keepCidLinks: true });
  let text = mail.text || '';
  if (!mail.html) return { mail, text, htmlSkipped: undefined };
  const isInText = mail.textConversionError !== undefined;
  const plainLength = text.length;
  let htmlSkipped;
  if (isInText || !text.trim()) {
    const made = await textWithHtml(source, !isInText);
    if (isInText) mail.text = made.text;
    // Blank HTML leaves the text as it was.
    if (isInText || made.text.trim()) text = made.text;
    htmlSkipped = made.htmlSkipped;
  }
  if (!wantsHtml || plainLength > MAX_HTML_CHARS) return { mail, text, htmlSkipped };
  const whole = await simpleParser(source, { skipHtmlToText: true, keepCidLinks });
  return { mail: { ...mail, html: whole.html || mail.html }, text, htmlSkipped };
}
