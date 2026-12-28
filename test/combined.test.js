// What only 2.3 has (several accounts, the compact format, new_only, hide_automated) together with 2.3.2's fixes: each
// is tested alone in its own file. End to end against the mock servers, each account with a mailbox of its own.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, validateConfig } from '../src/lib/config.js';
import { call, connectConfig } from './support/mcp.js';
import { accountImap, appendRaw, inspect, LAYOUTS, MUTATING_COMMANDS, recordCommands, startSmtp } from './support/mocks.js';

const GMAIL = 'X-GM-EXT-1';
const TRASH = LAYOUTS.gmail.trash;

/** A message as received, with these headers after its Subject. */
const received = (subject, headers = '', body = 'x') =>
  `From: Shop <shop@example.com>\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${encodeURIComponent(subject.slice(0, 40))}@example.com>\r\n` +
  `Date: Tue, 02 Jun 2026 09:30:00 +0000\r\n${headers}\r\n${body}\r\n`;

/** Runs `test` with an MCP client on one mock mailbox for each of `accounts`: `{ name: { layout, plugins, set } }`. */
async function withAccounts(accounts, test, { config: overrides = {}, env: shared = {} } = {}) {
  const servers = {};
  const env = { ...shared };
  let mcp;
  try {
    for (const [i, [name, { layout = 'gmail', plugins = [], set = {} }]] of Object.entries(accounts).entries()) {
      const commands = [];
      const imap = await accountImap(layout, `${name}@example.com`, `pw-${name}`, [...plugins, recordCommands(MUTATING_COMMANDS, commands)]);
      servers[name] = { ...imap, commands };
      const settings = { NAME: name, HOST: '127.0.0.1', PORT: imap.port, TLS: 'false', REQUIRE_TLS: 'false', USER: `${name}@example.com`, PASSWORD: `pw-${name}`, ...set };
      for (const [key, value] of Object.entries(settings)) env[`IMAP_${i + 1}_${key}`] = String(value);
    }
    const config = loadConfig(env);
    assert.deepEqual(validateConfig(config), []);
    for (const account of config.accounts ?? [config]) Object.assign(account, overrides);
    mcp = await connectConfig(config);
    await test(mcp, servers);
  } finally {
    await mcp?.close();
    for (const { server } of Object.values(servers)) await new Promise((resolve) => server.close(resolve));
  }
}

/** A plugin that does `command`, then drops the connection instead of answering. */
const doThenDrop = (command) => (server) => {
  const original = server.getCommandHandler(command);
  server.setCommandHandler(command, (connection, parsed, data, callback) => {
    connection.send = () => connection.socket.destroy();
    return original(connection, parsed, data, callback);
  });
};

describe('the compact format with a message built to be long', () => {
  it('its line has the cut subject, says how much is left out, and stays one line', async () => {
    await withAccounts({ work: {} }, async (mcp, { work }) => {
      await appendRaw(work.port, 'INBOX', received(`long ${'word '.repeat(5_000)}`), []);
      const res = await call(mcp, 'list_emails', { format: 'compact', limit: 2 });
      assert.equal(res.lines.length, 2);
      const line = res.lines.find((l) => l.includes('long word'));
      assert.ok(line.length < 1_000, `${line.length} characters`);
      assert.equal(line.split('\t').length, res.columns.length, 'every column is there');
    });
  });

  it('a newsletter whose text starts after 4 KB of styles has its preview there too', async () => {
    await withAccounts({ work: {} }, async (mcp, { work }) => {
      const html = `<style>${'p { color: red }\r\n'.repeat(400)}</style><p>Hello reader</p>`;
      await appendRaw(work.port, 'INBOX', received('news', 'MIME-Version: 1.0\r\nContent-Type: text/html\r\n', html), []);
      const res = await call(mcp, 'list_emails', { format: 'compact', limit: 1 });
      assert.match(res.lines[0], /\tHello reader(\t|$)/);
    });
  });
});

