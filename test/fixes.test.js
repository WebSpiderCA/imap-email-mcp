// End-to-end tests: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { SMTPServer } from 'smtp-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, loadConfig, SERVER_ID_NAME_CHARS, validateConfig } from '../server.js';

const require = createRequire(import.meta.url);
const hoodiecrow = require('hoodiecrow-imap');

// 30 INBOX messages: UID i, dated 2026-01-i, even ones read.
function inbox() {
  const messages = [];
  for (let i = 1; i <= 30; i++) {
    const day = String(i).padStart(2, '0');
    messages.push({
      raw:
        `From: Sender ${i} <sender${i}@example.com>\r\nTo: me@example.com\r\nSubject: Message ${i}\r\n` +
        `Message-ID: <msg${i}@example.com>\r\nDate: ${new Date(`2026-01-${day}T12:00:00Z`).toUTCString()}\r\n` +
        (i === 3 ? 'Reply-To: Replies <replies@example.com>\r\nReferences: <root@example.com> <parent@example.com>\r\n' : '') +
        (i === 5 ? 'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>world</b> ' + 'x'.repeat(500) + '</p>' : `\r\nBody of message ${i}. ` + 'y'.repeat(i === 4 ? 5000 : 10)),
      flags: i % 2 === 0 ? ['\\Seen'] : [],
      internaldate: new Date(`2026-01-${day}T12:00:00Z`),
    });
  }
  // A message another client flagged \Deleted but never expunged: must survive every operation.
  messages.push({ raw: 'Subject: pending purge\r\nMessage-ID: <pending@example.com>\r\n\r\nkeep me', flags: ['\\Deleted'] });
  return { messages };
}

// Messages that real mailboxes contain and the INBOX fixture doesn't.
const BIG_BODY = 'z'.repeat(120000);
// One more code point than a reply quotes, each outside the BMP (two UTF-16 code units): base64, so the raw is ASCII.
const ASTRAL_BODY = Buffer.from('\u{1F600}'.repeat(50001)).toString('base64').replace(/.{76}/g, '$&\r\n');
function oddFolder() {
  return {
    messages: [
      // UID 1: an unparsable Date header (common in spam and old clients)
      { raw: 'From: a@example.com\r\nSubject: bad date\r\nDate: soon\r\nMessage-ID: <bad@example.com>\r\n\r\nx' },
      // UID 2: a Reply-To whose display name looks like another address
      {
        raw:
          'From: Original <a@original.example>\r\nReply-To: "X, Y <evil@attacker.example>" <a@original.example>\r\n' +
          'Subject: tricky name\r\nMessage-ID: <tricky@example.com>\r\n\r\nhello',
      },
      // UID 3: a body larger than the max_chars ceiling
      { raw: `Subject: huge\r\nMessage-ID: <huge@example.com>\r\n\r\n${BIG_BODY}` },
      // UIDs 4-9: originals for replies. The owner is me@example.com (EMAIL_FROM) and, in the replies
      // tests, alias@example.com (SMTP_USER), in any case.
      {
        raw:
          'From: Sam <sam@example.com>\r\nReply-To: Sam Lists <sam.reply@example.com>\r\n' +
          'To: Me <ME@Example.com>, Alice <alice@example.com>, sam.reply@example.com\r\n' +
          'Cc: alias@example.com, Bob <bob@example.com>, ALICE@example.com, Carol <carol@example.com>\r\n' +
          'Subject: plans\r\nDate: Tue, 02 Jun 2026 09:30:00 +0000\r\nMessage-ID: <plans@example.com>\r\n\r\n' +
          'Line one\r\n\r\nLine three\r\n',
      },
      {
        raw:
          'From: Sam <sam@example.com>\r\nTo: me@example.com\r\nSubject: html original\r\n' +
          'Date: Tue, 02 Jun 2026 09:30:00 +0000\r\nMessage-ID: <htmlorig@example.com>\r\nMIME-Version: 1.0\r\n' +
          'Content-Type: multipart/alternative; boundary="b1"\r\n\r\n' +
          '--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nWatch <script>alert(1)</script> & "this"\r\n' +
          '--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n' +
          '<p>ORIGINAL-HTML-MARKER <img src="http://tracker.example/x.png"></p>\r\n--b1--\r\n',
      },
      {
        raw:
          'From: Me <me@example.com>\r\nTo: ME@example.com\r\nCc: Dave <dave@example.com>, Erin <erin@example.com>\r\n' +
          'Subject: from me\r\nMessage-ID: <fromme@example.com>\r\n\r\nnote\r\n',
      },
      {
        raw:
          'From: me@example.com\r\nTo: alias@example.com\r\nCc: Me <ME@EXAMPLE.COM>\r\n' +
          'Subject: all me\r\nMessage-ID: <allme@example.com>\r\n\r\nnote\r\n',
      },
      {
        raw:
          'From: long@example.com\r\nSubject: long original\r\nMessage-ID: <long@example.com>\r\n\r\n' +
          `${'q'.repeat(99)}\r\n`.repeat(600),
      },
      {
        raw:
          'From: Original <a@original.example>\r\n' +
          'To: "X, Y <evil@attacker.example>" <to@original.example>, Me <me@example.com>\r\n' +
          'Cc: "Z <evil2@attacker.example>, W" <cc@original.example>\r\n' +
          'Subject: tricky all\r\nMessage-ID: <trickyall@example.com>\r\n\r\nhello\r\n',
      },
      // UID 10: a long original outside the BMP, for the quote's cap in code points
      {
        raw:
          'From: astral@example.com\r\nSubject: astral original\r\nMessage-ID: <astral@example.com>\r\nMIME-Version: 1.0\r\n' +
          `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${ASTRAL_BODY}\r\n`,
      },
      // UID 11: no From or Reply-To, but a recipient other than you
      { raw: 'To: Dave <dave@example.com>\r\nCc: me@example.com\r\nSubject: no sender\r\nMessage-ID: <nosender@example.com>\r\n\r\nnote\r\n' },
    ],
  };
}

