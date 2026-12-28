// The text of an email that is only HTML, or that has HTML built to be slow to turn into text (2.3.1). The slow ones
// go to the server as a child process, so a server that hangs or ends fails its test and nothing else.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { simpleParser } from 'mailparser';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { withoutFinalBreaks } from '../src/lib/format.js';
import { fetchPreviews } from '../src/lib/messageParts.js';
import { isNestedTooDeep, MAX_HTML_CHARS, MAX_HTML_NESTING, readMail } from '../src/lib/mailText.js';
import { call, connectMcp, envFor, indexEnv } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, mime, startImap } from './support/mocks.js';

/** How long one call may take here: many times what it needs, and less than the old code took. */
const CALL_LIMIT = 10_000;

const HTML = 'Content-Type: text/html; charset=utf-8\r\n\r\n';
const PDF =
  'Content-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==';
const PNG = 'Content-Type: image/png\r\nContent-ID: <l>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K';

/** A message with a From, a To, a Subject, a Date and an ID, then `rest`: its other headers and body. */
const message = (id, rest) =>
  `From: Eve <eve@example.com>\r\nTo: me@example.com\r\nSubject: ${id}\r\nMessage-ID: <${id}@example.com>\r\n` +
  `Date: Tue, 02 Jun 2026 09:30:00 +0000\r\n${rest}`;

/** `levels` quotes inside each other, around `inside`. */
const quotes = (levels, inside) => '<blockquote>'.repeat(levels) + inside + '</blockquote>'.repeat(levels);

const deep = quotes(990, 'a<br>'.repeat(35_000));
const long = '<b>x</b>'.repeat(500_000);
const PLAIN = 'Content-Type: text/plain\r\n\r\n';
/**
 * Messages whose nesting can be missed: when the parts are read together, though each is turned into text on its own,
 * and where a tag that closes itself does close (inside an svg).
 */
const hidden = [
  mime('mixed', [`${PLAIN}Plain`, `${HTML}<p>One</p><!--`, HTML + deep]),
  mime('mixed', [`${PLAIN}Plain`, `${HTML}<p>One</p>${'<i>'.repeat(990)}`, `${HTML}${'<blockquote></i>'.repeat(990)}${'a<br>'.repeat(35_000)}`]),
  mime('mixed', [`${HTML}<p>One</p><title `, `${HTML}<html><p>Two</p><!--</title>${deep}`, HTML + deep]),
  `${HTML}<svg>${`<ul/>${'<blockquote>'.repeat(24)}</ul>`.repeat(41)}${'a<br>'.repeat(35_000)}`,
];
const plainText = `Content-Type: text/plain\r\n\r\nfirst${'\r\n'.repeat(400_000)}last`;

