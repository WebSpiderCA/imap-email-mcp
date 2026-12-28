// The send group: send_email, the Sent copy, and an SMTP failure after the message was handed over.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server), in the gmail layout ("/" separator, [Gmail]/... special-use folders,
// UIDPLUS and MOVE) only, as B18's send tests were.
import { describe, it, before, after, mock } from 'node:test';
import nodemailer from 'nodemailer';
import assert from 'node:assert/strict';
import { SMTPServer } from 'smtp-server';
import { createServer as createNetServer } from 'node:net';
import { sendMessage } from '../server.js';
import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { LAYOUTS, startImap, startSmtp, stall } from './support/mocks.js';
import { ImapFlow } from 'imapflow';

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

describe('SMTP failure after the message was handed over', () => {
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

// nodemailer's "Invalid login: <the server's whole reply>" was the error, password and all.
describe('a refused SMTP login', () => {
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

  it('names SMTP, replaces the password in any form, and is one line of at most 300 characters', async () => {
    const port = smtp.server.address().port;
    const config = { smtp: { host: '127.0.0.1', port, secure: false, user: 'me', pass: PASS, rejectUnauthorized: true } };
    const err = await sendMessage(config, { from: 'me@example.com', to: 'you@example.com', subject: 's', text: 't' }).then(
      () => assert.fail('sent'),
      (e) => e
    );
    const prefix = 'Login failed (SMTP): ';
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
        const config = { smtp: { host, port: 465, secure: true, user: 'me', pass: PASS, rejectUnauthorized: true } };
        await assert.rejects(sendMessage(config, { from: 'me@example.com', to: 'you@example.com', subject: 's', text: 't' }), {
          message: `Login failed (SMTP): ${response}${added ? ' Gmail needs an app password (2-step verification on); see the README' : ''}`,
        });
      } finally {
        patch.mock.restore();
      }
    }
  });

  it('through send_email: the same error', async () => {
    const imap = await startImap('gmail');
    const port = smtp.server.address().port;
    const env = envFor(imap.address().port, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false', SMTP_USER: 'me', SMTP_PASSWORD: PASS });
    const mcp = await connectMcp(env);
    try {
      const res = await call(mcp, 'send_email', { to: 'a@example.com', subject: 's', body: 'x' });
      assert.match(res.error, /^Error: Login failed \(SMTP\): 535 bad credentials for me: \[password\] \(\[password\]\)/);
      assert.doesNotMatch(res.error, /hunter2/i);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

describe("the Sent copy when the server's connection is not logged in", () => {
  it('a Sent copy whose APPEND gives false (not logged in) is reported failed, by send_email', async () => {
    const imap = await startImap('gmail');
    const out = await startSmtp();
    const mcp = await connectMcp(envFor(imap.address().port, sendEnv(out)));
    const sent = LAYOUTS.gmail.sent;
    const failed = `failed: the copy was not saved to "${sent}": the IMAP connection is not logged in`;
    const append = ImapFlow.prototype.append;
    try {
      mock.method(ImapFlow.prototype, 'append', function (path, ...rest) {
        return path === sent ? false : append.call(this, path, ...rest);
      });
      const email = await call(mcp, 'send_email', { to: 'a@example.com', subject: 's', body: 'x' });
      assert.deepEqual([email.sent, email.sent_copy], [true, failed], email.error);
      assert.equal(out.received.length, 1);
    } finally {
      mock.restoreAll();
      await mcp.close();
      await new Promise((resolve) => out.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

describe("send_email's answer when the IMAP server is slow or silent after the send", () => {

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

  it('is sent: true, with disconnect, when the connection fails to log out and then to close', async (t) => {
    const imap = await startImap('gmail');
    t.after(() => imap.close());
    const smtp = await startSmtp();
    t.after(() => smtp.server.close());
    const mcp = await connectMcp(envFor(imap.address().port, sendEnv(smtp)));
    t.after(() => mcp.close());
    const close = ImapFlow.prototype.close;
    t.mock.method(ImapFlow.prototype, 'logout', async () => {
      throw new Error('no logout');
    });
    t.mock.method(ImapFlow.prototype, 'close', function () {
      close.call(this);
      throw new Error('no close');
    });
    const res = await call(mcp, 'send_email', { to: 'a@example.com', subject: 'unclosed', body: 'x' });
    t.mock.restoreAll();
    assert.equal(res.sent, true, res.error);
    assert.deepEqual([res.sent_copy.slice(0, 5), res.disconnect], ['saved', 'failed: no close']);
    assert.equal(smtp.received.length, 1);
    const plain = await call(mcp, 'send_email', { to: 'a@example.com', subject: 'closed', body: 'x' });
    assert.ok(!('disconnect' in plain), 'only when it happened');
  });

  it("the tool's description says that a call without an answer may have sent the message", async (t) => {
    const mcp = await connectMcp(envFor(1, { ALLOW_SEND: 'true' }));
    t.after(() => mcp.close());
    const { tools } = await mcp.listTools();
    assert.match(tools.find((tool) => tool.name === 'send_email')?.description ?? '', /no answer in time .* may have been sent/);
  });
});
