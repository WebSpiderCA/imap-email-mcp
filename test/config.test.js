
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connect as connectNet, createServer as createNetServer } from 'node:net';
import { loadConfig } from '../server.js';
import { call, connectMcp, envFor } from './support/mcp.js';
import { hoodiecrow, LAYOUTS, startImap, startSmtp } from './support/mocks.js';
import { setTimeout as delay } from 'node:timers/promises';
describe('the no-delay preload', () => {
  // npm test loads test/support/nodelay.js with --import; a run without it (node --test on a file) skips this check.
  // Under npm test (npm sets npm_lifecycle_event) it never skips: a preload that stopped reaching the test file's
  // process fails the first test below.
  const loaded = process.execArgv.some((arg) => /(^|[\\/])nodelay\.js$/.test(arg));
  const underNpmTest = process.env.npm_lifecycle_event === 'test';
  // Node keeps a socket's setNoDelay setting under an internal symbol (tried on Node 26); undefined if a
  // release drops it, which fails the second test rather than passing it.
  const noDelayOf = (socket) => {
    const key = Object.getOwnPropertySymbols(socket).find((s) => s.description === 'kSetNoDelay');
    return key ? socket[key] : undefined;
  };

  it('npm test loads the preload into each test file\'s process', { skip: !underNpmTest && 'run outside npm test' }, () => {
    assert.ok(loaded, `process.execArgv is ${JSON.stringify(process.execArgv)}: npm test's --import ./test/support/nodelay.js did not reach it`);
  });

  it('npm test turns off Nagle\'s algorithm on both ends of a loopback connection', { skip: !loaded && 'run without npm test\'s --import' }, async () => {
    let accepted;
    const server = createNetServer((socket) => {
      accepted = noDelayOf(socket);
      socket.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const client = connectNet(server.address().port, '127.0.0.1');
      await new Promise((resolve, reject) => client.once('connect', resolve).once('error', reject));
      const dialled = noDelayOf(client);
      await new Promise((resolve) => client.once('close', resolve).resume());
      assert.equal(dialled, true, 'the client socket (as imapflow and nodemailer open theirs)');
      assert.equal(accepted, true, 'the accepted socket (as hoodiecrow-imap, smtp-server and the mocks accept theirs)');
    } finally {
      server.close();
    }
  });
});

describe('a refused certificate, with TLS from the start (IMAP_TLS, SMTP_SECURE)', () => {
  /** A hoodiecrow plugin recording each LOGIN/AUTHENTICATE and whether the connection was encrypted then. */
  const recordLogins = (logins) => (server) => {
    for (const command of ['LOGIN', 'AUTHENTICATE']) {
      const original = server.getCommandHandler(command);
      if (!original) continue;
      server.setCommandHandler(command, (connection, parsed, data, callback) => {
        logins.push({ command, secure: connection.secureConnection });
        return original(connection, parsed, data, callback);
      });
    }
  };

  async function withImapServer(plugins, fn, options = {}) {
    const logins = [];
    const server = hoodiecrow({ storage: LAYOUTS.plain.storage(), plugins: [...plugins, recordLogins(logins)], ...options });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await fn(server.address().port, logins);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  /** The SMTP tests' settings, with `set` over them. */
  const smtpEnv = (imapPort, smtpPort, set = {}) =>
    envFor(imapPort, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_SECURE: 'false', ...set });

  async function sendWith(smtpOptions, set, check) {
    const imap = await startImap('plain');
    const smtp = await startSmtp(smtpOptions);
    const mcp = await connectMcp(smtpEnv(imap.address().port, smtp.port, set));
    try {
      await check(await call(mcp, 'send_email', { to: 'friend@example.com', subject: 'tls', body: 'hello' }), smtp);
    } finally {
      await mcp.close();
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  }

  it('IMAP: with IMAP_TLS=true an untrusted certificate is refused before LOGIN', async () => {
    await withImapServer(
      [],
      async (port, logins) => {
        const mcp = await connectMcp(envFor(port, { IMAP_TLS: 'true' }));
        try {
          const res = await call(mcp, 'list_folders');
          // Node 24 and later add advice of their own inside the parentheses
          assert.match(
            res.error,
            /^Error: The IMAP server's certificate was refused \(self-signed certificate.*\), so the password was not sent\. If the server uses a self-signed certificate you trust \(a local bridge, say\), set IMAP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/
          );
          assert.doesNotMatch(res.error, /testpass/);
          assert.deepEqual(logins, [], 'the server never saw LOGIN');
        } finally {
          await mcp.close();
        }
      },
      { secureConnection: true }
    );
  });

  it("IMAP: a certificate refused in STARTTLS is explained too, before LOGIN", async () => {
    await withImapServer(['STARTTLS'], async (port, logins) => {
      const mcp = await connectMcp(envFor(port));
      try {
        const res = await call(mcp, 'list_folders');
        assert.match(
          res.error,
          /^Error: The IMAP server's certificate was refused \(self-signed certificate.*\), so the password was not sent\. If .*IMAP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/
        );
        assert.deepEqual(logins, [], 'the server never saw LOGIN');
      } finally {
        await mcp.close();
      }
    });
  });

  it("SMTP: a certificate refused in STARTTLS is explained too, and nothing is sent", async () => {
    await sendWith({ starttls: true }, {}, async (res, smtp) => {
      assert.match(
        res.error,
        /^Error: The SMTP server's certificate was refused \((self-signed certificate|certificate has expired).*\), so neither the password nor the message was sent\. If .*SMTP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/
      );
      assert.deepEqual(smtp.auths, [], 'the server never saw AUTH');
      assert.equal(smtp.received.length, 0);
    });
  });

  it('SMTP: with SMTP_SECURE=true an untrusted certificate is refused before AUTH, and nothing is sent', async () => {
    await sendWith({ secure: true }, { SMTP_SECURE: 'true' }, async (res, smtp) => {
      // smtp-server's built-in certificate is self-signed and has expired: either may be named, with advice after it
      assert.match(
        res.error,
        /^Error: The SMTP server's certificate was refused \((self-signed certificate|certificate has expired).*\), so neither the password nor the message was sent\. If the server uses a self-signed certificate you trust \(a local bridge, say\), set SMTP_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate\.$/
      );
      assert.doesNotMatch(res.error, /testpass/);
      assert.deepEqual(smtp.auths, [], 'the server never saw AUTH');
      assert.equal(smtp.received.length, 0);
      // The server saw the client leave during the handshake. Its error can come after the client's.
      for (let i = 0; i < 500 && !smtp.errors.length; i++) await delay(20);
      assert.equal(smtp.errors.length, 1, smtp.errors.join());
    });
  });
});

describe('configuration', () => {
  const base = { IMAP_HOST: 'h', IMAP_USER: 'u', IMAP_PASSWORD: 'p' };

  it('a blank IMAP_CONNECTION_TIMEOUT is not set, so IMAP_AUTH_TIMEOUT counts', () => {
    for (const blank of ['', ' '])
      assert.equal(
        loadConfig({ ...base, IMAP_AUTH_TIMEOUT: '7000', IMAP_CONNECTION_TIMEOUT: blank }).imap.connectionTimeout,
        7000
      );
    assert.equal(loadConfig({ ...base, IMAP_CONNECTION_TIMEOUT: ' ' }).imap.connectionTimeout, 15000);
  });
});