describe('HTML built to be slow to turn into text', () => {
  let imap;
  let client;

  /** Calls a tool, and checks that the answer came in time. */
  const quick = async (c, name, args) => {
    const start = Date.now();
    const result = await call(c, name, { ...args });
    const took = Date.now() - start;
    assert.ok(took < CALL_LIMIT, `${name} answered after ${took} ms`);
    return result;
  };

  before(async () => {
    imap = await startImap('gmail');
    const { port } = imap.address();
    for (const [id, body] of [
      ['deep', HTML + deep],
      ['long', HTML + long],
      ['plain', plainText],
      ['fine', `${HTML}<p>Fine</p>`],
      ...hidden.map((body, i) => [`hidden${i}`, body]),
    ])
      await appendRaw(port, 'Archive', message(id, body), []);
    client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../src/index.js', import.meta.url))],
        env: indexEnv(envFor(port)),
        stderr: 'ignore',
      })
    );
  });

  after(async () => {
    await client.close();
    await new Promise((done) => imap.close(() => done()));
  });

  for (const [uid, why, html] of [
    [1, 'nested too deeply to turn into text', deep],
    [2, 'too large to turn into text', long],
  ]) {
    it(`get_email answers, says that the HTML is ${why}, and still gives it`, async () => {
      const [email, folders] = await Promise.all([
        quick(client, 'get_email', { uid, folder: 'Archive' }),
        quick(client, 'list_folders'),
      ]);
      assert.equal(email.text, '');
      assert.equal(email.html_skipped, `${why}; get_email with include_html: true gives the HTML`);
      assert.equal(email.has_html, true);
      assert.ok(Array.isArray(folders));

      const whole = await quick(client, 'get_email', { uid, folder: 'Archive', include_html: true, max_chars: 1000 });
      assert.equal(whole.html_skipped, why);
      assert.equal(whole.html, html.slice(0, 1000));
      assert.equal(whole.html_total_chars, html.length);
    });
  }

  it("get_thread with include_text says so too, and gives the HTML's presence", async () => {
    const thread = await quick(client, 'get_thread', { uid: 1, folder: 'Archive', include_text: true });
    const [found] = thread.messages;
    assert.equal(found?.text, '');
    assert.equal(found?.html_skipped, 'nested too deeply to turn into text; get_email with include_html: true gives the HTML');
    assert.equal(found?.has_html, true);
  });

  it("a reply's quote and a forward say so in the body, and a long text is quoted from its start", async () => {
    const { port } = imap.address();
    const line = '[the original is HTML that could not be turned into text]';
    const reply = { body: 'ok', reply_to_folder: 'Archive' };
    const forward = { body: 'see', to: 'you@example.com', forward_folder: 'Archive' };
    for (const args of [
      { ...reply, reply_to_uid: 1 },
      { ...forward, forward_uid: 1 },
      { ...reply, reply_to_uid: 2 },
      { ...forward, forward_uid: 2 },
    ]) {
      const made = await quick(client, 'create_draft', args);
      assert.equal(made.created, true);
    }
    const texts = (await inspect(port, LAYOUTS.gmail.drafts)).slice(-4).map((m) => m.parsed.text ?? '');
    assert.match(texts[0] ?? '', / wrote:\n> \[the original is HTML/);
    assert.ok(texts[1]?.trimEnd().endsWith(line), texts[1]);
    assert.match(texts[2] ?? '', /\n> x{1000,}\n> \[quoted text truncated\]\s*$/);
    assert.match(texts[3] ?? '', /\nx{1000,}\n\[forwarded text truncated\]\s*$/);
  });

  it('a reply and a forward to a long plain text are made in time', async () => {
    const made = await quick(client, 'create_draft', { body: 'ok', reply_to_uid: 3, reply_to_folder: 'Archive' });
    assert.equal(made.created, true);
    const forward = { body: 'see', to: 'you@example.com', forward_folder: 'Archive', forward_uid: 3 };
    assert.equal((await quick(client, 'create_draft', forward)).created, true);
  });

  it('nesting is found where a part or a tag could hide it, and the text of the other parts is given', async () => {
    for (const [i, expected] of [/^Plain\s+One\s*$/, /^Plain\s+One\s*$/, /^One\s+Two\s*$/, /^$/].entries()) {
      const email = await quick(client, 'get_email', { uid: 5 + i, folder: 'Archive' });
      assert.match(email.text, expected);
      assert.match(email.html_skipped ?? '', /^nested too deeply/);
    }
  });

  it('the server is still there afterwards', async () => {
    assert.equal((await quick(client, 'get_email', { uid: 4, folder: 'Archive' })).text, 'Fine');
  });
});

