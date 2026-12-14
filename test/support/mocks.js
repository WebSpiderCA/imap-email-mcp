// Test support: the mock IMAP server (hoodiecrow-imap) in two layouts, the capturing SMTP servers, the mailbox
// fixtures, and helpers that inspect or change the mock mailbox directly.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { SMTPServer } from 'smtp-server';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

export const hoodiecrow = require('hoodiecrow-imap');

// 30 INBOX messages: UID i, dated 2026-01-i, even ones read.
export function inbox() {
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
      // UIDs 4-9: originals for reply_all and quoting. The owner is me@example.com (EMAIL_FROM) and, in the replies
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
      // UID 11: no From or Reply-To, but a recipient other than you (B12, B3 N4)
      { raw: 'To: Dave <dave@example.com>\r\nCc: me@example.com\r\nSubject: no sender\r\nMessage-ID: <nosender@example.com>\r\n\r\nnote\r\n' },
    ],
  };
}

export const LAYOUTS = {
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

export async function startImap(layout, extraPlugins = []) {
  const server = hoodiecrow({ storage: LAYOUTS[layout].storage(), plugins: [...LAYOUTS[layout].plugins, ...extraPlugins] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/**
 * A mock IMAP server for one account of several (B21): it accepts only `user` (and testuser, for inspect), recording
 * each LOGIN and counting connections. `plugins` are added to the layout's.
 */
export async function accountImap(layout, user, password, plugins = []) {
  const logins = [];
  const server = hoodiecrow({
    storage: LAYOUTS[layout].storage(),
    plugins: [...LAYOUTS[layout].plugins, recordCommands(['LOGIN'], logins), ...plugins],
    users: { [user]: { password }, testuser: { password: 'testpass' } },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const state = { server, logins, connections: 0, port: server.address().port };
  server.server.on('connection', () => state.connections++);
  return state;
}

/**
 * A capturing SMTP server. rejectData refuses every message at DATA; rejectRcpt lists addresses refused at RCPT TO
 * (550); onMessage runs before a message is accepted.
 * starttls offers STARTTLS and secure starts in TLS (both with smtp-server's built-in certificate); auths records each
 * AUTH and whether the connection was encrypted then.
 */
export async function startSmtp({ rejectData = false, rejectRcpt = [], onMessage, starttls = false, secure = false } = {}) {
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

export async function inspect(port, folder) {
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
export async function appendRaw(port, folder, raw, flags = ['\\Draft', '\\Seen']) {
  const c = new ImapFlow({ host: '127.0.0.1', port, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
  await c.connect();
  try {
    await c.append(folder, raw, flags);
  } finally {
    await c.logout();
  }
}

/** An IMAP command handler that answers NO when `when(data)` holds, for a hoodiecrow plugin. */
export const refuse = (command, when = () => true) => (server) => {
  const original = server.getCommandHandler(command);
  server.setCommandHandler(command, (connection, parsed, data, callback) => {
    if (when(data)) {
      connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'No' }] }, command, parsed, data);
      return callback();
    }
    return original(connection, parsed, data, callback);
  });
};

/** A hoodiecrow plugin that pushes the text of each of `commands` the server receives into `into`, as sent. */
export const recordCommands = (commands, into) => (server) => {
  for (const command of commands) {
    const original = server.getCommandHandler(command);
    if (!original) continue;
    server.setCommandHandler(command, (connection, parsed, data, callback) => {
      into.push(String(data));
      return original(connection, parsed, data, callback);
    });
  }
};

export const MUTATING_COMMANDS = ['UID STORE', 'UID MOVE', 'UID COPY', 'UID EXPUNGE', 'STORE', 'MOVE', 'COPY', 'EXPUNGE'];

/**
 * A hoodiecrow plugin for a server that sends an unsolicited FETCH during a command, as one does when another client
 * flags a message meanwhile (RFC 3501 §7.4.2; 2.3 audit, ST1 and ST2): while `state.row` is `{ seq, uid }`, each UID
 * FETCH whose text matches `state.when` (default: ENVELOPE, a listing's fetch) is preceded by `* <seq> FETCH (UID <uid>
 * FLAGS (\Flagged))`, without the UID when `uid` is undefined.
 */
export const unsolicitedFetch = (state) => (server) => {
  const original = server.getCommandHandler('UID FETCH');
  server.setCommandHandler('UID FETCH', (connection, parsed, data, callback) => {
    if (state.row && (state.when ?? /ENVELOPE/i).test(String(data))) {
      const { seq, uid } = state.row;
      const items = [...(uid === undefined ? [] : [{ type: 'ATOM', value: 'UID' }, uid]), { type: 'ATOM', value: 'FLAGS' }, [{ type: 'ATOM', value: '\\Flagged' }]];
      connection.send({ tag: '*', attributes: [seq, { type: 'ATOM', value: 'FETCH' }, items] }, 'UID FETCH', parsed, data);
    }
    return original(connection, parsed, data, callback);
  });
};

/**
 * A hoodiecrow plugin for a server that greets and then stops answering (2.3 audit, AC1): while `state.stalled`, each
 * of `commands` the server receives is never answered, so the client waits on it until a timeout.
 */
export const stall = (commands, state) => (server) => {
  for (const command of commands) {
    const original = server.getCommandHandler(command);
    if (!original) continue;
    server.setCommandHandler(command, (connection, parsed, data, callback) => {
      if (!state.stalled) return original(connection, parsed, data, callback);
      // Never answered; the connection stays open until the client gives up.
      return undefined;
    });
  }
};

// B6: listing and search. Its own mailbox per layout, so the shared fixtures above stay as they are.
export const mime = (type, parts) =>
  `MIME-Version: 1.0\r\nContent-Type: multipart/${type}; boundary="BB"\r\n\r\n` + parts.map((p) => `--BB\r\n${p}\r\n`).join('') + '--BB--\r\n';

/** A temp tree with ATTACHMENT_DIR at <base>/a/b/att; `fn(dir, base)`, then the tree is removed. */
export function attachmentRoot() {
  const base = mkdtempSync(join(tmpdir(), 'imap-mcp-b9-'));
  const dir = join(base, 'a', 'b', 'att');
  mkdirSync(dir, { recursive: true });
  return { base, dir };
}

/** A filename parameter as an RFC 2047 encoded word, so any character (a backslash, a newline) reaches the parser. */
export const encodedWord = (s) => `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`;

/** A raw message's attachments as mailparser reads them, each with the type its part declares (mailparser guesses one from the name for application/octet-stream). */
export async function attachmentsOf(raw) {
  return (await simpleParser(raw)).attachments.map((a) => ({ filename: a.filename, contentType: a.headers.get('content-type')?.value, content: a.content }));
}
