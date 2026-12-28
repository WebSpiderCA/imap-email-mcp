
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { call, connectMcp, envFor } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, startImap } from './support/mocks.js';
import { formatAddresses } from '../server.js';

const require = createRequire(import.meta.url);

describe('replies and addresses', () => {
  let imap;
  let port;
  let mcp;
  before(async () => {
    imap = await startImap('gmail');
    port = imap.address().port;
    mcp = await connectMcp(envFor(port));
  });
  after(async () => {
    await mcp.close();
    await new Promise((resolve) => imap.close(resolve));
  });
  const addressparser = require('nodemailer/lib/addressparser');

  it("an address group's name is shown without <>, and is never read back as an address", () => {
    const group = (name) => ({ name, address: '' }); // as imapflow gives a group in an envelope
    assert.equal(formatAddresses([group('undisclosed-recipients')]), 'undisclosed-recipients');
    assert.equal(formatAddresses([group('Team, A'), { address: 'a@example.com' }]), '"Team, A", a@example.com');
    const tricky = formatAddresses([
      group('evil@attacker.example'),
      group('Boss evil@attacker.example'),
      group('Team'),
    ]);
    assert.equal(tricky, '"evil@attacker.example":;, "Boss evil@attacker.example":;, Team');
    assert.deepEqual(
      addressparser(tricky, { flatten: true }).filter((a) => a.address),
      [],
      'given back as to, no recipient'
    );
  });
});

describe("update_draft on a draft from another of the user's addresses", () => {
  it('says that the sender is EMAIL_FROM now, and only then', async (t) => {
    const imap = await startImap('gmail');
    t.after(() => imap.close());
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port));
    t.after(() => mcp.close());
    const { drafts } = LAYOUTS.gmail;
    for (const [from, expected] of [
      ['Support <support@example.com>', { from: 'Support <support@example.com>', to: 'me@example.com' }],
      ['Another Name <ME@example.com>', undefined],
    ]) {
      await appendRaw(port, drafts, `From: ${from}\r\nTo: a@example.com\r\nSubject: s\r\n\r\nx\r\n`, ['\\Draft']);
      const uid = (await inspect(port, drafts)).at(-1)?.uid;
      assert.deepEqual((await call(mcp, 'update_draft', { uid, subject: 't' })).from_changed, expected);
    }
  });
});