describe('which HTML is turned into text', () => {
  it('as many levels and characters as the limits, and no more', async () => {
    /** Reads HTML as a whole message. */
    const read = (html) => readMail(Buffer.from(HTML + html));
    for (const levels of [10, MAX_HTML_NESTING]) {
      const html = quotes(levels, '<p>One</p><ul><li>Two</li></ul>'.slice(0, levels === 10 ? undefined : 10));
      const { text, htmlSkipped } = await read(html);
      assert.equal(htmlSkipped, undefined);
      assert.equal(text, (await simpleParser(HTML + html)).text);
      assert.ok(text.startsWith(`${'> '.repeat(levels)}One`), text);
    }
    assert.equal((await read(quotes(MAX_HTML_NESTING + 1, 'x'))).htmlSkipped, 'nested too deeply to turn into text');
    assert.equal((await read('x'.repeat(MAX_HTML_CHARS))).htmlSkipped, undefined);
    assert.equal((await read('x'.repeat(MAX_HTML_CHARS + 1))).htmlSkipped, 'too large to turn into text');
  });

  it("the plain text beside HTML that is left out is still given, and nothing is said of HTML that isn't needed", async () => {
    const html = HTML + quotes(MAX_HTML_NESTING + 1, 'x');
    const plain = 'Content-Type: text/plain\r\n\r\nPlain';
    const mixed = await readMail(Buffer.from(mime('mixed', [plain, html])));
    assert.equal(mixed.text.trim(), 'Plain');
    assert.equal(mixed.htmlSkipped, 'nested too deeply to turn into text');
    const alternative = await readMail(Buffer.from(mime('alternative', [plain, html])));
    assert.equal(alternative.text, 'Plain');
    assert.equal(alternative.htmlSkipped, undefined);
  });

  it("several parts are in the text in mailparser's order, a forwarded message's headers too", async () => {
    const forwarded = `Content-Type: message/rfc822\r\nContent-Disposition: inline\r\n\r\nFrom: Al <al@example.com>\r\nSubject: In\r\n${HTML}<p>Four</p>`;
    const [one, three] = ['One', 'Three'].map((word) => `${PLAIN}${word}`);
    const two = `${HTML}<html><body><p>Two</p><ul><li>a</li></ul></body></html>`;
    for (const parts of [
      [one, two, three],
      [two, three, `${HTML}<p>Footer</p>`],
      [mime('alternative', [one, two]), `${HTML}<p>Footer</p>`, three],
      [one, two, forwarded],
      [one, `${HTML}<p> </p>`, three],
      [one, `${HTML}<pre>a\r\r\nb\r\nc\rd</pre>`],
    ]) {
      const raw = Buffer.from(mime('mixed', parts));
      const { mail, text, htmlSkipped } = await readMail(raw, { html: true });
      const was = await simpleParser(raw);
      assert.equal(text, was.text);
      assert.equal(mail.text, was.text);
      assert.equal(mail.html, was.html);
      assert.equal(htmlSkipped, undefined);
    }
  });

  it("without any plain text, no part's words are lost, whatever tags stand in its comments or attributes", async () => {
    const one = '<p>One</p>';
    for (const [first, second] of [
      [one, '<!-- <body> --><p>Two</p>'],
      [one, "<script>var x = '<body>';</script><p>Two</p>"],
      [one, "<a title='<body>'>Two</a>"],
      ['<html><body>One</body>', '<p>Two</p>'],
      ['<!-- <body> --><p>One</p>', '<html><body>Two</body></html>'],
      ['<p>One</p><!--', '<p>Two</p>'],
    ]) {
      const { text, htmlSkipped } = await readMail(Buffer.from(mime('mixed', [HTML + first, HTML + second])));
      assert.match(text, /^One\n+Two$/, second);
      assert.equal(htmlSkipped, undefined);
    }
  });

  it('nothing is said of an HTML part without a word in it', async () => {
    const inner = `Content-Type: message/rfc822\r\nContent-Disposition: inline\r\n\r\nSubject: Inner\r\n${HTML}`;
    for (const raw of [mime('mixed', [inner]), mime('mixed', [HTML]), `${HTML}<p></p>`])
      assert.equal((await readMail(Buffer.from(raw))).htmlSkipped, undefined, raw);
  });

  it("in HTML that is too long, only what the converter doesn't read is left out", async () => {
    const bulk = `<!-- ${'x'.repeat(MAX_HTML_CHARS)} -->`;
    for (const part of [
      '<a title="<style>">link</a>',
      '<a title="<!--">link</a>',
      '<textarea><style></textarea>',
      '<!-->',
      '<style/>',
      '<style>p { a: b }</style>',
      '<<!-- -->b>',
    ]) {
      const raw = mime('mixed', [`${PLAIN}Plain`, `${HTML}<p>Start</p>${bulk}${part}<p>End</p>`]);
      const { text, htmlSkipped } = await readMail(Buffer.from(raw));
      assert.equal(text, (await simpleParser(raw)).text, part);
      assert.equal(htmlSkipped, undefined, part);
    }
  });

  it('a pasted picture is left out wherever its address stands in the tag, and however it is written', async () => {
    const bytes = 'iVBO'.repeat(MAX_HTML_CHARS / 2);
    const address = `data:image/png;base64,${bytes}`;
    const folded = `data:image/png;base64,\r\n${bytes.replace(/.{76}/g, '$&\r\n')}`;
    const plain = 'Content-Type: text/plain\r\n\r\nPlain';
    for (const tag of [
      `<img src="${address}" alt="Photo" width=9>`,
      `<img alt="Photo" src="${address}">`,
      `<img src=${address} alt=Photo width=9>`,
      `<img src='${folded}' alt='Photo'/>`,
      `<img src="${address.replaceAll('O', '_').replace('base64', 'BASE64')}" alt="Photo">`,
      `<img src="${address}" style="background: url(${address})" alt="Photo"><img src="${address}">`,
      `<table background="${address}"><tr><td><a href=""><img src="${address}" alt="Photo"></a></table>`,
    ]) {
      const html = `${HTML}<p>Before</p>${tag}<p>After</p>`;
      for (const raw of [html, mime('mixed', [plain, html]), mime('related', [html, PNG])]) {
        const { text, htmlSkipped } = await readMail(Buffer.from(raw));
        assert.equal(htmlSkipped, undefined, tag.slice(0, 40));
        assert.match(text, /Before\s+Photo \[data:image\/png;base64,\s*\][^]*After$/i, tag.slice(0, 40));
      }
    }
  });

  it('no HTML is made of a very long plain text beside HTML', async () => {
    const parts = [`${PLAIN}${'x\r\n'.repeat(MAX_HTML_CHARS / 2 + 1)}`, `${HTML}<p>Two</p>`];
    const { mail, text } = await readMail(Buffer.from(mime('mixed', parts)), { html: true });
    assert.equal(mail.html.trim().replace(/^<br\/>\s*/, ''), '<p>Two</p>');
    assert.match(text, /^x\n[^]*x\n+Two$/);
  });

  it('a preview is made of the first 4 KB, also when the server gives the whole part', async () => {
    const bodyStructure = { type: 'text/html', part: '1' };
    const whole = Buffer.from(`<p>Hello</p>${'<head'.repeat(60_000)}`);
    const client = {
      fetchAll: async () => [{ uid: 1, bodyParts: new Map([['1', whole]]) }],
    };
    const start = Date.now();
    assert.deepEqual([...(await fetchPreviews(client, [{ uid: 1, bodyStructure }]))], [[1, 'Hello']]);
    assert.ok(Date.now() - start < 1000);
  });

  it("a picture, a style sheet or a comment in the HTML doesn't count, and the words around it are read", async () => {
    const picture = `<img src="data:image/png;base64,${'iVBO'.repeat(MAX_HTML_CHARS / 2)}">`;
    const style = `<style>${'p { color: red } '.repeat(MAX_HTML_CHARS / 8)}</style>`;
    const comment = `<!--><!-- ${'x '.repeat(MAX_HTML_CHARS)} -->`;
    const html = `${comment}<p>Before</p>${style}${picture}${comment}<p>After</p>`;
    const expected = /^Before\s+\[data:image\/png;base64,\]\s+After$/;
    for (const raw of [HTML + html, mime('related', [HTML + html, PNG])]) {
      const { text, htmlSkipped, mail } = await readMail(Buffer.from(raw), { html: true });
      assert.match(text, expected);
      assert.equal(htmlSkipped, undefined);
      assert.equal(mail.html, html);
    }
    const { text, mail } = await readMail(Buffer.from(mime('mixed', [`${PLAIN}Plain`, HTML + html])));
    assert.match(text, /^Plain\nBefore/);
    assert.equal(mail.text, text);
  });

  it('an end tag counts only where the parser takes it for one', () => {
    const many = MAX_HTML_NESTING + 1;
    const open = '<blockquote>';
    const end = '</blockquote>';
    for (const flat of [
      `${open}${end}`,
      `${open}<br>${end}`,
      `${open}<p a='>' b=">" c=d/>x${end}`,
      `<BlockQuote\n>x</BLOCKQUOTE >`,
      `<!-- ${open} -->`,
      `<!-->${open}${end}`,
      `<title>${open}</title>`,
      '<li><a name=x></li>',
      '<p>x<h1>y</h1>',
      '<svg><a/><blockquote/></svg>',
    ])
      assert.equal(isNestedTooDeep(`<ul>${flat.repeat(many * 4)}`), false, flat);
    for (const nested of [
      open,
      `${open}</ul>`,
      `${open}<!-- ${end} -->`,
      `${open}<!${end}>`,
      `${open}<!>${end}>`,
      `${open}<!->${end}>`,
      `${open}<?${end}>`,
      `${open}<![CDATA[>${end}]]>`,
      `${open}</1${end}>`,
      `${open}<i a="${end}">`,
      `${open}<i a='${end}'>`,
      `${open}<i a = b"c>`,
      `${open}<script>${end}</script >`,
      `${open}<p><h1></p>`,
      `${open}</blockquote/>`,
      `<svg><ul/>${open}</ul>`,
    ])
      assert.equal(isNestedTooDeep(nested.repeat(many)), true, nested);
    assert.equal(isNestedTooDeep('<div>'.repeat(1000)), false);
    assert.equal(isNestedTooDeep('<div>'.repeat(1001)), true, 'more than mailparser converts');
    assert.equal(isNestedTooDeep(`<!--${open.repeat(many)}`), false, 'a comment that never ends');
  });

  it('many lines inside many levels are too much, by elements and by line breaks', () => {
    for (const lines of ['x<br>', '\n'])
      for (const [levels, count, expected] of [[20, 1000, false], [2, 100_000, false], [20, 100_000, true]])
        assert.equal(isNestedTooDeep(quotes(levels, `<pre>${lines.repeat(count)}</pre>`)), expected, `${levels} ${count}`);
  });

  it('many lines are too much in several parts together too, and the parts before that are given', async () => {
    const list = '<ol type=I start=999999999999999><li>'.repeat(20);
    const part = (word) => `${HTML}${list}<pre>${word}${'\n'.repeat(20_000)}x</pre>`;
    const words = Array.from({ length: 12 }, (_, i) => `word${i}.`);
    const { text, htmlSkipped } = await readMail(Buffer.from(mime('mixed', [`${PLAIN}Plain`, ...words.map(part)])));
    assert.equal(htmlSkipped, 'nested too deeply to turn into text');
    assert.deepEqual(words.map((word) => text.includes(word)), words.map((_, i) => i < 2));
  });

  it('the check counts as the converter does, also what other versions of its parser read differently', async () => {
    // htmlparser2 12 closes an <a> or a heading at the next one, and reads no element in an <iframe> or a <noembed>.
    for (const [first, each] of [['', '<a>'], ['', '<h1>'], ['<iframe>', '<blockquote>'], ['<noembed>', '<ul>'], ['<svg>', '<ol>']]) {
      const label = first + each;
      assert.equal(isNestedTooDeep(first + each.repeat(MAX_HTML_NESTING)), false, label);
      assert.equal(isNestedTooDeep(first + each.repeat(MAX_HTML_NESTING + 1)), true, label);
      // mailparser counts too, up to 1000 elements of any kind: the two must stop at the same one.
      const other = first + '<b>'.repeat(1000 - (first ? 1 : 0));
      for (const [html, tooDeep] of [[other, false], [`${other}<b>`, true]]) {
        assert.equal(isNestedTooDeep(html), tooDeep, label);
        assert.equal((await simpleParser(HTML + html)).textConversionError !== undefined, tooDeep, label);
      }
    }
  });

  it('package.json asks for one exact mailparser, whose parser the check uses, and an install has no other copy of it', () => {
    assert.match(JSON.parse(readFileSync('package.json', 'utf8')).dependencies.mailparser, /^\d+\.\d+\.\d+$/);
    const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    const installed = Object.keys(packages).filter((path) => !packages[path].dev);
    assert.ok(installed.includes('node_modules/mailparser'));
    // domutils had the findings of an installed 2.3.1's npm audit, and the other two brought it in.
    assert.deepEqual(installed.filter((path) => /\/(?:domutils|htmlparser2|html-to-text)$/.test(path)), []);
  });

  it('withoutFinalBreaks takes off the line breaks at the end only', () => {
    assert.equal(withoutFinalBreaks('\na\r\nb\n\r\n\n'), '\na\r\nb');
    assert.equal(withoutFinalBreaks('a \n\r'), 'a \n\r');
    assert.equal(withoutFinalBreaks('\r\n\n'), '');
  });
});