const LAYOUTS = {
  gmail: {
    plugins: ['SPECIAL-USE', 'UIDPLUS', 'MOVE'],
    storage: () => ({
      INBOX: inbox(),
      '': {
        separator: '/',
        folders: {
          '[Gmail]': {
            flags: ['\\Noselect'],
            folders: {
              Drafts: { 'special-use': '\\Drafts' },
              'Sent Mail': { 'special-use': '\\Sent' },
              Trash: { 'special-use': '\\Trash' },
            },
          },
          Archive: {},
          Odd: oddFolder(),
        },
      },
    }),
    drafts: '[Gmail]/Drafts',
    sent: '[Gmail]/Sent Mail',
    trash: '[Gmail]/Trash',
    archive: 'Archive',
    odd: 'Odd',
  },
  plain: {
    plugins: [],
    storage: () => ({
      INBOX: inbox(),
      'INBOX.': {
        separator: '.',
        folders: {
          Drafts: { messages: [{ raw: 'Subject: other draft\r\n\r\nx', flags: ['\\Draft', '\\Deleted'] }] },
          Sent: {},
          Trash: {},
          Archive: {},
          Odd: oddFolder(),
        },
      },
    }),
    drafts: 'INBOX.Drafts',
    sent: 'INBOX.Sent',
    trash: 'INBOX.Trash',
    archive: 'INBOX.Archive',
    odd: 'INBOX.Odd',
  },
};

