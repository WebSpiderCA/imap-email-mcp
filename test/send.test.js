// The send group: send_email and send_draft, the Sent copy, and an SMTP failure after the message was handed over.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server), in the gmail layout ("/" separator, [Gmail]/... special-use folders,
// UIDPLUS and MOVE) only, as B18's send tests were.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SMTPServer } from 'smtp-server';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRaw } from '../src/lib/compose.js';
import { loadConfig } from '../src/lib/config.js';
import { sendMessage } from '../src/lib/smtpClient.js';
import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, refuse, startImap, startSmtp } from './support/mocks.js';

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

describe('send_draft after the send', () => {
  const run = async (plugins, test, { mutate } = {}) => {
    const imap = await startImap('gmail', plugins);
    const port = imap.address().port;
    const smtp = await startSmtp({ onMessage: () => mutate?.(imap) });
    const mcp = await connectMcp(
      envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false' })
    );
    try {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'partial', body: 'x' });
      const uid = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === 'partial').uid;
      const res = await call(mcp, 'send_draft', { uid });
      assert.ok(!res.error, res.error);
      assert.equal(res.sent, true, 'sent stays true: the message went out');
      assert.equal(smtp.received.length, 1);
      await test(res, (await inspect(port, LAYOUTS.gmail.drafts)).find((m) => m.uid === uid));
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  };

  it('reports a failed Sent copy as partial, and still removes the draft', async () => {
    await run([refuse('APPEND', (data) => /Sent Mail/.test(data))], (res, left) => {
      assert.equal(res.partial, true);
      assert.match(res.sent_copy, /^failed: /);
      assert.equal(res.draft, 'removed');
      assert.equal(left, undefined);
    });
  });

  it('a draft only flagged \\Deleted is not partial on its own, but is when the Sent copy failed too', async () => {
    const flagged = 'flagged \\Deleted, not removed (your mail client will purge it)';
    await run([refuse('UID EXPUNGE')], (res, left) => {
      assert.equal(res.partial, undefined, 'sent, and the draft flagged: nothing to report');
      assert.equal(res.draft, flagged);
      assert.ok(left?.flags.includes('\\Deleted'));
    });
    await run([refuse('UID EXPUNGE'), refuse('APPEND', (data) => /Sent Mail/.test(data))], (res) => {
      assert.equal(res.partial, true, 'the failed Sent copy makes it partial, flagged draft or not');
      assert.match(res.sent_copy, /^failed: /);
      assert.equal(res.draft, flagged);
    });
  });

  it('reports a draft the server would not flag as partial, "do not retry"', async () => {
    await run([refuse('UID STORE', (data) => /\\Deleted/i.test(data))], (res, left) => {
      assert.equal(res.partial, true);
      assert.equal(res.sent_copy, `saved to "${LAYOUTS.gmail.sent}"`);
      assert.match(res.draft, /^not removed: .*do not retry: it was sent/);
      assert.ok(left && !left.flags.includes('\\Deleted'));
    });
  });

  it('a connection lost while the sent draft is removed: it may still be there, never "the server refused" (2.3.2)', async () => {
    const doThenDrop = (server) => {
      const original = server.getCommandHandler('UID EXPUNGE');
      server.setCommandHandler('UID EXPUNGE', (connection, parsed, data, callback) => {
        connection.send = () => connection.socket.destroy();
        return original(connection, parsed, data, callback);
      });
    };
    await run([doThenDrop], (res, left) => {
      assert.equal(res.partial, true);
      assert.match(res.draft, /^may still be in Drafts: the connection was lost while it was being removed \(do not retry: it was sent; /);
      assert.equal(left, undefined, 'the server had removed it');
    });
  });

  it('does not remove a UID whose folder changed UIDVALIDITY during the send', async () => {
    const mutate = (imap) => {
      imap.getMailbox(LAYOUTS.gmail.drafts).uidvalidity += 1000;
    };
    await run([], (res, left) => {
      assert.equal(res.partial, true);
      assert.match(res.draft, /^not removed: the UIDVALIDITY of ".*" changed.*do not retry/);
      assert.ok(left && !left.flags.includes('\\Deleted'), 'nothing flagged under the new UIDVALIDITY');
    }, { mutate });
  });
});