describe('an email with only HTML inside a multipart', () => {
  const text = 'Please pay invoice 42 by Friday, café';
  const html = `${HTML}<html><head><title>T</title></head><body><p>${text}</p></body></html>`;
  const footer = `${HTML}<p>The list's footer</p>`;
  const cases = [
    ['with a file', mime('mixed', [html, PDF]), text],
    ['with an image', mime('related', [html, PNG]), text],
    ['alone in an alternative', mime('alternative', [html]), text],
    ['beside a blank plain text', mime('alternative', ['Content-Type: text/plain\r\n\r\n', html]), text],
    ['with a second part after it', mime('mixed', [html, PDF, footer]), `${text}\n\nThe list's footer`],
    ['with a part after its body', mime('mixed', [`${HTML}<body><p>${text}</p></body>`, footer]), `${text}\n\nThe list's footer`],
    ['with a second part before it', mime('mixed', [footer, PDF, html]), `The list's footer\n\n${text}`],
  ];
  let imap;
  let client;

  before(async () => {
    imap = await startImap('gmail');
    const { port } = imap.address();
    for (const [name, body] of cases) {
      const raw = message(name.replaceAll(' ', '-'), body);
      await appendRaw(port, 'Archive', raw, []);
      await appendRaw(port, LAYOUTS.gmail.drafts, raw);
    }
    await appendRaw(port, 'Archive', message('image', mime('related', [`${HTML}<table><tr><td></table>`, PNG])), []);
    client = await connectMcp(envFor(port));
  });

  after(async () => {
    await client.close();
    await new Promise((done) => imap.close(() => done()));
  });

  for (const [i, [name, , expected]] of cases.entries()) {
    it(`${name}: get_email, get_thread and get_draft give its text`, async () => {
      const at = { uid: i + 1, folder: 'Archive' };
      const email = await call(client, 'get_email', at);
      assert.equal(email.text.replace(/\n+/g, '\n\n'), expected);
      assert.equal(email.has_html, true);
      assert.equal(email.html_skipped, undefined);
      const trimmed = await call(client, 'get_email', { ...at, trim: true });
      assert.equal(trimmed.text.replace(/\n+/g, '\n\n'), expected);
      const [found] = (await call(client, 'get_thread', { ...at, include_text: true })).messages;
      assert.equal(found?.text?.replace(/\n+/g, '\n\n'), expected);
      assert.equal(found?.has_html, undefined);
      const { messages } = await call(client, 'list_drafts', { limit: 50 });
      const draft = messages.find((m) => m.subject === name.replaceAll(' ', '-'));
      const read = await call(client, 'get_draft', { uid: draft?.uid });
      assert.equal(read.text.replace(/\n+/g, '\n\n'), expected);
    });
  }

  it('get_thread says that there is HTML when it has no text', async () => {
    const at = { uid: cases.length + 1, folder: 'Archive', include_text: true };
    const [found] = (await call(client, 'get_thread', at)).messages;
    assert.equal(found?.text, '');
    assert.equal(found?.has_html, true);
    assert.equal(found?.html_skipped, undefined);
  });
});