async function startImap(layout, extraPlugins = []) {
  const server = hoodiecrow({ storage: LAYOUTS[layout].storage(), plugins: [...LAYOUTS[layout].plugins, ...extraPlugins] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/**
 * A capturing SMTP server. rejectData refuses every message at DATA; rejectRcpt lists addresses refused at RCPT TO
 * (550); onMessage runs before a message is accepted.
 * starttls offers STARTTLS and secure starts in TLS (both with smtp-server's built-in certificate); auths records each
 * AUTH and whether the connection was encrypted then.
 */
async function startSmtp({ rejectData = false, rejectRcpt = [], onMessage, starttls = false, secure = false } = {}) {
  const received = [];
  const auths = [];
  const server = new SMTPServer({
    secure,
    authOptional: true,
    allowInsecureAuth: true,
    disabledCommands: starttls ? [] : ['STARTTLS'],
    logger: false,
    onAuth(auth, session, cb) {
      auths.push({ user: auth.username, secure: session.secure });
      cb(null, { user: auth.username });
    },
    onRcptTo(address, session, cb) {
      if (rejectRcpt.includes(address.address)) return cb(Object.assign(new Error('No such user'), { responseCode: 550 }));
      cb();
    },
    onData(stream, session, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => {
        if (rejectData) return cb(Object.assign(new Error('Message refused'), { responseCode: 554 }));
        onMessage?.();
        received.push({ envelope: session.envelope, raw: Buffer.concat(chunks).toString() });
        cb();
      });
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, received, auths, port: server.server.address().port };
}

/**
 * A bare SMTP server for the failures smtp-server can't stage: 'drop-after-data' reads the whole message (through the
 * final ".") and drops the connection without a reply; 'drop-before-data' drops it on DATA; 'refuse-rcpt' answers
 * RCPT TO with 550. `messages` counts the whole messages that arrived.
 */
async function startFailingSmtp(fail) {
  const state = { messages: 0, commands: [] };
  const server = createNetServer((socket) => {
    let buf = '';
    let inData = false;
    socket.on('error', () => {});
    socket.write('220 test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end === -1) return;
          buf = buf.slice(end + 5);
          inData = false;
          state.messages++;
          if (fail === 'drop-after-data') return void socket.destroy();
          socket.write('250 OK\r\n');
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i === -1) return;
        const verb = buf.slice(0, i).split(' ')[0].toUpperCase();
        buf = buf.slice(i + 2);
        state.commands.push(verb);
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250 test\r\n');
        else if (verb === 'RCPT') socket.write(fail === 'refuse-rcpt' ? '550 No such user\r\n' : '250 OK\r\n');
        else if (verb === 'DATA') {
          if (fail === 'drop-before-data') return void socket.destroy();
          inData = true;
          socket.write('354 Go ahead\r\n');
        } else if (verb === 'QUIT') return void socket.end('221 Bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, state, port: server.address().port };
}

async function connectMcp(env) {
  const server = createServer(loadConfig(env));
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function call(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content[0].text;
  if (res.isError) return { error: text };
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `s` cut after 80 grapheme clusters (an emoji or an accented letter is never split), "..." marking a cut. */
function cut80(s) {
  let n = 0;
  // The segments are found as the loop asks for them, so a long string is never split whole.
  for (const { index } of GRAPHEMES.segment(s)) {
    if (n++ === 80) return `${s.slice(0, index)}...`;
  }
  return s;
}

/**
 * An argument as a failure message shows it: a string JSON-quoted and a number or bigint as written (`-0` as -0, a
 * bigint with its n), each cut at 80 grapheme clusters before escaping; a boolean or undefined as itself. null,
 * arrays, objects, functions and symbols are shown only by kind: an object or function could carry a user toString
 * that throws while the message is built, and a symbol can't be put in a template string. String(v) is reached only
 * for undefined, number, bigint and boolean.
 */
function showArg(v) {
  if (typeof v === 'string') return JSON.stringify(cut80(v));
  if (v === null) return '<null>';
  if (Array.isArray(v)) return '<array>';
  if (typeof v === 'object' || typeof v === 'function' || typeof v === 'symbol') return `<${typeof v}>`;
  if (typeof v === 'bigint') return `${cut80(String(v))}n`;
  if (typeof v === 'number') return cut80(Object.is(v, -0) ? '-0' : String(v));
  return String(v);
}

async function inspect(port, folder) {
  const c = new ImapFlow({ host: '127.0.0.1', port, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
  await c.connect();
  try {
    await c.mailboxOpen(folder, { readOnly: true });
    const out = [];
    const status = await c.status(folder, { messages: true });
    if (status.messages) {
      for await (const m of c.fetch('1:*', { uid: true, flags: true, source: true })) {
        out.push({ uid: m.uid, flags: [...m.flags], parsed: await simpleParser(m.source), raw: m.source.toString() });
      }
    }
    return out;
  } finally {
    await c.logout();
  }
}

/** Store a message as another mail client would (APPEND), for drafts create_draft can't make. */
async function appendRaw(port, folder, raw, flags = ['\\Draft', '\\Seen']) {
  const c = new ImapFlow({ host: '127.0.0.1', port, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
  await c.connect();
  try {
    await c.append(folder, raw, flags);
  } finally {
    await c.logout();
  }
}

/** An IMAP command handler that answers NO when `when(data)` holds, for a hoodiecrow plugin. */
const refuse = (command, when = () => true) => (server) => {
  const original = server.getCommandHandler(command);
  server.setCommandHandler(command, (connection, parsed, data, callback) => {
    if (when(data)) {
      connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'No' }] }, command, parsed, data);
      return callback();
    }
    return original(connection, parsed, data, callback);
  });
};

function envFor(imapPort, extra = {}) {
  return {
    IMAP_HOST: '127.0.0.1',
    IMAP_PORT: String(imapPort),
    IMAP_TLS: 'false',
    IMAP_USER: 'testuser',
    IMAP_PASSWORD: 'testpass',
    EMAIL_FROM: 'Me <me@example.com>',
    ...extra,
  };
}

/** A hoodiecrow plugin that pushes the text of each of `commands` the server receives into `into`, as sent. */
const recordCommands = (commands, into) => (server) => {
  for (const command of commands) {
    const original = server.getCommandHandler(command);
    if (!original) continue;
    server.setCommandHandler(command, (connection, parsed, data, callback) => {
      into.push(String(data));
      return original(connection, parsed, data, callback);
    });
  }
};

describe('test helpers', () => {


  it('showArg cuts strings, numbers and bigints at 80 grapheme clusters and shows -0', () => {
    assert.equal(showArg('a'.repeat(80)), JSON.stringify('a'.repeat(80)));
    assert.equal(showArg('a'.repeat(81)), JSON.stringify(`${'a'.repeat(80)}...`));
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // one grapheme cluster, five code points
    assert.equal(showArg(family.repeat(81)), JSON.stringify(`${family.repeat(80)}...`), 'a ZWJ emoji is never split');
    assert.equal(showArg('e\u0301'.repeat(81)), JSON.stringify(`${'e\u0301'.repeat(80)}...`), 'nor a combining accent');
    assert.equal(showArg(10n ** 100n), `${'1'}${'0'.repeat(79)}...n`);
    assert.equal(showArg(12n), '12n');
    assert.equal(showArg(-0), '-0');
    assert.equal(showArg(1e21), '1e+21');
    assert.equal(showArg(undefined), 'undefined');
    assert.equal(showArg(null), '<null>');
    assert.equal(showArg(Symbol('s')), '<symbol>');
    assert.equal(showArg({ toString() { throw new Error('no'); } }), '<object>');
    assert.equal(showArg('x'.repeat(1e6)).length, 85, 'a long string is cut, not spread whole');
  });
});

describe('SMTP failure after the message was handed over', () => {
  let imap;
  let port;
  before(async () => {
    imap = await startImap('gmail');
    port = imap.address().port;
  });
  after(async () => {
    await new Promise((resolve) => imap.close(resolve));
  });
  /** `fn(mcp, smtp)` with an MCP client sending through a startFailingSmtp(fail) server. */
  async function through(fail, fn) {
    const smtp = await startFailingSmtp(fail);
    const mcp = await connectMcp(envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false' }));
    try {
      await fn(mcp, smtp);
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  }

  it('a refusal before DATA, or a connection dropped on DATA, stays a plain error (nothing was handed over)', async () => {
    for (const fail of ['refuse-rcpt', 'drop-before-data']) {
      await through(fail, async (mcp, smtp) => {
        const sent = await call(mcp, 'send_email', { to: 'a@example.com', subject: `d13 ${fail}`, body: 'x' });
        assert.ok(sent.error, JSON.stringify(sent));
        assert.doesNotMatch(sent.error, /unknown whether/, fail);
        if (fail === 'refuse-rcpt') assert.match(sent.error, /550 No such user/);
        assert.equal(smtp.state.messages, 0, `${fail}: no message reached the server`);
        assert.ok(!smtp.state.commands.includes('DATA') || fail === 'drop-before-data', fail);
      });
    }
  });

  it('a reply refusing the message after its data is a plain error too: the server said it was not taken', async () => {
    const refusing = await startSmtp({ rejectData: true });
    const mcp = await connectMcp(envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(refusing.port), SMTP_SECURE: 'false' }));
    try {
      const sent = await call(mcp, 'send_email', { to: 'a@example.com', subject: 'd13 refused', body: 'x' });
      assert.match(sent.error, /Message refused/);
      assert.doesNotMatch(sent.error, /unknown whether/);
    } finally {
      await mcp.close();
      await new Promise((resolve) => refusing.server.close(resolve));
    }
  });
});

describe('provider compatibility: IMAP ID and Proton Mail Bridge', () => {
  /** A hoodiecrow plugin recording the field list of each ID command the server receives (null for NIL). */
  const recordIds = (ids) => (server) => {
    const original = server.getCommandHandler('ID');
    server.setCommandHandler('ID', (connection, parsed, data, callback) => {
      const list = parsed.attributes?.[0];
      ids.push(Array.isArray(list) ? list.map((a) => a?.value ?? null) : null);
      connection.sentId = true;
      if (original) return original(connection, parsed, data, callback);
      connection.send({ tag: parsed.tag, command: 'OK', attributes: [{ type: 'TEXT', value: 'ID completed' }] }, 'ID', parsed, data);
      return callback();
    });
  };

  /** A gmail-layout server with `plugins` and hoodiecrow `options` (its `id` is the server's ID), and an SMTP server. */
  async function withServers(plugins, options, fn, env = {}) {
    const imap = hoodiecrow({ storage: LAYOUTS.gmail.storage(), plugins: [...LAYOUTS.gmail.plugins, ...plugins], ...options });
    await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
    const port = imap.address().port;
    const smtp = await startSmtp();
    // SMTP_SAVE_SENT is left at its default, auto; the SMTP host (127.0.0.1) is none of the providers that file sent mail.
    const mcp = await connectMcp(envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false', ...env }));
    try {
      await fn(mcp, port, smtp);
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  }

  /** An ID field list as an object, checking each field appears once (the list is pairs, in no set order). */
  const idFields = (list) => {
    assert.ok(Array.isArray(list) && list.length % 2 === 0, `an ID field list is name/value pairs, got ${JSON.stringify(list)}`);
    const pairs = [];
    for (let i = 0; i < list.length; i += 2) pairs.push([list[i], list[i + 1]]);
    const fields = Object.fromEntries(pairs);
    assert.equal(Object.keys(fields).length, pairs.length, `no field twice: ${JSON.stringify(list)}`);
    return fields;
  };

  /**
   * Like 163.com, which refuses SELECT and EXAMINE: each of `commands` is refused on a connection that hasn't sent ID.
   * It notes the ID itself (wrapping the server's ID handler, when it has one), so it needs no other plugin.
   */
  const requireId = (...commands) => (server) => {
    const id = server.getCommandHandler('ID');
    if (id) {
      server.setCommandHandler('ID', (connection, parsed, data, callback) => {
        connection.sentId = true;
        return id(connection, parsed, data, callback);
      });
    }
    for (const command of commands) {
      const original = server.getCommandHandler(command);
      assert.equal(typeof original, 'function', `the mock server has a ${command} handler to wrap`);
      server.setCommandHandler(command, (connection, parsed, data, callback) => {
        if (connection.sentId) return original(connection, parsed, data, callback);
        connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'Unsafe Login. Please contact kefu@188.com for help' }] }, command, parsed, data);
        return callback();
      });
    }
  };

  it('a server advertising ID receives exactly the name and the version, before any folder is opened', async () => {
    const { VERSION } = await import('../server.js');
    const ids = [];
    // Every command the four tools send that opens or lists anything is refused before ID: LIST (list_folders,
    // and the Drafts lookup), SELECT and EXAMINE (list_emails, list_drafts), APPEND (create_draft).
    await withServers(['ID', recordIds(ids), requireId('SELECT', 'EXAMINE', 'LIST', 'APPEND')], {}, async (mcp, port) => {
      const res = await call(mcp, 'list_folders');
      assert.ok(!res.error, res.error);
      const listed = await call(mcp, 'list_emails', { folder: 'INBOX' });
      assert.ok(!listed.error, listed.error);
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'identified', body: 'x' });
      assert.ok((await call(mcp, 'list_drafts')).messages.some((m) => m.subject === 'identified'));
      assert.ok(ids.length >= 1, 'the client sent ID');
      for (const sent of ids) assert.deepEqual(idFields(sent), { name: 'imap-email-mcp', version: VERSION });
    });
  });

  it('a server that refuses SELECT before ID refuses a client that sends none', async () => {
    // The fixture above, proven to refuse: without the ID plugin no client sends ID, so SELECT gets NO.
    const imap = hoodiecrow({ storage: LAYOUTS.gmail.storage(), plugins: [...LAYOUTS.gmail.plugins, requireId('SELECT', 'LIST')] });
    await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
    const client = new ImapFlow({ host: '127.0.0.1', port: imap.address().port, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
    try {
      await client.connect();
      await assert.rejects(client.mailboxOpen('INBOX'));
      await assert.rejects(client.list(), 'LIST is refused too');
    } finally {
      await client.logout().catch(() => {});
      await new Promise((resolve) => imap.close(resolve));
    }
  });

  it('a server without ID gets no ID command', async () => {
    const ids = [];
    await withServers([recordIds(ids)], {}, async (mcp) => {
      const res = await call(mcp, 'list_folders');
      assert.ok(!res.error, res.error);
      assert.deepEqual(ids, []);
    });
  });
  const SKIPPED = 'skipped (provider files sent mail itself)';

  it('the Proton match: a one-field ID (sent again after LOGIN), any case, at the start after trimming, within the bound', async () => {
    // "proton" just fits in the first SERVER_ID_NAME_CHARS characters after the spaces, then just doesn't.
    const fits = SERVER_ID_NAME_CHARS - 'proton'.length;
    const cases = [
      { id: { name: 'Proton Mail Bridge' }, skipped: true, twice: true },
      { id: { name: 'PROTONMAIL BRIDGE', version: '1' }, skipped: true },
      { id: { name: '  proton mail bridge  ', version: '1' }, skipped: true },
      { id: { name: `${' '.repeat(fits)}proton`, version: '1' }, skipped: true },
      { id: { name: `${' '.repeat(fits + 1)}proton`, version: '1' }, skipped: false },
      { id: { name: 'Not Proton Mail Bridge', version: '1' }, skipped: false },
      { id: { name: `${'x'.repeat(fits)}proton`, version: '1' }, skipped: false },
      { id: { name: 'Dovecot (proto)', version: '1' }, skipped: false },
      { skipped: false }, // ID advertised, answered NIL: serverInfo is {}
    ];
    for (const [i, c] of cases.entries()) {
      const ids = [];
      await withServers(['ID', recordIds(ids)], c.id ? { id: c.id } : {}, async (mcp) => {
        const res = await call(mcp, 'send_email', { to: 'a@example.com', subject: `match ${i}`, body: 'x' });
        assert.equal(res.sent, true, res.error);
        assert.equal(res.sent_copy, c.skipped ? SKIPPED : `saved to "${LAYOUTS.gmail.sent}"`, `case ${i}`);
        if (c.twice) assert.equal(ids.length, 2, 'ID again after LOGIN, as imapflow does for a one-field answer');
        for (const sent of ids) assert.deepEqual(Object.keys(idFields(sent)).sort(), ['name', 'version']);
      });
    }
  });
});

describe('\\Deleted in any case after a refused expunge, and update_draft and UIDVALIDITY', () => {
  it('delete_email reports a message the server shows as \\deleted (lower case) as flagged, not unchanged', async () => {
    const lowerAfterRefusal = (s) => {
      s.setCommandHandler('UID EXPUNGE', (connection, parsed, data, callback) => {
        for (const m of s.getMailbox('INBOX').messages) m.flags = m.flags.map((f) => (f === '\\Deleted' ? '\\deleted' : f));
        connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'No' }] }, 'UID EXPUNGE', parsed, data);
        return callback();
      });
    };
    const imap = await startImap('gmail', [lowerAfterRefusal]);
    const mcp = await connectMcp(envFor(imap.address().port, { ALLOW_PERMANENT_DELETE: 'true' }));
    try {
      const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
      assert.equal(res.deleted, false, JSON.stringify(res));
      assert.equal(res.partial, true, 'flagged \\deleted is flagged');
      assert.match(res.source_message, /^flagged \\Deleted but not removed/);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });

  it('update_draft does not remove the old UID when Drafts changed UIDVALIDITY between the read and the remove', async () => {
    const D = LAYOUTS.gmail.drafts;
    let armed = false;
    const bumpOnSelect = (s) => {
      const original = s.getCommandHandler('SELECT');
      s.setCommandHandler('SELECT', (connection, parsed, data, callback) => {
        if (armed) {
          armed = false;
          s.getMailbox(D).uidvalidity += 1000;
        }
        return original(connection, parsed, data, callback);
      });
    };
    const imap = await startImap('gmail', [bumpOnSelect]);
    const port = imap.address().port;
    const mcp = await connectMcp(envFor(port));
    try {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'validity', body: 'x' });
      const old = (await inspect(port, D)).find((m) => m.parsed.subject === 'validity');
      armed = true;
      const res = await call(mcp, 'update_draft', { uid: old.uid, body: 'y' });
      assert.equal(res.updated, true, res.error);
      assert.equal(res.partial, true);
      assert.match(res.old_draft, /^not removed: the UIDVALIDITY of ".*" changed, so UID \d+ may now be another message \(do not retry/);
      const left = (await inspect(port, D)).find((m) => m.uid === old.uid);
      assert.ok(left && !left.flags.includes('\\Deleted'), 'nothing removed or flagged under the new UIDVALIDITY');
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

describe('replies and addresses', () => {
  let imap;
  let port;
  let mcp;
  const L = LAYOUTS.gmail;
  before(async () => {
    imap = await startImap('gmail');
    port = imap.address().port;
    mcp = await connectMcp(envFor(port));
  });
  after(async () => {
    await mcp.close();
    await new Promise((resolve) => imap.close(resolve));
  });
  const newest = async (subject) => (await inspect(port, L.drafts)).filter((m) => m.parsed.subject === subject && !m.flags.includes('\\Deleted')).at(-1);

  it('a reply that goes to a Reply-To other than the From says so', async () => {
    const res = await call(mcp, 'create_draft', { reply_to_uid: 3, body: 'x' });
    assert.deepEqual(res.reply_to_differs, { from: 'Sender 3 <sender3@example.com>', reply_to: 'Replies <replies@example.com>' });
    assert.equal((await call(mcp, 'create_draft', { reply_to_uid: 1, body: 'x' })).reply_to_differs, undefined, 'no Reply-To');
    assert.equal((await call(mcp, 'create_draft', { reply_to_uid: 3, to: 'x@example.com', body: 'x' })).reply_to_differs, undefined, 'an explicit to');
    const tools = (await mcp.listTools()).tools;
    assert.match(tools.find((t) => t.name === 'create_draft').inputSchema.properties.reply_to_uid.description, /reply_to_differs/);
  });

  it('send_email reports reply_to_differs too', async () => {
    const smtp = await startSmtp();
    const sender = await connectMcp(envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false', SMTP_SAVE_SENT: 'false' }));
    try {
      const res = await call(sender, 'send_email', { reply_to_uid: 3, body: 'x' });
      assert.equal(res.sent, true, res.error);
      assert.deepEqual(res.reply_to_differs, { from: 'Sender 3 <sender3@example.com>', reply_to: 'Replies <replies@example.com>' });
      assert.deepEqual(smtp.received.at(-1).envelope.rcptTo.map((r) => r.address), ['replies@example.com']);
    } finally {
      await sender.close();
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  });

  it('a blank to or cc is not given: a reply keeps its computed recipients', async () => {
    const res = await call(mcp, 'create_draft', { reply_to_uid: 4, reply_to_folder: L.odd, to: '  ', cc: '', body: 'x' });
    assert.ok(!res.error, res.error);
    assert.equal(res.to, 'Sam Lists <sam.reply@example.com>');
  });

  it('update_draft keeps every recipient of a repeated To, a group in Cc, and the Reply-To', async () => {
    await appendRaw(
      port,
      L.drafts,
      'From: me@example.com\r\nTo: one@example.com\r\nTo: Two <two@example.com>\r\nCc: Team: a@example.com, B <b@example.com>;\r\n' +
        'Reply-To: Desk <desk@example.com>\r\nSubject: kept recipients\r\nMessage-ID: <kept@example.com>\r\n\r\nbody\r\n'
    );
    const old = await newest('kept recipients');
    const res = await call(mcp, 'update_draft', { uid: old.uid, subject: 'kept recipients 2' });
    assert.equal(res.updated, true, res.error);
    const d = await newest('kept recipients 2');
    assert.deepEqual(d.parsed.to.value.map((a) => a.address), ['one@example.com', 'two@example.com']);
    assert.deepEqual(d.parsed.cc.value.map((a) => a.address), ['a@example.com', 'b@example.com']);
    assert.deepEqual(d.parsed.replyTo.value, [{ name: 'Desk', address: 'desk@example.com' }]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Small faults: a blank setting, a lost connection, a server that refuses.
// ---------------------------------------------------------------------------------------------------------------------

describe('update_draft appends before Drafts is opened read-write', () => {
  for (const layout of ['gmail', 'plain']) {
    const D = LAYOUTS[layout].drafts;
    it(`${layout}: the APPEND comes while Drafts is open read-only, the read-write SELECT after it`, async () => {
      const commands = [];
      const imap = await startImap(layout, [recordCommands(['SELECT', 'EXAMINE', 'APPEND'], commands)]);
      const mcp = await connectMcp(envFor(imap.address().port));
      try {
        const made = await call(mcp, 'create_draft', { to: 'x@example.com', subject: 'x1 order', body: 'one' });
        assert.ok(!made.error, made.error);
        // Without UIDPLUS there is no APPENDUID: the draft is found by its subject.
        const uid = made.uid ?? (await inspect(imap.address().port, D)).find((m) => m.parsed.subject === 'x1 order').uid;
        commands.length = 0;
        const res = await call(mcp, 'update_draft', { uid, body: 'two' });
        assert.equal(res.updated, true, JSON.stringify(res));
        assert.equal(res.old_draft, layout === 'gmail' ? 'removed' : 'flagged \\Deleted, not removed (your mail client will purge it)');
        const verbs = commands.map((c) => /^\S+ (SELECT|EXAMINE|APPEND) /i.exec(c)?.[1].toUpperCase());
        const append = verbs.indexOf('APPEND');
        assert.ok(append > 0, commands.join(' | '));
        // imapflow filters APPEND's flags by PERMANENTFLAGS only when the target is selected read-write.
        assert.equal(verbs.slice(0, append).at(-1), 'EXAMINE', `Drafts open read-only at the APPEND: ${commands.join(' | ')}`);
        assert.ok(verbs.slice(append + 1).includes('SELECT'), `opened read-write after it: ${commands.join(' | ')}`);
        const stored = (await inspect(imap.address().port, D)).find((m) => m.parsed.subject === 'x1 order' && m.parsed.text.trim() === 'two');
        assert.ok(stored.flags.includes('\\Draft'), stored.flags.join(' '));
      } finally {
        await mcp.close();
        await new Promise((resolve) => imap.close(resolve));
      }
    });
  }

  it('a refused read-write open after the APPEND keeps the new version and reports the old one left (partial)', async () => {
    const imap = await startImap('gmail', [refuse('SELECT', (data) => /Drafts/i.test(String(data)))]);
    const mcp = await connectMcp(envFor(imap.address().port));
    try {
      const made = await call(mcp, 'create_draft', { to: 'x@example.com', subject: 'x1 refused', body: 'one' });
      assert.ok(!made.error, made.error);
      const res = await call(mcp, 'update_draft', { uid: made.uid, body: 'two' });
      assert.equal(res.updated, true, JSON.stringify(res));
      assert.equal(res.partial, true);
      assert.equal(res.old_draft, 'still in Drafts: the new version was saved, but Drafts could not be opened read-write to remove the old one (the server said "No") (do not retry)');
      const drafts = await inspect(imap.address().port, LAYOUTS.gmail.drafts);
      assert.deepEqual(drafts.filter((m) => /x1 refused/.test(m.parsed.subject)).map((m) => m.parsed.text.trim()).sort(), ['one', 'two']);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });

  it('a connection lost at the read-write open after the APPEND is partial too, not an error that invites a retry', async () => {
    let armed = false;
    const dropped = [];
    const dropSelect = (server) => {
      const original = server.getCommandHandler('SELECT');
      server.setCommandHandler('SELECT', (connection, parsed, data, callback) => {
        if (!armed || !/Drafts/i.test(String(data))) return original(connection, parsed, data, callback);
        dropped.push(String(data));
        connection.socket.destroy();
        return callback();
      });
    };
    const imap = await startImap('gmail', [dropSelect]);
    const mcp = await connectMcp(envFor(imap.address().port));
    try {
      const made = await call(mcp, 'create_draft', { to: 'x@example.com', subject: 'x1 dropped', body: 'one' });
      assert.ok(!made.error, made.error);
      armed = true;
      const res = await call(mcp, 'update_draft', { uid: made.uid, body: 'two' });
      assert.equal(dropped.length, 1, `the read-write open was dropped: ${JSON.stringify(dropped)}`);
      assert.ok(!res.error, JSON.stringify(res));
      assert.equal(res.updated, true, JSON.stringify(res));
      assert.equal(res.partial, true);
      assert.match(res.old_draft, /^still in Drafts: the new version was saved, but Drafts could not be opened read-write/);
      const drafts = await inspect(imap.address().port, LAYOUTS.gmail.drafts);
      assert.deepEqual(drafts.filter((m) => /x1 dropped/.test(m.parsed.subject)).map((m) => m.parsed.text.trim()).sort(), ['one', 'two']);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

// A reply's IDs, and update_draft's removal. INBOX: UID 1 has a 1,200-character Message-ID, also in its References;
// UID 2 has 25 References; UID 3's Message-ID and References are UTF-8 (RFC 6532).
describe('plain layout: replies and update_draft', () => {
  const LONG = `<${'l'.repeat(1200)}@example.com>`;
  const refs = Array.from({ length: 25 }, (_, i) => `<r-${i}@example.com>`);
  let imap;
  let port;
  let mcp;
  before(async () => {
    const storage = LAYOUTS.plain.storage();
    storage.INBOX = {
      messages: [
        { raw: `From: a@example.com\r\nSubject: long id\r\nMessage-ID: ${LONG}\r\nReferences: <root@example.com>\r\n ${LONG}\r\n <p@example.com>\r\n\r\nhi\r\n` },
        { raw: `From: b@example.com\r\nSubject: deep\r\nMessage-ID: <o25@example.com>\r\nReferences: ${refs.join('\r\n ')}\r\n\r\nhi\r\n` },
        // hoodiecrow serves a raw string's characters as bytes, so the UTF-8 is given as its bytes
        { raw: Buffer.from('From: c@example.com\r\nSubject: utf id\r\nMessage-ID: <caf\u00e9@example.com>\r\nReferences: <r\u00f6ot@example.com>\r\n\r\nhi\r\n').toString('latin1') },
      ],
    };
    imap = hoodiecrow({ storage });
    await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
    port = imap.address().port;
    mcp = await connectMcp(envFor(port));
  });
  after(async () => {
    await mcp.close();
    await new Promise((resolve) => imap.close(resolve));
  });
  const drafts = async () => (await inspect(port, LAYOUTS.plain.drafts)).filter((m) => !m.flags.includes('\\Deleted'));
  const latest = async (subject) => (await drafts()).filter((m) => m.parsed.subject === subject).at(-1);
  const longest = (raw) => Math.max(...raw.split('\r\n').map((l) => Buffer.byteLength(l)));

  it('a reply leaves out a Message-ID over 900 characters, so no header line passes 998 bytes, on create_draft and update_draft', async () => {
    const res = await call(mcp, 'create_draft', { reply_to_uid: 1, body: 'ok' });
    assert.equal(res.created, true, JSON.stringify(res));
    const d = await latest('Re: long id');
    assert.ok(longest(d.raw) <= 998, `longest line ${longest(d.raw)}`);
    assert.equal(d.parsed.inReplyTo, undefined, 'the original\'s only ID is too long to name');
    assert.deepEqual(d.parsed.references, ['<root@example.com>', '<p@example.com>']);
    // A draft another client saved with the long ID in both headers
    await appendRaw(port, LAYOUTS.plain.drafts, `To: x@example.com\r\nSubject: stored long\r\nIn-Reply-To: ${LONG}\r\nReferences: <root@example.com> ${LONG}\r\n\r\nold\r\n`);
    const stored = await latest('stored long');
    const updated = await call(mcp, 'update_draft', { uid: stored.uid, body: 'new' });
    assert.equal(updated.updated, true, JSON.stringify(updated));
    const u = await latest('stored long');
    assert.ok(longest(u.raw) <= 998, `longest line ${longest(u.raw)}`);
    assert.equal(u.parsed.inReplyTo, undefined);
    assert.equal(u.parsed.references, '<root@example.com>');
  });

  it('a reply leaves out a Message-ID that holds an invisible format character', async () => {
    const { drafts } = LAYOUTS.plain;
    const ids = 'In-Reply-To: <a\u200Bb@example.com>\r\nReferences: <root@example.com> <a\u200Bb@example.com>';
    await appendRaw(port, drafts, Buffer.from(`To: x@example.com\r\nSubject: invisible\r\n${ids}\r\n\r\nold\r\n`));
    const updated = await call(mcp, 'update_draft', { uid: (await latest('invisible')).uid, body: 'new' });
    assert.equal(updated.updated, true, JSON.stringify(updated));
    const { parsed } = await latest('invisible');
    assert.deepEqual([parsed.inReplyTo, parsed.references], [undefined, '<root@example.com>']);
  });

  it('a reply keeps a non-ASCII Message-ID (RFC 6532) in In-Reply-To and References, on create_draft and update_draft', async () => {
    const res = await call(mcp, 'create_draft', { reply_to_uid: 3, body: 'ok' });
    assert.equal(res.created, true, JSON.stringify(res));
    const d = await latest('Re: utf id');
    const ids = ['<r\u00f6ot@example.com>', '<caf\u00e9@example.com>'];
    assert.deepEqual([d.parsed.inReplyTo, d.parsed.references], ['<caf\u00e9@example.com>', ids]);
    const updated = await call(mcp, 'update_draft', { uid: d.uid, body: 'new' });
    assert.equal(updated.updated, true, JSON.stringify(updated));
    const u = await latest('Re: utf id');
    assert.deepEqual([u.parsed.text.trim(), u.parsed.inReplyTo, u.parsed.references], ['new', '<caf\u00e9@example.com>', ids]);
  });

  it('a reply\'s References keeps the thread\'s root and the newest 19', async () => {
    const res = await call(mcp, 'create_draft', { reply_to_uid: 2, body: 'ok' });
    assert.equal(res.created, true, JSON.stringify(res));
    const d = await latest('Re: deep');
    assert.deepEqual(d.parsed.references, [refs[0], ...refs.slice(-18), '<o25@example.com>']);
    assert.equal(d.parsed.inReplyTo, '<o25@example.com>');
  });

  it('update_draft: a connection lost while the old draft is removed is partial, not an error', async () => {
    // The read-write SELECT of Drafts succeeds, then the connection drops before the old draft is flagged
    let armed = false;
    const dropAfterSelect = (server) => {
      const original = server.getCommandHandler('SELECT');
      server.setCommandHandler('SELECT', (connection, parsed, data, callback) => {
        if (!armed || !/Drafts/i.test(String(data))) return original(connection, parsed, data, callback);
        return original(connection, parsed, data, (...done) => {
          callback(...done);
          setImmediate(() => connection.socket.destroy());
        });
      });
    };
    const gmail = await startImap('gmail', [dropAfterSelect]);
    const client = await connectMcp(envFor(gmail.address().port));
    try {
      const made = await call(client, 'create_draft', { to: 'x@example.com', subject: 'lost remove', body: 'one' });
      assert.ok(!made.error, made.error);
      armed = true;
      const res = await call(client, 'update_draft', { uid: made.uid, body: 'two' });
      assert.ok(!res.error, JSON.stringify(res));
      assert.deepEqual([res.updated, res.partial], [true, true]);
      assert.match(res.old_draft, /^may still be in Drafts: the new version was saved, but removing the old one failed part-way \(the connection was lost, or the server failed\)/);
      const kept = (await inspect(gmail.address().port, LAYOUTS.gmail.drafts)).filter((m) => m.parsed.subject === 'lost remove');
      assert.deepEqual(kept.map((m) => m.parsed.text.trim()).sort(), ['one', 'two']);
    } finally {
      await client.close();
      await new Promise((resolve) => gmail.close(resolve));
    }
  });
});

describe('IMAP_HOST is trimmed like SMTP_HOST', () => {
  const base = { IMAP_USER: 'u', IMAP_PASSWORD: 'p' };

  it('a blank IMAP_HOST is missing', () => {
    for (const host of ['', '   ', '\t']) {
      assert.deepEqual(validateConfig(loadConfig({ ...base, IMAP_HOST: host })), ['Missing required environment variables: IMAP_HOST'], JSON.stringify(host));
    }
  });

  it('spaces around IMAP_HOST are left out', () => {
    assert.equal(loadConfig({ ...base, IMAP_HOST: '  mail.example.com\t' }).imap.host, 'mail.example.com');
  });
});