describe('hide_automated on Gmail beside another kind of server', () => {
  const LIST = 'List-Id: <news.example.com>\r\n';

  it('"all": each account hides and counts its own, in its own way', async () => {
    await withAccounts({ google: { plugins: [GMAIL] }, other: { layout: 'plain' } }, async (mcp, { google, other }) => {
      await appendRaw(google.port, 'INBOX', received('list one', LIST), []);
      await appendRaw(google.port, 'INBOX', received('list two', LIST), []);
      await appendRaw(other.port, 'INBOX', received('list three', LIST), []);
      const plain = await call(mcp, 'list_emails', { account: 'all', limit: 50 });
      const hidden = await call(mcp, 'list_emails', { account: 'all', limit: 50, hide_automated: true });
      assert.deepEqual(hidden.accounts.map((a) => [a.account, a.automated_hidden]), [['google', 2], ['other', 1]]);
      for (const [i, entry] of hidden.accounts.entries()) {
        assert.equal(entry.total_matches, plain.accounts[i].total_matches - entry.automated_hidden);
        assert.ok(!entry.messages.some((m) => m.subject.startsWith('list ')));
      }
    });
  });

  it('"all": each account has its own budget of checks', async () => {
    await withAccounts(
      { one: { plugins: [GMAIL] }, two: { plugins: [GMAIL] } },
      async (mcp) => {
        const res = await call(mcp, 'list_emails', { account: 'all', limit: 5, hide_automated: true });
        assert.deepEqual(res.accounts.map((a) => [a.account, a.messages.length]), [['one', 5], ['two', 5]]);
        assert.ok(res.accounts.every((a) => a.scanned <= 10 && a.total_matches === undefined), JSON.stringify(res.accounts.map((a) => a.scanned)));
      },
      { config: { attachmentScanLimit: 10 } }
    );
  });

  it('all_folders past the budget: at most twice the budget is checked, and the result says that it stopped', async () => {
    await withAccounts(
      { google: { plugins: [GMAIL] } },
      async (mcp) => {
        const res = await call(mcp, 'search_emails', { all_folders: true, hide_automated: true, limit: 50 });
        assert.ok(!res.error, res.error);
        assert.ok(res.scanned <= 20, `${res.scanned} checked`);
        assert.equal(res.total_matches, undefined);
        assert.equal(res.scan_limit_reached, true);
      },
      { config: { attachmentScanLimit: 10 } }
    );
  });
});

describe('new_only with the fixes, two accounts', () => {
  it('on Gmail a new automated email is counted, not listed, and each account keeps its own mark', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'imap-combined-'));
    try {
      await withAccounts(
        { google: { plugins: [GMAIL] }, other: { layout: 'plain' } },
        async (mcp, servers) => {
          const check = () => call(mcp, 'list_emails', { account: 'all', new_only: true, mark_checked: true, hide_automated: true, format: 'compact' });
          await check();
          for (const { port } of Object.values(servers)) {
            await appendRaw(port, 'INBOX', received('a list', 'List-Id: <news.example.com>\r\n'), []);
            await appendRaw(port, 'INBOX', received('for me'), []);
          }
          const res = await check();
          for (const entry of res.accounts) {
            assert.equal(entry.lines.length, 1, entry.account);
            assert.match(entry.lines[0], /for me/);
            assert.equal(entry.automated_hidden, 1, entry.account);
          }
          assert.deepEqual((await check()).accounts.map((a) => a.lines.length), [0, 0], 'nothing is new any more');
        },
        { env: { IMAP_STATE_DIR: join(dir, 'state') } }
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a change in one account, with the fixes', () => {
  const on = { ALLOW_PERMANENT_DELETE: 'true' };

  it('permanent: true goes by way of Trash on Gmail only, and leaves the other account alone', async () => {
    await withAccounts({ google: { plugins: [GMAIL], set: on }, other: { set: on } }, async (mcp, { google, other }) => {
      const before = (await inspect(other.port, 'INBOX')).length;
      assert.equal((await call(mcp, 'delete_email', { account: 'google', uid: 5, permanent: true })).deleted, true);
      assert.ok(google.commands.some((line) => /UID MOVE 5 /i.test(line)));
      assert.deepEqual(other.commands, []);
      assert.equal((await inspect(other.port, 'INBOX')).length, before);
      assert.equal((await call(mcp, 'delete_email', { account: 'other', uid: 5, permanent: true })).deleted, true);
      assert.ok(!other.commands.some((line) => /MOVE|COPY/i.test(line)), 'not Gmail: expunged where it is');
      assert.deepEqual(await inspect(google.port, TRASH), []);
    });
  });

  it('a connection lost in one account says so for it, and the other goes on', async () => {
    await withAccounts({ lost: { plugins: [doThenDrop('UID MOVE')] }, fine: {} }, async (mcp) => {
      const args = { uid: 5, target_folder: 'Archive' };
      assert.match((await call(mcp, 'move_email', { account: 'lost', ...args })).error, /connection was lost while moving UID 5 .*its state is unknown/);
      assert.equal((await call(mcp, 'move_email', { account: 'fine', ...args })).moved, true);
    });
  });

  it("a recipient that can't be read: nothing is sent from the account, and the other's is", async () => {
    const smtp = await startSmtp();
    const send = { ALLOW_SEND: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: smtp.port, SMTP_SECURE: 'false', SMTP_REQUIRE_TLS: 'false', SMTP_USER: 'testuser', SMTP_PASSWORD: 'testpass', EMAIL_FROM: 'me@example.com' };
    try {
      await withAccounts({ work: { set: send }, home: { set: send } }, async (mcp) => {
        const mail = { subject: 's', body: 'b' };
        assert.match((await call(mcp, 'send_email', { account: 'work', to: 'Bob, cat@example.com', ...mail })).error, /"Bob" can't be read as a recipient/);
        assert.equal(smtp.received.length, 0);
        assert.equal((await call(mcp, 'send_email', { account: 'home', to: 'cat@example.com', ...mail })).sent, true);
        assert.equal(smtp.received.length, 1);
      });
    } finally {
      await new Promise((resolve) => smtp.server.close(resolve));
    }
  });
});