describe('nodemailer content access', () => {
  it('buildRaw never reads a local file or fetches a URL, even when handed one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'imap-mcp-secret-'));
    const secretFile = join(dir, 'secret.txt');
    writeFileSync(secretFile, 'SECRET');
    try {
      const base = { from: 'me@example.com', to: 'x@example.com', subject: 's' };
      await assert.rejects(buildRaw({ ...base, text: { path: secretFile } }, { keepBcc: false }), /File access rejected/);
      await assert.rejects(buildRaw({ ...base, html: { path: secretFile } }, { keepBcc: false }), /File access rejected/);
      await assert.rejects(
        buildRaw({ ...base, attachments: [{ path: secretFile }] }, { keepBcc: false }),
        /File access rejected/
      );
      await assert.rejects(buildRaw({ ...base, text: { href: 'http://127.0.0.1:9/' } }, { keepBcc: false }), /Url access rejected/);
      for (const field of ['alternatives', 'attachments']) {
        await assert.rejects(buildRaw({ ...base, text: 't', [field]: [{ href: 'http://127.0.0.1:9/' }] }, { keepBcc: false }), /Url access rejected/i, field);
      }
      for (const field of ['alternatives', 'icalEvent', 'amp', 'watchHtml', 'raw']) {
        const value = field === 'alternatives' ? [{ path: secretFile }] : { path: secretFile };
        await assert.rejects(buildRaw({ ...base, text: 't', [field]: value }, { keepBcc: false }), /File access rejected/i, field);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sendMessage never reads a local file or fetches a URL, even when handed one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'imap-mcp-secret-'));
    const secretFile = join(dir, 'secret.txt');
    writeFileSync(secretFile, 'SECRET');
    const smtp = await startSmtp();
    try {
      const config = loadConfig(envFor(1, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false' }));
      const base = { from: 'me@example.com', to: 'x@example.com', subject: 's' };
      await assert.rejects(sendMessage(config, { ...base, text: { path: secretFile } }), /File access rejected/i);
      await assert.rejects(sendMessage(config, { ...base, text: 't', html: { href: 'http://127.0.0.1:9/' } }), /Url access rejected/i);
      await assert.rejects(sendMessage(config, { ...base, text: 't', attachments: [{ path: secretFile }] }), /File access rejected/i);
      await assert.rejects(sendMessage(config, { ...base, raw: { path: secretFile } }), /File access rejected/i);
      assert.equal(smtp.received.length, 0, 'nothing reached the SMTP server');
      await sendMessage(config, { ...base, text: 'plain' });
      assert.equal(smtp.received.length, 1, 'a text message is sent');
    } finally {
      await new Promise((resolve) => smtp.server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SMTP failure after the message was handed over (D13)', () => {
  const UNKNOWN = /^Error: The SMTP connection failed after the message was handed over \(.+\), so it is unknown whether it was sent\. Check the Sent folder .* before retrying: a retry may send it twice\.$/;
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
  const draftLeft = async (subject) =>
    (await inspect(port, LAYOUTS.gmail.drafts)).filter((m) => m.parsed.subject === subject && !m.flags.includes('\\Deleted'));

  it('send_email and send_draft: a connection dropped after the data, before the reply, is "unknown whether it was sent"', async () => {
    await through('drop-after-data', async (mcp, smtp) => {
      const sent = await call(mcp, 'send_email', { to: 'a@example.com', subject: 'd13 email', body: 'x' });
      assert.match(sent.error ?? JSON.stringify(sent), UNKNOWN);
      assert.equal(smtp.state.messages, 1, 'the whole message reached the server');
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'd13 draft', body: 'x' });
      const [draft] = await draftLeft('d13 draft');
      const res = await call(mcp, 'send_draft', { uid: draft.uid });
      assert.match(res.error ?? JSON.stringify(res), UNKNOWN);
      assert.equal(smtp.state.messages, 2);
      assert.equal((await draftLeft('d13 draft')).length, 1, 'the draft is left as it was');
      assert.ok(!(await inspect(port, LAYOUTS.gmail.sent)).some((m) => /^d13 /.test(m.parsed.subject)), 'no Sent copy');
    });
  });

  it('a refusal before DATA, or a connection dropped on DATA, stays a plain error (nothing was handed over)', async () => {
    for (const fail of ['refuse-rcpt', 'drop-before-data']) {
      await through(fail, async (mcp, smtp) => {
        const sent = await call(mcp, 'send_email', { to: 'a@example.com', subject: `d13 ${fail}`, body: 'x' });
        assert.ok(sent.error, JSON.stringify(sent));
        assert.doesNotMatch(sent.error, /unknown whether/, fail);
        if (fail === 'refuse-rcpt') assert.match(sent.error, /550 No such user/);
        await call(mcp, 'create_draft', { to: 'a@example.com', subject: `d13 draft ${fail}`, body: 'x' });
        const [draft] = await draftLeft(`d13 draft ${fail}`);
        const res = await call(mcp, 'send_draft', { uid: draft.uid });
        assert.ok(res.error && !/unknown whether/.test(res.error), `${fail}: ${res.error}`);
        assert.equal(smtp.state.messages, 0, `${fail}: no message reached the server`);
        assert.ok(!smtp.state.commands.includes('DATA') || fail === 'drop-before-data', fail);
      });
    }
  });

  it('send_email and send_draft list the recipients the SMTP server accepted and rejected', async () => {
    const smtp = await startSmtp({ rejectRcpt: ['nobody@example.com'] });
    const mcp = await connectMcp(envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false' }));
    try {
      const sent = await call(mcp, 'send_email', { to: 'a@example.com', cc: 'nobody@example.com', subject: 'd13 some', body: 'x' });
      assert.equal(sent.sent, true, sent.error);
      assert.deepEqual([sent.accepted, sent.rejected], [['a@example.com'], ['nobody@example.com']]);
      await call(mcp, 'create_draft', { to: 'nobody@example.com', bcc: 'b@example.com', subject: 'd13 some draft', body: 'x' });
      const [draft] = await draftLeft('d13 some draft');
      const res = await call(mcp, 'send_draft', { uid: draft.uid });
      assert.equal(res.sent, true, res.error);
      assert.deepEqual([res.accepted, res.rejected], [['b@example.com'], ['nobody@example.com']]);
      assert.equal(smtp.received.length, 2);
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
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

describe('2.1.1: send_draft after an unknown outcome (CS5) and its bounded fetch (CS9)', () => {
  it('a draft whose send ended "unknown whether it was sent" is refused from then on', async () => {
    const imap = await startImap('gmail');
    const port = imap.address().port;
    const smtp = await startFailingSmtp('drop-after-data');
    const mcp = await connectMcp(envFor(port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false' }));
    try {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'once', body: 'x' });
      const uid = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === 'once').uid;
      assert.match((await call(mcp, 'send_draft', { uid })).error, /unknown whether it was sent/);
      assert.equal(smtp.state.messages, 1);
      const again = await call(mcp, 'send_draft', { uid });
      assert.match(again.error, /^Error: Draft UID \d+ was sent earlier by this server and the SMTP connection failed after the server had it, so it is unknown whether it went out; it is not sent again/);
      assert.equal(smtp.state.messages, 1, 'not sent twice');
      // Another draft is not affected.
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'other', body: 'x' });
      const other = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === 'other').uid;
      assert.match((await call(mcp, 'send_draft', { uid: other })).error, /unknown whether it was sent/, 'tried, not refused');
      assert.equal(smtp.state.messages, 2);
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  });

  it('send_draft fetches at most 25 MiB + 1 byte of the source, whatever size the server reported', async () => {
    const fetches = [];
    const record = (s) => {
      const original = s.getCommandHandler('UID FETCH');
      s.setCommandHandler('UID FETCH', (connection, parsed, data, callback) => {
        fetches.push(String(data));
        return original(connection, parsed, data, callback);
      });
    };
    const imap = await startImap('gmail', [record]);
    const smtp = await startSmtp();
    const mcp = await connectMcp(envFor(imap.address().port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false' }));
    try {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'bounded', body: 'x' });
      const uid = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === 'bounded').uid;
      fetches.length = 0;
      assert.equal((await call(mcp, 'send_draft', { uid })).sent, true);
      const source = fetches.filter((f) => /BODY(\.PEEK)?\[\]/i.test(f));
      assert.ok(source.length >= 1, fetches.join('\n'));
      for (const f of source) assert.match(f, /BODY\.PEEK\[\]<0\.26214401>/i, f);
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

// 2.3 audit, AC2: nodemailer's "Invalid login: <the server's whole reply>" was the error, password and all.
describe('a refused SMTP login (2.3 audit, AC2)', () => {
  const PASS = 'Hunter2-Secret';
  let smtp;
  before(async () => {
    smtp = new SMTPServer({
      authOptional: false,
      disabledCommands: ['STARTTLS'],
      allowInsecureAuth: true,
      logger: false,
      onAuth(auth, session, cb) {
        const plain = Buffer.from(`\0${auth.username}\0${auth.password}`).toString('base64');
        const text = `bad credentials for ${auth.username}: ${auth.password.toUpperCase()} (${plain})\u001b[2J\r\nnext ${'x'.repeat(2000)}`;
        cb(Object.assign(new Error(text), { responseCode: 535 }));
      },
    });
    await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
  });
  after(() => new Promise((resolve) => smtp.close(resolve)));

  it('names the account and SMTP, replaces the password in any form, and is one line of at most 300 characters', async () => {
    const port = smtp.server.address().port;
    const config = { name: 'work', smtp: { host: '127.0.0.1', port, secure: false, requireTls: false, user: 'me', pass: PASS, rejectUnauthorized: true } };
    const err = await sendMessage(config, { from: 'me@example.com', to: 'you@example.com', subject: 's', text: 't' }).then(
      () => assert.fail('sent'),
      (e) => e
    );
    const prefix = 'Login failed for account "work" (SMTP): ';
    assert.ok(err.message.startsWith(`${prefix}535 bad credentials for me: [password] ([password]) [2J next xxx`), err.message);
    assert.equal([...err.message.slice(prefix.length)].length, 303, 'the server\'s text cut at 300, then "..."');
    assert.ok(err.message.endsWith('...'));
    assert.doesNotMatch(err.message, /hunter2|[\r\n\u001b]/i);
    assert.ok(!err.message.includes(Buffer.from(`\0me\0${PASS}`).toString('base64')));
  });

  it('through send_email: the same error, for the single account', async () => {
    const imap = await startImap('gmail');
    const port = smtp.server.address().port;
    const env = envFor(imap.address().port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false', SMTP_USER: 'me', SMTP_PASSWORD: PASS });
    const mcp = await connectMcp(env);
    try {
      const res = await call(mcp, 'send_email', { to: 'a@example.com', subject: 's', body: 'x' });
      assert.match(res.error, /^Error: Login failed for account "default" \(SMTP\): 535 bad credentials for me: \[password\] \(\[password\]\)/);
      assert.doesNotMatch(res.error, /hunter2/i);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

describe("a stored draft's recipient without an address, or with more than one reading (2.3.2)", () => {
  it('is refused and named, and nothing is sent or changed, until its field is given again', async () => {
    const { drafts } = LAYOUTS.gmail;
    const imap = await startImap('gmail');
    const { port } = imap.address();
    const smtp = await startSmtp();
    const mcp = await connectMcp(envFor(port, sendEnv(smtp)));
    try {
      for (const [cc, name] of [
        ['Bob, cat@x.com', 'Bob'],
        ['ann@x.com bob@x.com, cat@x.com', 'ann@x.com bob@x.com'],
        ['Team: Bob, cat@x.com;', 'Bob'],
        ['Bob @ Work <bob@x.com>, cat@x.com', 'Bob @ Work <bob@x.com>'],
        ['dan@x.com <bob@x.com>, cat@x.com', 'dan@x.com <bob@x.com>'],
        ['<bob@x.com> <dan@x.com>, cat@x.com', '<bob@x.com> <dan@x.com>'],
      ]) {
        const sent = smtp.received.length;
        await appendRaw(port, drafts, `From: me@example.com\r\nTo: ann@x.com\r\nCc: ${cc}\r\nSubject: typed\r\n\r\nx\r\n`);
        const stored = await inspect(port, drafts);
        const { uid } = stored.at(-1);
        const text = `Error: Draft UID ${uid} has "${name}" in cc, which can't be read as a recipient; `;
        const send = await call(mcp, 'send_draft', { uid });
        assert.ok(send.error?.startsWith(`${text}nothing was sent. Give update_draft cc again`), JSON.stringify(send));
        const update = await call(mcp, 'update_draft', { uid, body: 'y' });
        assert.ok(update.error?.startsWith(`${text}the draft is unchanged.`), JSON.stringify(update));
        assert.equal(smtp.received.length, sent);
        assert.deepEqual((await inspect(port, drafts)).map((m) => m.uid), stored.map((m) => m.uid));
        const fixed = await call(mcp, 'update_draft', { uid, cc: 'bob@x.com, cat@x.com' });
        assert.ok(!fixed.error, fixed.error);
        const res = await call(mcp, 'send_draft', { uid: fixed.new_uid });
        assert.deepEqual(res.accepted, ['ann@x.com', 'bob@x.com', 'cat@x.com'], res.error);
      }
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  });

  it('a name in quotes, a group and an empty group are sent as before', async () => {
    const imap = await startImap('gmail');
    const { port } = imap.address();
    const smtp = await startSmtp();
    const mcp = await connectMcp(envFor(port, sendEnv(smtp)));
    try {
      const headers = 'To: "Bob @ Work" <bob@x.com>\r\nCc: Team: ann@x.com, Cat <cat@x.com>;\r\nBcc: undisclosed-recipients:;\r\n';
      await appendRaw(port, LAYOUTS.gmail.drafts, `From: me@example.com\r\n${headers}Subject: named\r\n\r\nx\r\n`);
      const uid = (await inspect(port, LAYOUTS.gmail.drafts)).at(-1).uid;
      const res = await call(mcp, 'send_draft', { uid });
      assert.deepEqual(res.accepted, ['bob@x.com', 'ann@x.com', 'cat@x.com'], res.error);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  });
});
