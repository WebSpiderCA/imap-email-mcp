
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { connect as connectNet, createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import { loadConfig } from '../server.js';
import { call, connectMcp, envFor } from './support/mcp.js';
import { hoodiecrow, LAYOUTS, startImap, startSmtp } from './support/mocks.js';
import nodemailer from 'nodemailer';
import { setTimeout as delay } from 'node:timers/promises';
describe('the no-delay preload (B18, D40)', () => {
  // npm test loads test/support/nodelay.js with --import; a run without it (node --test on a file) skips this check.
  // Under npm test (npm sets npm_lifecycle_event) it never skips: a preload that stopped reaching the test file's
  // process fails the first test below (B18 N2).
  const loaded = process.execArgv.some((arg) => /(^|[\\/])nodelay\.js$/.test(arg));
  const underNpmTest = process.env.npm_lifecycle_event === 'test';
  // Node keeps a socket's setNoDelay setting under an internal symbol (Node 22, 24 and 26 in CI); undefined if a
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

describe('STARTTLS required (IMAP_REQUIRE_TLS, SMTP_REQUIRE_TLS)', () => {
  /** env without envFor's IMAP_REQUIRE_TLS/SMTP_REQUIRE_TLS (so both are at their default, true), plus `set`. */
  const tlsEnv = (env, set = {}) => {
    const { IMAP_REQUIRE_TLS, SMTP_REQUIRE_TLS, ...rest } = env;
    return { ...rest, ...set };
  };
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

  /** The SMTP tests' env: SMTP_REQUIRE_TLS at its default unless `set` names it; IMAP (the plain mock) stays off. */
  const smtpEnv = (imapPort, smtpPort, set = {}) =>
    tlsEnv(
      envFor(imapPort, { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_SECURE: 'false' }),
      { IMAP_REQUIRE_TLS: 'false', ...set }
    );

  /** Sends through a server whose TLS breaks once it has the password; `res` is send_email's result. */
  async function breakAfterAuth(check) {
    const imap = await startImap('plain');
    const smtp = await startSmtp({ starttls: true });
    smtp.server.on('error', () => {}); // the client's TLS alert, which would otherwise end the test process
    // Between the two: once the server has seen AUTH, its answer is replaced with text that is not TLS.
    const proxy = createNetServer((client) => {
      const upstream = connectNet(smtp.port, '127.0.0.1');
      for (const socket of [client, upstream]) socket.on('error', () => {});
      client.pipe(upstream);
      upstream.on('data', (chunk) => client.write(smtp.auths.length ? '250 not TLS any more\r\n' : chunk));
      client.on('close', () => upstream.destroy());
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const mcp = await connectMcp(
      smtpEnv(imap.address().port, proxy.address().port, { SMTP_TLS_REJECT_UNAUTHORIZED: 'false' })
    );
    try {
      const res = await call(mcp, 'send_email', { to: 'friend@example.com', subject: 'tls', body: 'hello' });
      assert.equal(smtp.auths.length, 1, 'the password was sent');
      assert.equal(smtp.received.length, 0);
      check(res);
    } finally {
      await mcp.close();
      await new Promise((resolve) => proxy.close(resolve));
      await new Promise((resolve) => smtp.server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  }

  /** Sends through a server that answers STARTTLS's 220 and then does `onHello` to the client's TLS hello. */
  async function sendToBrokenTls(onHello, check) {
    const imap = await startImap('plain');
    const commands = [];
    const server = createNetServer((socket) => {
      let isUpgrading = false;
      socket.on('error', () => {});
      socket.write('220 test ESMTP\r\n');
      socket.on('data', (chunk) => {
        if (isUpgrading) return onHello(socket);
        const command = String(chunk).trim();
        commands.push(command);
        isUpgrading = command === 'STARTTLS';
        socket.write(isUpgrading ? '220 go ahead\r\n' : '250-test\r\n250-AUTH PLAIN\r\n250 STARTTLS\r\n');
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const mcp = await connectMcp(smtpEnv(imap.address().port, server.address().port));
    try {
      check(await call(mcp, 'send_email', { to: 'friend@example.com', subject: 'tls', body: 'hello' }));
      assert.deepEqual([commands.length, /^EHLO /.test(commands[0]), commands[1]], [2, true, 'STARTTLS']);
    } finally {
      await mcp.close();
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => imap.close(resolve));
    }
  }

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
        const mcp = await connectMcp(tlsEnv(envFor(port, { IMAP_TLS: 'true' })));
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

  it('SMTP: a STARTTLS answered with something other than TLS says neither the password nor the message was sent', async () => {
    await sendToBrokenTls(
      (socket) => socket.write('500 what was that?\r\n'),
      (res) =>
        assert.match(
          res.error,
          /^Error: STARTTLS with the SMTP server failed \(.*wrong version number.*\S\), so neither the password nor the message was sent\. Use SMTP_SECURE=true \(port 465\), or set SMTP_REQUIRE_TLS=false only for a trusted local server\.$/
        )
    );
  });

  it('SMTP: a connection reset during the STARTTLS handshake says so too', async () => {
    await sendToBrokenTls(
      (socket) => socket.resetAndDestroy(),
      (res) =>
        assert.match(
          res.error,
          /^Error: STARTTLS with the SMTP server failed \(.+\), so neither the password nor the message was sent\. Use SMTP_SECURE=true/
        )
    );
  });

  it("SMTP: nor does it when nodemailer's log says nothing, or something else (another version of it)", async () => {
    const create = nodemailer.createTransport;
    const nothing = () => {};
    const relogs = [
      () => nothing,
      (debug) => (entry, message) => debug(entry, `> ${message}`),
      (debug) => (entry, message) => debug({ ...entry, tnx: 'smtp' }, message),
    ];
    for (const relog of relogs) {
      // The logger smtpClient.js gives: nodemailer calls whichever of its functions there are.
      mock.method(nodemailer, 'createTransport', (options) =>
        create({
          ...options,
          logger: { debug: relog(options.logger.debug ?? options.logger.info) },
        })
      );
      try {
        await breakAfterAuth((res) => {
          assert.match(res.error, /SSL routines/);
          assert.doesNotMatch(res.error, /STARTTLS|password/);
        });
      } finally {
        mock.restoreAll();
      }
    }
  });

  it("IMAP: a certificate refused in a STARTTLS that isn't required is explained too, before LOGIN", async () => {
    await withImapServer(['STARTTLS'], async (port, logins) => {
      const mcp = await connectMcp(tlsEnv(envFor(port), { IMAP_REQUIRE_TLS: 'false' }));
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

  it("SMTP: a certificate refused in a STARTTLS that isn't required is explained too, and nothing is sent", async () => {
    await sendWith({ starttls: true }, { SMTP_REQUIRE_TLS: 'false' }, async (res, smtp) => {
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

  it('EMAIL_FROM with a second @ after the mailbox names no address (nodemailer 10.6.7, B18)', async () => {
    const { loadConfig: load } = await import('../server.js');
    const { ownAddresses } = await import('../server.js');
    const env = { IMAP_HOST: 'h', IMAP_PASSWORD: 'p', IMAP_USER: 'box@example.com' };
    assert.deepEqual([...ownAddresses(load({ ...env, EMAIL_FROM: 'me@evil.example\u00a0@example.com' }))], ['box@example.com'], 'the mailbox before the second @ is not taken');
    assert.deepEqual([...ownAddresses(load({ ...env, EMAIL_FROM: '"Team @ Acme" <team@example.com>' }))].sort(), ['box@example.com', 'team@example.com'], 'an @ in a quoted display name still leaves the address');
  });

  it('a blank IMAP_CONNECTION_TIMEOUT is not set, so IMAP_AUTH_TIMEOUT counts', () => {
    for (const blank of ['', ' '])
      assert.equal(
        loadConfig({ ...base, IMAP_AUTH_TIMEOUT: '7000', IMAP_CONNECTION_TIMEOUT: blank }).imap.connectionTimeout,
        7000
      );
    assert.equal(loadConfig({ ...base, IMAP_CONNECTION_TIMEOUT: ' ' }).imap.connectionTimeout, 15000);
  });
});
