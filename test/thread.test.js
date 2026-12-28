// get_thread: by message IDs, References and subject, and by X-GM-THRID in Gmail's All Mail; its bounds.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { replyableId } from '../server.js';
import { call, connectMcp, envFor } from './support/mcp.js';
import { hoodiecrow, LAYOUTS } from './support/mocks.js';

const threadDay = (d, h = 12) => new Date(Date.UTC(2026, 3, d, h));

/** A plain-layout mailbox with `inbox` in INBOX and `sent` in INBOX.Sent, served on 127.0.0.1; `run(client)` then closes both. */
async function withThreadServer({ inbox = [], sent = [], plugins = [] }, run, env = {}) {
  const storage = LAYOUTS.plain.storage();
  storage.INBOX = { messages: inbox };
  storage['INBOX.'].folders.Sent.messages = sent;
  const server = hoodiecrow({ storage, plugins });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = await connectMcp(envFor(server.address().port, env));
  try {
    await run(client);
  } finally {
    await client.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

// R2.2: what get_thread keeps of each message's IDs (SE3), the IDs no search can take (SE6), the IDs it reports (SE7).
describe('get_thread: the IDs it follows and reports (R2.2, SE3, SE6, SE7)', () => {

  it('an ID with a format character (a bidi override, a zero-width space) is not reported or named in a reply (R2.2 nit)', async () => {
    // hoodiecrow serves a raw string's characters as bytes, so the UTF-8 is given as its bytes
    const utf8 = (s) => Buffer.from(s).toString('latin1');
    const inbox = [
      { raw: utf8('From: a@example.com\r\nSubject: bidi\r\nMessage-ID: <evil\u{202E}gnp.exe@example.com>\r\n\r\nx\r\n'), internaldate: threadDay(1) },
      { raw: utf8('From: b@example.com\r\nSubject: Re: bidi\r\nMessage-ID: <ok-bidi@example.com>\r\nIn-Reply-To: <zero\u{200B}width@example.com>\r\n\r\ny\r\n'), internaldate: threadDay(2) },
    ];
    await withThreadServer({ inbox }, async (client) => {
      const bidi = await call(client, 'get_thread', { uid: 1, previews: false });
      assert.ok(!bidi.error, bidi.error);
      assert.equal(bidi.messages[0].message_id, undefined);
      const reply = await call(client, 'get_thread', { uid: 2, previews: false });
      assert.ok(!reply.error, reply.error);
      const own = reply.messages.find((m) => m.uid === 2);
      assert.deepEqual([own.message_id, own.in_reply_to], ['<ok-bidi@example.com>', undefined]);
    });
    assert.equal(replyableId('<café@example.com>'), true, 'non-ASCII stays');
    for (const id of ['<a\u{202E}@example.com>', '<a\u{200B}@example.com>', '<a\u{2066}b@example.com>', '<a\u{FEFF}@example.com>']) {
      assert.equal(replyableId(id), false, JSON.stringify(id));
    }
  });
});