describe('an email that mailparser refuses to read', () => {
  it('the error says what still works', async (t) => {
    const imap = await startImap('gmail');
    t.after(() => new Promise((done) => imap.close(() => done())));
    const { port } = imap.address();
    const parts = mime('mixed', Array(1100).fill('Content-Type: text/plain\r\n\r\nx'));
    await appendRaw(port, 'Archive', message('parts', parts), []);
    await appendRaw(port, 'Archive', message('header', `X-Long: ${'x'.repeat(1_100_000)}\r\n\r\nx`), []);
    const client = await connectMcp(envFor(port));
    t.after(() => client.close());
    for (const uid of [1, 2]) {
      const { error } = await call(client, 'get_email', { uid, folder: 'Archive' });
      assert.match(
        error,
        /^Error: This email has too many parts, or too long a header, to be read \(Max .* exceeded\)\. list_emails and search_emails still show .*, and download_attachment still saves its attachments\.$/
      );
    }
    assert.equal((await call(client, 'list_emails', { folder: 'Archive' })).messages.length, 2);
  });
});

describe('what an email has in it besides words', () => {
  let imap;
  let client;
  let port;
  const bytes = 'A'.repeat(60_000);
  const picture = `data:image/png;base64,${bytes}`;
  const leftOut = 'data:image/png;base64,[left out]';
  const invitation =
    'Content-Type: text/calendar; charset=utf-8; method=REQUEST; name=i.ics\r\nContent-Disposition: attachment; filename=i.ics\r\n\r\nBEGIN:VCALENDAR';

  /** The newest message in a folder. */
  const last = async (folder) => {
    const found = (await inspect(port, folder)).at(-1);
    assert.ok(found);
    return found;
  };

  /** Stores a message in INBOX. Returns its UID. */
  const receive = async (id, rest) => {
    await appendRaw(port, 'INBOX', message(id, rest), []);
    return (await last('INBOX')).uid;
  };

  before(async () => {
    imap = await startImap('gmail');
    ({ port } = imap.address());
    client = await connectMcp(envFor(port));
  });

  after(async () => {
    await client.close();
    await new Promise((done) => imap.close(() => done()));
  });

  it("a table's cells and rows are kept apart", async () => {
    for (const [html, expected] of [
      ['<table><tr><th>Item</th><th>Qty</th></tr><tr><td>Tea</td><td>12</td><td>34</td></tr></table>', 'Item Qty\nTea 12 34'],
      ['<TABLE><TR class="a"><TD>Tea<TD>12<TR><TD>Milk<TD>3</TABLE>after', 'Tea 12\nMilk 3\n\nafter'],
      // A table that only places blocks has no more empty lines than before.
      ['<table><tr><td><p>One</p></td></tr><tr><td><p>Two</p></td></tr></table>', 'One\n\nTwo'],
      ['<table><tr><td><div>Tax</div></td><td><div>$9</div></td></tr></table>', 'Tax\n$9'],
      // An end tag too many ends nothing.
      ['<blockquote><table><tr><td>a</div></td><td>b</td></tr></table>c</blockquote>', '> a b\n> \n> c'],
    ])
      assert.equal((await readMail(Buffer.from(HTML + html))).text, expected, html);
  });

  it('a blank in an end tag changes nothing in a table', async () => {
    const table = '<table><tr><td>12</td><td>34</td></tr><tr><th>a</th><td>b</td></tr></table><p>end</p>';
    /** The text that get_email gives for this HTML. */
    const textOf = async (html) =>
      (await call(client, 'get_email', { uid: await receive('table', `${HTML}${html}\r\n`) })).text.trim();
    const expected = await textOf(table);
    assert.match(expected, /^12 34\s+a b\s+end$/);
    for (const html of [
      table.replaceAll(/<\/(\w+)>/g, '</$1 >'),
      table.replaceAll(/<\/(\w+)>/g, '</$1\r\n>'),
      table.replaceAll('</td><td>', '</td ><td class="x">').replace('</tr><tr>', '<tr id="y">'),
      table.replaceAll('</td>', '</td x=1></b >'),
    ])
      assert.equal(await textOf(html), expected, html);
  });

  it("a picture of megabytes written into an email doesn't stop it from being read or updated", async () => {
    const { drafts } = LAYOUTS.gmail;
    const large = `data:image/png;base64,${'A'.repeat(7_000_000)}`;
    const folded = `data:image/png;base64,${'A'.repeat(53)}${`\r\n${'B'.repeat(76)}`.repeat(90_000)}`;
    for (const [rest, expected] of [
      [`\r\nSee ${large} here\r\n`, `See ${leftOut} here`],
      [`\r\nSee ${folded}\r\nhere\r\n`, `See ${leftOut}\nhere`],
      [`${HTML}<p>See</p><img src="${large}"><p>here</p>\r\n`, null],
    ]) {
      const email = await call(client, 'get_email', { uid: await receive('large', rest), include_html: true });
      assert.equal(email.error, undefined);
      if (expected) assert.equal(email.text.trim(), expected);
      else assert.ok(email.html.includes(`src="${leftOut}"><p>here</p>`));
      await appendRaw(port, drafts, message('own', rest), ['\\Draft']);
      const res = await call(client, 'update_draft', { uid: (await last(drafts)).uid, subject: 'new' });
      assert.equal(res.updated, true, res.error);
    }
  });

  it('the bytes of a picture written into the text or the HTML are left out, and the words after it are shown', async () => {
    const folded = `data:image/png;base64,${'A'.repeat(76)}\r\n${'B'.repeat(76)}`;
    for (const [rest, expected] of [
      [`\r\nSee ${picture} here\r\n`, `See ${leftOut} here`],
      [`\r\nSee ${folded}\r\nhere\r\n`, `See ${leftOut}\nhere`],
      [`${HTML}<p>See</p><img alt="logo" src="${picture}"><p>here</p>\r\n`, `See\n\nlogo\n[${leftOut}]\n\nhere`],
      ['\r\nSee data:image/gif;base64,R0lGODlhAQABAAAAACw= here\r\n', 'See data:image/gif;base64,R0lGODlhAQABAAAAACw= here'],
    ]) {
      const uid = await receive('picture', rest);
      const email = await call(client, 'get_email', { uid, include_html: rest.startsWith(HTML) });
      assert.equal(email.text.trim(), expected);
      assert.equal(email.text_truncated, undefined);
      if (rest.startsWith(HTML)) assert.ok(email.html.includes(`src="${leftOut}"><p>here</p>`), email.html);
      const [listed] = (await call(client, 'list_emails', { limit: 1 })).messages;
      assert.doesNotMatch(String(listed.preview), /A{20}|B{20}/);
    }
  });

  it('update_draft keeps such a picture in the part that it leaves', async () => {
    const { drafts } = LAYOUTS.gmail;
    await appendRaw(port, drafts, message('own', `\r\nSee ${picture} here\r\n`), ['\\Draft']);
    const res = await call(client, 'update_draft', { uid: (await last(drafts)).uid, subject: 'new' });
    assert.equal(res.updated, true, res.error);
    assert.equal(String((await last(drafts)).parsed.text).trim(), `See ${picture} here`);
  });

  it("an invitation's file still asks for an answer", async () => {
    const { drafts } = LAYOUTS.gmail;
    const rest = mime('mixed', ['Content-Type: text/plain\r\n\r\nCome', invitation]);
    await appendRaw(port, drafts, message('own', rest), ['\\Draft']);
    const kept = await call(client, 'update_draft', { uid: (await last(drafts)).uid, subject: 'new' });
    assert.equal(kept.updated, true, kept.error);
    assert.match((await last(drafts)).raw, /Content-Type: text\/calendar; charset=utf-8; method=REQUEST;/);
    const uid = await receive('invitation', rest);
    const forwarded = await call(client, 'create_draft', { forward_uid: uid, to: 'bob@example.com', body: 'x' });
    assert.equal(forwarded.created, true, forwarded.error);
    assert.match((await last(drafts)).raw, /Content-Type: text\/calendar; charset=utf-8; method=REQUEST;/);
  });
});
