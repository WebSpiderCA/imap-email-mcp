// The send group: send_email and send_draft, the Sent copy, and an SMTP failure after the message was handed over.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server), in the gmail layout ("/" separator, [Gmail]/... special-use folders,
// UIDPLUS and MOVE) only, as B18's send tests were.
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { SMTPServer } from 'smtp-server';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRaw } from '../src/lib/compose.js';
import { loadConfig } from '../src/lib/config.js';
import { sendMessage } from '../src/lib/smtpClient.js';
import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, refuse, startImap, startSmtp, stall } from './support/mocks.js';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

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
          socket.write(fail === 'refuse-message' ? '451 Try later\r\n' : '250 OK\r\n');
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i === -1) return;
        const verb = buf.slice(0, i).split(' ')[0].toUpperCase();
        buf = buf.slice(i + 2);
        state.commands.push(verb);
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250 test\r\n');
        else if (verb === 'MAIL') socket.write('250 OK\r\n'.repeat(fail === 'answer-twice' ? 2 : 1));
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
    const flagged = 'flagged \\Deleted, not removed (the server said "No") (your mail client will purge it)';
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

  it('replies out of step are unknown too, and a refused message is not', async () => {
    const message = { to: 'a@example.com', subject: 'd13 step', body: 'x' };
    await through('answer-twice', async (mcp, smtp) => {
      assert.match((await call(mcp, 'send_email', message)).error, UNKNOWN);
      // The client has its (wrong) answer before the server has read the message.
      for (let i = 0; i < 100 && !smtp.state.messages; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(smtp.state.messages, 1, 'the whole message reached the server');
    });
    await through('refuse-message', async (mcp) => {
      assert.match((await call(mcp, 'send_email', message)).error, /^Error: Message failed: 451 Try later$/);
    });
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

  it('at Gmail it adds that an app password is needed, but not when the server only wants fewer logins', async () => {
    const REFUSED = '535-5.7.8 Username and Password not accepted.';
    for (const [host, code, response, added] of [
      ['smtp.gmail.com', 535, REFUSED, true],
      [' SMTP.GoogleMail.com ', 535, REFUSED, true],
      ['smtp.gmail.com', 454, '454 4.7.0 Too many login attempts, please try again later.', false],
      ['smtp.example.com', 535, REFUSED, false],
    ]) {
      const sendMail = async () => {
        throw Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: code, response });
      };
      const patch = mock.method(nodemailer, 'createTransport', () => ({ sendMail, close: () => {}, on: () => {}, use: () => {} }));
      try {
        const config = { name: 'work', smtp: { host, port: 465, secure: true, user: 'me', pass: PASS, rejectUnauthorized: true } };
        await assert.rejects(sendMessage(config, { from: 'me@example.com', to: 'you@example.com', subject: 's', text: 't' }), {
          message: `Login failed for account "work" (SMTP): ${response}${added ? ' Gmail needs an app password (2-step verification on); see the README' : ''}`,
        });
      } finally {
        patch.mock.restore();
      }
    }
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

// FIX-B56: only the first result's "do not retry" stood between a sent draft left in Drafts and a second send.
describe('a sent draft is never sent again by the same process (FIX-B56)', () => {
  const { drafts } = LAYOUTS.gmail;
  const SENT_BEFORE =
    /^Error: Draft UID \d+ was already sent by this server at \d{4}-\d\d-\d\dT[\d:.]+Z \(the same message, by its UID or byte for byte\); it is not sent again\. The copy left in Drafts can be deleted\.$/;
  const IN_FLIGHT = /^Error: Draft UID \d+ is already being sent by another send_draft call; not sending it again$/;
  const refuseDeleted = refuse('UID STORE', (data) => /\\Deleted/i.test(data));
  const rawDraft = (subject) => `From: me@example.com\r\nTo: a@example.com\r\nSubject: ${subject}\r\n\r\nx\r\n`;

  /** A UIDVALIDITY change after which the first two drafts have each other's UID. */
  function swapFirstTwo(imap) {
    const box = imap.getMailbox(drafts);
    box.uidvalidity += 1000;
    const [one, two] = box.messages;
    [one.uid, two.uid] = [two.uid, one.uid];
    box.messages.reverse();
  }

  /** The servers a test runs with, the client connected to them, and a draft's UID by its subject. */

  /** What withServers starts, and the server's settings. */

  /**
   * `fn({ mcp, smtp, imap, port, uidOf })` with a mock IMAP server (`plugins` added) and a capturing SMTP server; `env`
   * overrides the server's settings.
   */
  async function withServers({ layout = 'gmail', plugins = [], smtpOptions, onMessage, env }, fn) {
    const imap = await startImap(layout, plugins);
    const port = imap.address().port;
    const smtp = await startSmtp({ ...smtpOptions, onMessage: () => onMessage?.(imap) });
    const mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), ...env }));
    const uidOf = async (subject) =>
      (await call(mcp, 'list_drafts', { limit: 100 })).messages.find((m) => m.subject === subject)?.uid;
    try {
      await fn({ mcp, smtp, imap, port, uidOf });
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  }

  /** `fn()` with ImapFlow's `method` replaced by `make(original)`; restored whatever happens. */
  async function patched(method, make, fn) {
    const original = ImapFlow.prototype[method];
    const patch = mock.method(ImapFlow.prototype, method, make(original));
    try {
      return await fn();
    } finally {
      patch.mock.restore();
    }
  }

  for (const [why, options] of Object.entries({
    'the server refused to flag it': { plugins: [refuseDeleted] },
    'Drafts could not be reopened': { plugins: [refuse('SELECT', (data) => /Drafts/.test(data))] },
    'the UIDVALIDITY changed': { onMessage: (imap) => (imap.getMailbox(drafts).uidvalidity += 1000) },
  })) {
    it(`refuses a second send when the draft stayed because ${why}`, async () => {
      await withServers(options, async ({ mcp, smtp, port, uidOf }) => {
        await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'stays', body: 'x' });
        const uid = await uidOf('stays');
        const res = await call(mcp, 'send_draft', { uid });
        assert.equal(res.sent, true, res.error);
        assert.equal(res.partial, true);
        assert.match(res.draft, /^not removed: /);
        const left = (await inspect(port, drafts)).find((m) => m.uid === uid);
        assert.ok(left && !left.flags.includes('\\Deleted'), 'still in Drafts, looking unsent');
        for (let i = 0; i < 2; i++) assert.match((await call(mcp, 'send_draft', { uid })).error, SENT_BEFORE);
        assert.equal(smtp.received.length, 1, 'one message on the wire');
      });
    });
  }

  /** ImapFlow's fetchOne on a server that gives a message other bytes at each read. */
  const otherBytesEachRead = (original) => {
    let reads = 0;
    return async function (...args) {
      const msg = await original.apply(this, args);
      if (msg && msg.source) msg.source = Buffer.concat([Buffer.from(`X-Read: ${++reads}\r\n`), msg.source]);
      return msg;
    };
  };

  for (const layout of ['gmail', 'plain']) {
    it(`${layout} layout: forgets a draft that is gone or flagged \\Deleted, so the same text can be saved and sent again`, async () => {
      await withServers({ layout }, async ({ mcp, smtp, port }) => {
        for (let i = 1; i <= 2; i++) {
          await appendRaw(port, LAYOUTS[layout].drafts, rawDraft('weekly'));
          const { uid } = (await inspect(port, LAYOUTS[layout].drafts)).at(-1);
          const res = await call(mcp, 'send_draft', { uid });
          assert.equal(res.sent, true, res.error);
          assert.match(res.draft, layout === 'gmail' ? /^removed$/ : /^flagged \\Deleted/);
          assert.equal(smtp.received.length, i);
        }
      });
    });
  }

  it("send_draft leaves a mail program's notes out of the message and of the Sent copy", async () => {
    await withServers({}, async ({ mcp, smtp, port, uidOf }) => {
      const notes =
        'FCC: imap://me%40example.com@imap.example.com/Sent\r\nX-Identity-Key: id1\r\nX-Account-Key: account1\r\n' +
        'X-Mozilla-Draft-Info: internal/draft; vcard=0;\r\n receipt=0\r\nx-unsent: 1\r\n';
      const kept = 'X-Priority: 1\r\nX-Mailer: Thunderbird\r\n';
      await appendRaw(port, drafts, notes + kept + rawDraft('notes'), ['\\Draft']);
      assert.equal((await call(mcp, 'send_draft', { uid: await uidOf('notes') })).sent, true);
      const copy = (await inspect(port, LAYOUTS.gmail.sent)).find((m) => m.parsed.subject === 'notes');
      for (const raw of [smtp.received.at(-1)?.raw, copy?.raw]) {
        assert.doesNotMatch(String(raw), /fcc|-key|mozilla|receipt=0|unsent/i);
        assert.match(String(raw), /^X-Priority: 1\r?\nX-Mailer: Thunderbird\r?$/m);
      }
    });
  });

  it("update_draft doesn't give a sent draft a new life: refused without a change, and said with one", async () => {
    await withServers({ plugins: [refuseDeleted] }, async ({ mcp, smtp, port, uidOf }) => {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'sent', body: 'x' });
      const uid = await uidOf('sent');
      assert.equal((await call(mcp, 'send_draft', { uid })).sent, true);
      const sent = /Draft UID \d+ was already sent by this server at [^ ]+Z\. /;
      const before = (await inspect(port, drafts)).length;
      for (const nothing of [{}, { subject: null }, { signature: true }]) {
        assert.match((await call(mcp, 'update_draft', { uid, ...nothing })).error, sent);
      }
      assert.equal((await inspect(port, drafts)).length, before, 'no new draft');
      const changed = await call(mcp, 'update_draft', { uid, body: 'y' });
      assert.match(changed.sent_before, sent);
      assert.match(changed.sent_before, /Sending the new version sends a second email$/);
      assert.equal(smtp.received.length, 1);
    });
  });

  it('update_draft says it too for a draft whose send ended unknown, and for one flagged \\Deleted', async (t) => {
    const imap = await startImap('gmail');
    t.after(() => imap.close());
    const smtp = await startFailingSmtp('drop-after-data');
    t.after(() => smtp.server.close());
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port, sendEnv(smtp)));
    t.after(() => mcp.close());
    const { uid } = await call(mcp, 'create_draft', { to: 'a@example.com', subject: 's', body: 'b' });
    assert.match((await call(mcp, 'send_draft', { uid })).error, /unknown whether it was sent/);
    const maybe = /Draft UID \d+ may have gone out already: /;
    assert.match((await call(mcp, 'update_draft', { uid })).error, maybe);
    assert.match((await call(mcp, 'update_draft', { uid, subject: 't' })).sent_before, maybe);
    await appendRaw(port, drafts, rawDraft('gone'), ['\\Draft', '\\Deleted']);
    const gone = (await inspect(port, drafts)).find((m) => m.parsed.subject === 'gone')?.uid;
    const deleted = /Draft UID \d+ is flagged \\Deleted: it was sent, replaced or deleted already/;
    assert.match((await call(mcp, 'update_draft', { uid: gone })).error, deleted);
    assert.match((await call(mcp, 'update_draft', { uid: gone, subject: 'back' })).sent_before, deleted);
  });

  it("a draft can't be changed while it is sent, nor sent while it is changed", async () => {
    let update;
    let during;
    await withServers({ onMessage: () => during?.() }, async ({ mcp, smtp, port }) => {
      const message = { to: 'a@example.com', subject: 'race', body: 'x' };
      const { uid } = await call(mcp, 'create_draft', message);
      during = async () => void (update = await call(mcp, 'update_draft', { uid, subject: 'race 2' }));
      assert.equal((await call(mcp, 'send_draft', { uid })).draft, 'removed');
      assert.match(String(update?.error), /already being sent by another send_draft call; not changing it$/);
      assert.deepEqual(await inspect(port, drafts), [], 'no copy of the sent draft is left');
      during = undefined;
      const second = await call(mcp, 'create_draft', message);
      const [changed, send] = await Promise.all([
        call(mcp, 'update_draft', { uid: second.uid, body: 'y' }),
        call(mcp, 'send_draft', { uid: second.uid }),
      ]);
      assert.equal(changed.updated, true, changed.error);
      assert.match(send.error, /being replaced by another update_draft call; nothing was sent or changed/);
      assert.equal(smtp.received.length, 1);
      assert.equal((await call(mcp, 'send_draft', { uid: changed.new_uid })).sent, true, 'the claims are released');
    });
  });

  it('after a UIDVALIDITY change, refuses the draft under its new UID and sends another draft under the old one', async () => {
    // The two drafts swap UIDs while the first is being sent.
    let swapped = false;
    const onMessage = (imap) => {
      if (swapped) return;
      swapped = true;
      swapFirstTwo(imap);
    };
    await withServers({ onMessage }, async ({ mcp, smtp, uidOf }) => {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'first', body: 'x' });
      await call(mcp, 'create_draft', { to: 'b@example.com', subject: 'second', body: 'x' });
      const old = await uidOf('first');
      assert.equal((await call(mcp, 'send_draft', { uid: old })).sent, true);
      const renumbered = await uidOf('first');
      assert.notEqual(renumbered, old);
      assert.equal(await uidOf('second'), old, 'the old UID names the other draft now');
      assert.match((await call(mcp, 'send_draft', { uid: renumbered })).error, SENT_BEFORE);
      assert.match((await call(mcp, 'update_draft', { uid: renumbered })).error, /was already sent by this server at /);
      const other = await call(mcp, 'send_draft', { uid: old });
      assert.equal(other.sent, true, other.error);
      assert.deepEqual(
        smtp.received.map((m) => /^Subject: (.*)$/m.exec(m.raw)?.[1]?.trim()),
        ['first', 'second']
      );
    });
  });

  it('refuses the draft under its new UID while it is still being sent under the old one', async () => {
    const during = [];
    let mcpClient;
    let isFirst = true;
    // The server has the message and has not accepted it yet.
    const onMessage = async (imap) => {
      if (!isFirst) return;
      isFirst = false;
      const box = imap.getMailbox(drafts);
      box.uidvalidity += 1000;
      box.messages[0].uid = 50;
      // Twice: a refused call must not release the claim of the one that is sending.
      for (let i = 0; i < 2; i++) during.push(await call(mcpClient, 'send_draft', { uid: 50 }));
    };
    await withServers({ onMessage }, async ({ mcp, smtp, uidOf }) => {
      mcpClient = mcp;
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'renumbered', body: 'x' });
      const res = await call(mcp, 'send_draft', { uid: await uidOf('renumbered') });
      assert.equal(res.sent, true, res.error);
      assert.equal(during.length, 2);
      for (const again of during) assert.match(again.error ?? JSON.stringify(again), IN_FLIGHT);
      assert.match((await call(mcp, 'send_draft', { uid: 50 })).error, SENT_BEFORE, 'and once it was sent');
      assert.equal(smtp.received.length, 1);
    });
  });

  it('after an unknown outcome and a UIDVALIDITY change, refuses the draft under its new UID and tries another under the old one', async () => {
    const smtp = await startFailingSmtp('drop-after-data');
    try {
      await withServers({ env: { SMTP_PORT: String(smtp.port) } }, async ({ mcp, imap, uidOf }) => {
        await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'first', body: 'x' });
        await call(mcp, 'create_draft', { to: 'b@example.com', subject: 'second', body: 'x' });
        const old = await uidOf('first');
        assert.match((await call(mcp, 'send_draft', { uid: old })).error, /unknown whether it was sent/);
        assert.equal(smtp.state.messages, 1);
        swapFirstTwo(imap);
        const renumbered = await uidOf('first');
        assert.notEqual(renumbered, old);
        assert.match(
          (await call(mcp, 'send_draft', { uid: renumbered })).error,
          new RegExp(`^Error: Draft UID ${renumbered} was sent earlier by this server .* it is not sent again\\.`)
        );
        assert.match((await call(mcp, 'update_draft', { uid: renumbered })).error, /may have gone out already: /);
        assert.equal(smtp.state.messages, 1, 'not sent twice');
        assert.match((await call(mcp, 'send_draft', { uid: old })).error, /unknown whether it was sent/, 'tried');
        assert.equal(smtp.state.messages, 2);
      });
    } finally {
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  });

  it('sends the draft once it has been edited with update_draft', async () => {
    await withServers({ plugins: [refuseDeleted] }, async ({ mcp, smtp, uidOf }) => {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'edit me', body: 'x' });
      const uid = await uidOf('edit me');
      assert.equal((await call(mcp, 'send_draft', { uid })).sent, true);
      const edited = await call(mcp, 'update_draft', { uid, body: 'y' });
      const res = await call(mcp, 'send_draft', { uid: edited.new_uid });
      assert.equal(res.sent, true, res.error);
      assert.match((await call(mcp, 'send_draft', { uid })).error, SENT_BEFORE, 'the unedited one is still refused');
      assert.equal(smtp.received.length, 2);
    });
  });

  it('sends byte-identical drafts of two accounts, each once, the second while the first is being sent', async () => {
    let whileSending;
    await withServers({ plugins: [refuseDeleted], onMessage: () => whileSending?.() }, async (work) => {
      await withServers({ plugins: [refuseDeleted] }, async (home) => {
        const accounts = [work, home].map(({ port, smtp }, i) =>
          Object.entries({ NAME: `a${i + 1}`, ...envFor(port, sendEnv(smtp)) }).map(([key, value]) => [
            `IMAP_${i + 1}_${key.replace(/^IMAP_/, '')}`,
            value,
          ])
        );
        const mcp = await connectMcp(Object.fromEntries(accounts.flat()));
        try {
          for (const { port } of [work, home]) await appendRaw(port, drafts, rawDraft('same'));
          const uid = await work.uidOf('same');
          assert.equal(await home.uidOf('same'), uid);
          let other;
          whileSending = async () => (other = await call(mcp, 'send_draft', { account: 'a2', uid }));
          const res = await call(mcp, 'send_draft', { account: 'a1', uid });
          assert.equal(res.sent, true, res.error);
          assert.equal(other.sent, true, other.error);
          for (const account of ['a1', 'a2']) {
            assert.match((await call(mcp, 'send_draft', { account, uid })).error, SENT_BEFORE);
          }
          assert.deepEqual([work.smtp.received.length, home.smtp.received.length], [1, 1]);
        } finally {
          await mcp.close();
        }
      });
    });
  });

  it('takes two accounts whose host or user differ only in letter case as one mailbox', async () => {
    let during;
    let again;
    const onMessage = async () => (during ??= [await again('a2'), await again('a3')]);
    await withServers({ plugins: [refuseDeleted], onMessage }, async ({ smtp, port, uidOf }) => {
      const settings = [{}, { IMAP_HOST: 'LocalHost' }, { IMAP_USER: 'TestUser' }].map((own, i) =>
        Object.entries({
          NAME: `a${i + 1}`,
          ...envFor(port, { ...sendEnv(smtp), SMTP_PASSWORD: 'x', IMAP_HOST: 'localhost', ...own }),
        }).map(([key, value]) => [`IMAP_${i + 1}_${key.replace(/^IMAP_/, '')}`, value])
      );
      const mcp = await connectMcp(Object.fromEntries(settings.flat()));
      try {
        await appendRaw(port, drafts, rawDraft('one mailbox'));
        const uid = await uidOf('one mailbox');
        again = (account) => call(mcp, 'send_draft', { account, uid });
        const res = await again('a1');
        assert.equal(res.sent, true, res.error);
        for (const { error } of during) assert.match(error, IN_FLIGHT);
        assert.match((await again('a2')).error, SENT_BEFORE);
        assert.equal(smtp.received.length, 1);
      } finally {
        await mcp.close();
      }
    });
  });

  it('refuses a sent draft by its UID too, on a server that gives it other bytes at each read', async () => {
    await withServers({ plugins: [refuseDeleted] }, async ({ mcp, smtp, uidOf }) => {
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'other bytes', body: 'x' });
      const uid = await uidOf('other bytes');
      await patched('fetchOne', otherBytesEachRead, async () => {
        assert.equal((await call(mcp, 'send_draft', { uid })).sent, true);
        assert.match((await call(mcp, 'send_draft', { uid })).error, SENT_BEFORE);
      });
      assert.equal(smtp.received.length, 1);
    });
  });

  it('still says "unknown whether it was sent" when the connection then fails to close', async () => {
    const smtp = await startFailingSmtp('drop-after-data');
    try {
      await withServers({ env: { SMTP_PORT: String(smtp.port) } }, async ({ mcp, uidOf }) => {
        await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'unknown', body: 'x' });
        const uid = await uidOf('unknown');
        const noLogout = () => () => Promise.reject(new Error('no logout'));
        const noClose = (original) =>
          function () {
            original.call(this);
            throw new Error('no close');
          };
        const res = await patched('logout', noLogout, () =>
          patched('close', noClose, () => call(mcp, 'send_draft', { uid }))
        );
        assert.match(res.error, /unknown whether it was sent/);
      });
    } finally {
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  });

  it('of two identical drafts sent at the same time, sends one; the other can be sent once that one is gone', async () => {
    await withServers({}, async ({ mcp, smtp, port }) => {
      for (let i = 0; i < 2; i++) await appendRaw(port, drafts, rawDraft('twins'));
      const uids = (await inspect(port, drafts)).map((m) => m.uid);
      let during;
      const res = await patched(
        'append',
        (original) =>
          async function (...args) {
            during ??= await call(mcp, 'send_draft', { uid: uids[1] });
            return original.apply(this, args);
          },
        () => call(mcp, 'send_draft', { uid: uids[0] })
      );
      assert.equal(res.draft, 'removed', res.error);
      assert.match(during.error ?? JSON.stringify(during), IN_FLIGHT);
      assert.equal(smtp.received.length, 1);
      const second = await call(mcp, 'send_draft', { uid: uids[1] });
      assert.equal(second.sent, true, second.error);
      assert.equal(smtp.received.length, 2);
    });
  });

  // The claims and the records are the process's, not one server's or one config's (B92).
  describe("one mailbox's draft, sent through two servers in one process", () => {
    /** `fn` with withServers' servers and the client of a second MCP server, made with the same settings. */
    async function withSecond(options, fn) {
      await withServers(options, async (servers) => {
        const second = await connectMcp(envFor(servers.port, { ...sendEnv(servers.smtp), ...options.env }));
        try {
          await fn(servers, second);
        } finally {
          await second.close();
        }
      });
    }

    it('is refused by the second server once the first has sent it', async () => {
      await withSecond({ plugins: [refuseDeleted] }, async ({ mcp, smtp, uidOf }, second) => {
        await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'two servers', body: 'x' });
        const uid = await uidOf('two servers');
        const res = await call(mcp, 'send_draft', { uid });
        assert.equal(res.sent, true, res.error);
        const again = await call(second, 'send_draft', { uid });
        assert.match(again.error ?? JSON.stringify(again), SENT_BEFORE);
        assert.equal(smtp.received.length, 1, 'one message on the wire');
      });
    });
});

  describe('once the server has accepted the message, no call fails', () => {
    /** A method that rejects with `value` when `when` holds for its arguments, else does what it did. */
    const rejecting =
      (value, when = () => true) =>
      (original) =>
        function (...args) {
          return when(...args) ? Promise.reject(value) : original.apply(this, args);
        };

    for (const value of [null, undefined]) {
      it(`send_draft reports a thrown ${value} from the Sent copy, the reopening or the removal`, async () => {
        for (const [method, when, field] of [
          ['append', undefined, 'sent_copy'],
          ['mailboxOpen', (path, options) => path === drafts && !options?.readOnly, 'draft'],
          ['messageDelete', undefined, 'draft'],
        ]) {
          await withServers({}, async ({ mcp, smtp, uidOf }) => {
            await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'no value', body: 'x' });
            const uid = await uidOf('no value');
            const res = await patched(method, rejecting(value, when), () => call(mcp, 'send_draft', { uid }));
            assert.equal(res.sent, true, `${method}: ${res.error}`);
            assert.equal(res.partial, true, method);
            assert.ok(
              res[field].startsWith(field === 'draft' ? `not removed: ${value} (` : `failed: ${value}`),
              res[field]
            );
            if (field === 'draft') assert.match((await call(mcp, 'send_draft', { uid })).error, SENT_BEFORE);
            assert.equal(smtp.received.length, 1, method);
          });
        }
      });

      it(`send_email reports a thrown ${value} from the Sent copy or the connection made for it`, async () => {
        for (const method of ['append', 'connect']) {
          await withServers({}, async ({ mcp, smtp }) => {
            const res = await patched(method, rejecting(value), () =>
              call(mcp, 'send_email', { to: 'a@example.com', subject: 'no value', body: 'x' })
            );
            assert.equal(res.sent, true, `${method}: ${res.error}`);
            assert.equal(res.sent_copy, `failed: ${value}`, method);
            assert.equal(smtp.received.length, 1, method);
          });
        }
      });
    }

    it("send_draft reports a value that can't be made text, from a reply's \\Answered too", async () => {
      await withServers({}, async ({ mcp, smtp, uidOf }) => {
        await call(mcp, 'create_draft', { reply_to_uid: 30, subject: 'odd value', body: 'x' });
        const uid = await uidOf('Re: odd value');
        const odd = Object.create(null);
        const res = await patched(
          'messageFlagsAdd',
          rejecting(odd, (range, flags) => flags.includes('\\Answered')),
          () => patched('append', rejecting({ message: odd }), () => call(mcp, 'send_draft', { uid }))
        );
        assert.equal(res.sent, true, res.error);
        assert.equal(res.sent_copy, 'failed: an error without a readable message');
        assert.match(res.answered, /^failed: /);
        assert.equal(res.draft, 'removed');
        assert.equal(smtp.received.length, 1);
      });
    });

    it('send_draft and send_email report a connection that fails to log out and then to close', async () => {
      await withServers({}, async ({ mcp, smtp, uidOf }) => {
        await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'unclosed', body: 'x' });
        const uid = await uidOf('unclosed');
        const failing = (fn) =>
          patched('logout', rejecting(new Error('no logout')), () =>
            patched(
              'close',
              (original) =>
                function () {
                  original.call(this);
                  throw new Error('no close');
                },
              fn
            )
          );
        const draft = await failing(() => call(mcp, 'send_draft', { uid }));
        assert.equal(draft.sent, true, draft.error);
        assert.deepEqual([draft.partial, draft.draft, draft.disconnect], [undefined, 'removed', 'failed: no close']);
        const email = await failing(() =>
          call(mcp, 'send_email', { to: 'a@example.com', subject: 'unclosed', body: 'x' })
        );
        assert.equal(email.sent, true, email.error);
        assert.deepEqual([email.sent_copy.slice(0, 5), email.disconnect], ['saved', 'failed: no close']);
        assert.equal(smtp.received.length, 2);
        const plain = await call(mcp, 'send_email', { to: 'a@example.com', subject: 'closed', body: 'x' });
        assert.ok(!('disconnect' in plain), 'only when it happened');
      });
    });

    it("an SMTP transport that throws while closing doesn't fail an accepted send", async () => {
      const createTransport = nodemailer.createTransport;
      const patch = mock.method(nodemailer, 'createTransport', (...args) => {
        const transporter = createTransport(...args);
        transporter.close = () => {
          throw new Error('no close');
        };
        return transporter;
      });
      try {
        await withServers({ plugins: [refuseDeleted] }, async ({ mcp, smtp, uidOf }) => {
          await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'smtp close', body: 'x' });
          const uid = await uidOf('smtp close');
          const res = await call(mcp, 'send_draft', { uid });
          assert.equal(res.sent, true, res.error);
          assert.ok(patch.mock.callCount() > 0);
          assert.match((await call(mcp, 'send_draft', { uid })).error, SENT_BEFORE);
          assert.equal(smtp.received.length, 1);
        });
      } finally {
        patch.mock.restore();
      }
    });
});

});

describe("the Sent copy when the server's connection is not logged in", () => {
  it('a Sent copy whose APPEND gives false (not logged in) is reported failed, by send_email and send_draft', async () => {
    const imap = await startImap('gmail');
    const out = await startSmtp();
    const mcp = await connectMcp(envFor(imap.address().port, sendEnv(out)));
    const sent = LAYOUTS.gmail.sent;
    const failed = `failed: the copy was not saved to "${sent}": the IMAP connection is not logged in`;
    const append = ImapFlow.prototype.append;
    try {
      const draft = await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'd', body: 'x' });
      mock.method(ImapFlow.prototype, 'append', function (path, ...rest) {
        return path === sent ? false : append.call(this, path, ...rest);
      });
      const email = await call(mcp, 'send_email', { to: 'a@example.com', subject: 's', body: 'x' });
      assert.deepEqual([email.sent, email.sent_copy], [true, failed], email.error);
      const res = await call(mcp, 'send_draft', { uid: draft.uid });
      assert.deepEqual([res.sent, res.partial, res.sent_copy], [true, true, failed], res.error);
      assert.equal(out.received.length, 2);
    } finally {
      mock.restoreAll();
      await mcp.close();
      await new Promise((resolve) => out.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

describe("send_email's answer when the IMAP server is slow or silent after the send", () => {
  /** A TCP server in front of a port, whose clients' data goes on at 64 KiB every 50 ms: a slow line that works. */
  const slowLine = async (port) => {
    const server = createNetServer((client) => {
      const upstream = connect(port, '127.0.0.1');
      upstream.pipe(client);
      for (const socket of [client, upstream]) socket.on('error', () => {});
      client.on('close', () => upstream.destroy());
      client.on('data', (data) => {
        client.pause();
        upstream.write(data);
        setTimeout(() => client.resume(), 50);
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server;
  };

  it('comes soon after a server that never takes the Sent copy, and says that the copy may be there', async (t) => {
    const imap = await startImap('gmail', [stall(['APPEND'], { stalled: true })]);
    t.after(() => imap.close());
    const smtp = await startSmtp();
    t.after(() => smtp.server.close());
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), IMAP_CONNECTION_TIMEOUT: '400' }));
    t.after(() => mcp.close());
    const args = { name: 'send_email', arguments: { to: 'a@example.com', subject: 's', body: 'b' } };
    const start = Date.now();
    // A client that waits 10 seconds, where the usual one waits 60. IMAP_SOCKET_TIMEOUT is 5 minutes here.
    const result = await mcp.callTool(args, undefined, { timeout: 10_000 });
    assert.ok(Date.now() - start < 8000, `answered after ${Date.now() - start} ms`);
    const { sent, sent_copy } = JSON.parse(result.content[0].text);
    assert.equal(sent, true);
    assert.match(sent_copy, /^failed: .*did not answer in time .*so the copy may or may not be in Sent$/);
    assert.equal(smtp.received.length, 1);
  });

  it("the tools' descriptions say that a call without an answer may have sent the message", async (t) => {
    const mcp = await connectMcp(envFor(1, { ALLOW_SEND: 'true' }));
    t.after(() => mcp.close());
    const { tools } = await mcp.listTools();
    for (const name of ['send_email', 'send_draft']) {
      assert.match(
        tools.find((tool) => tool.name === name)?.description ?? '',
        /no answer in time .* may have been sent/
      );
    }
  });
});

describe('EMAIL_FROM without an address', () => {
  it('nothing is sent, and a draft says that it has no sender', async () => {
    const imap = await startImap('gmail');
    const smtp = await startSmtp();
    const mcp = await connectMcp(envFor(imap.address().port, { ...sendEnv(smtp), EMAIL_FROM: 'Just A Name' }));
    const message = { to: 'you@example.com', subject: 'no sender', body: 'x' };
    try {
      assert.equal((await call(mcp, 'send_email', message)).error, 'Error: EMAIL_FROM has no address to send from');
      const draft = await call(mcp, 'create_draft', message);
      assert.match(draft.no_from ?? '', /^the draft has no sender/, draft.error);
      const [{ uid }] = (await call(mcp, 'list_drafts')).messages.filter((m) => m.subject === 'no sender');
      assert.match((await call(mcp, 'update_draft', { uid, body: 'y' })).no_from ?? '', /^the draft has no sender/);
      assert.equal(smtp.received.length, 0);
    } finally {
      await mcp.close();
      await new Promise((done) => imap.close(done));
      await new Promise((done) => smtp.server.close(done));
    }
  });
});
