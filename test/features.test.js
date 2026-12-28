// 2.2's own features (get_thread, forwarding, a delete with uids, IMAP_TOOLS) together with the fixes of 2.2.1: each
// fix has its own tests elsewhere, mostly on one plain email, and here it meets what only 2.2 and later have.
import { simpleParser } from 'mailparser';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, mime, refuse, startImap, startSmtp, unsolicitedFetch } from './support/mocks.js';

const { archive, drafts, sent, trash } = LAYOUTS.gmail;

/** Runs `test` with a client on a new Gmail mock, an SMTP server, and `settings`; closes all of them after it. */
async function withServers({ plugins = [], settings = {} }, test) {
  const imap = await startImap('gmail', plugins);
  const smtp = await startSmtp();
  const { port } = imap.address();
  const mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), ...settings }));
  try {
    await test({ mcp, port, smtp });
  } finally {
    await mcp.close();
    await new Promise((done) => imap.close(done));
    await new Promise((done) => smtp.server.close(done));
  }
}

/** Puts a message in a folder and gives its UID. */
async function put(port, folder, raw, flags = []) {
  await appendRaw(port, folder, raw, flags);
  return (await inspect(port, folder)).at(-1).uid;
}

/** An email of the conversation "plan": its ID, the one it answers, more headers and its body. */
const mail = (id, { parent, from = 'Ann <ann@example.com>', headers = '', body = '\r\nhello\r\n' } = {}) =>
  `From: ${from}\r\nTo: me@example.com\r\nSubject: plan\r\nMessage-ID: <${id}@example.com>\r\n` +
  (parent ? `In-Reply-To: <${parent}@example.com>\r\nReferences: <${parent}@example.com>\r\n` : '') +
  `${headers}Date: Tue, 02 Jun 2026 09:30:00 +0000\r\n${body}`;

const HTML_AND_FILE = mime('mixed', [
  'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Please pay by Friday</p>',
  'Content-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\nPDF',
]);

describe('forwarding, with the fixes of 2.2.1', () => {
  it("a recipient that can't be read stops a forward, in a draft and in a send", async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      for (const to of ['Bob, cat@example.com', 'ann@example.com cat@example.com', 'ann@example.com, Bob <bob>', ':;']) {
        for (const tool of ['create_draft', 'send_email']) {
          const { error } = await call(mcp, tool, { forward_uid: 7, to, body: 'see' });
          assert.match(error ?? '', /^Error: to: .* can't be read as a recipient, so nothing was saved or sent\./, `${tool} ${to}`);
        }
      }
      assert.equal(smtp.received.length, 0);
      assert.equal((await inspect(port, drafts)).length, 0);
    });
  });

  it('an email that is only HTML, with a file: the forward has its text and the file', async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const uid = await put(port, archive, mail('html', { body: HTML_AND_FILE }));
      const res = await call(mcp, 'send_email', { forward_uid: uid, forward_folder: archive, to: 'cat@example.com', body: 'see' });
      assert.equal(res.sent, true, res.error);
      const parsed = await simpleParser(smtp.received[0].raw);
      assert.match(parsed.text, /Forwarded message[\s\S]*Please pay by Friday/);
      assert.deepEqual(parsed.attachments.map((a) => a.filename), ['a.pdf']);
    });
  });

  it('a forward saved as a draft: send_draft sends it once, also when it could not be removed', async () => {
    const isDeleted = (data) => /\\Deleted/i.test(String(data));
    await withServers({ plugins: [refuse('UID STORE', isDeleted)] }, async ({ mcp, smtp }) => {
      const draft = await call(mcp, 'create_draft', { forward_uid: 7, to: 'cat@example.com', body: 'see' });
      const first = await call(mcp, 'send_draft', { uid: draft.uid });
      assert.deepEqual([first.sent, first.partial], [true, true], first.error);
      const again = await call(mcp, 'send_draft', { uid: draft.uid });
      assert.match(again.error ?? '', /was already sent by this server/);
      assert.equal(smtp.received.length, 1);
    });
  });

  it('update_draft keeps the forwarded email named, with a group that names no one', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const to = 'undisclosed-recipients:;, cat@example.com';
      const draft = await call(mcp, 'create_draft', { forward_uid: 7, to, body: 'see' });
      assert.equal(draft.to, to, draft.error);
      const res = await call(mcp, 'update_draft', { uid: draft.uid, subject: 'changed' });
      assert.equal(res.to, to, res.error);
      const { raw } = (await inspect(port, drafts)).at(-1);
      assert.match(String(raw), /^X-Forwarded-Message-Id: <msg7@example\.com>\r?$/im);
    });
  });
});

describe('get_thread, with the fixes of 2.2.1', () => {
  it('a very long subject, sender or address list of one email is cut, and the others are shown whole', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const uid = await put(port, 'INBOX', mail('one'));
      const many = Array.from({ length: 300 }, (_, i) => `p${i}@example.com`).join(',\r\n ');
      const huge = mail('two', { parent: 'one', headers: `Cc: ${many}\r\n` }).replace('Subject: plan', `Subject: Re: plan${' word'.repeat(5_000)}`);
      await put(port, 'INBOX', huge);
      const res = await call(mcp, 'get_thread', { uid });
      assert.equal(res.messages?.length, 2, res.error);
      assert.equal(res.messages[0].subject, 'plan');
      assert.ok(res.messages[1].subject.length < 600, `${res.messages[1].subject.length} characters`);
      assert.ok(JSON.stringify(res).length < 5_000);
    });
  });

  it('a newsletter in the conversation has a preview, although its HTML starts with 4 KB of styles', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const uid = await put(port, 'INBOX', mail('one'));
      const styles = `<style>${'p { color: red } '.repeat(400)}</style>`;
      await put(port, 'INBOX', mail('two', { parent: 'one', headers: 'MIME-Version: 1.0\r\nContent-Type: text/html\r\n', body: `\r\n${styles}<p>Hello there</p>\r\n` }));
      const res = await call(mcp, 'get_thread', { uid });
      assert.deepEqual(res.messages?.map((m) => m.preview), ['hello', 'Hello there'], res.error);
    });
  });

  it('a folder that the server refuses to open: its own words', async () => {
    await withServers({}, async ({ mcp }) => {
      const { error } = await call(mcp, 'get_thread', { uid: 1, folder: 'Nope' });
      assert.match(error ?? '', /^Error: Could not open the folder "Nope": the mail server refused \(the server said ".+"\)/);
    });
  });
});

describe('a delete with uids, with the fixes of 2.2.1', () => {
  it("the server's reason for a message it refused, and the rest deleted", async () => {
    const isSix = (data) => /^\S+ UID (?:MOVE|COPY) 6 /.test(String(data));
    await withServers({ plugins: [refuse('UID MOVE', isSix, 'over quota'), refuse('UID COPY', isSix, 'over quota')] }, async ({ mcp, port }) => {
      const res = await call(mcp, 'delete_email', { uids: [5, 6, 7] });
      assert.deepEqual(res.moved, [5, 7], res.error);
      assert.match(res.failed?.[6] ?? '', /\(the server said "over quota"\); nothing changed$/);
      assert.ok((await inspect(port, 'INBOX')).some((m) => m.uid === 6));
      assert.equal((await inspect(port, trash)).length, 2);
    });
  });

  it('permanent as text is refused before anything is deleted, and so is permanent with uids', async () => {
    await withServers({ settings: { ALLOW_PERMANENT_DELETE: 'true' } }, async ({ mcp, port }) => {
      const before = (await inspect(port, 'INBOX')).length;
      assert.match((await call(mcp, 'delete_email', { uids: [5, 6], permanent: 'false' })).error ?? '', /permanent must be true or false/);
      assert.ok((await call(mcp, 'delete_email', { uids: [5, 6], permanent: true })).error);
      assert.equal((await inspect(port, 'INBOX')).length, before);
      assert.equal((await inspect(port, trash)).length, 0);
    });
  });
});

describe('IMAP_TOOLS, with the fixes of 2.2.1', () => {
  it('read only: the fixes for reading are there, and nothing that writes is', async () => {
    await withServers({ settings: { IMAP_TOOLS: 'read', ALLOW_PERMANENT_DELETE: 'true' } }, async ({ mcp, port }) => {
      const names = (await mcp.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['get_email', 'get_thread', 'list_emails', 'list_folders', 'search_emails']);
      const uid = await put(port, 'INBOX', mail('html', { body: HTML_AND_FILE }));
      assert.equal((await call(mcp, 'get_email', { uid })).text?.trim(), 'Please pay by Friday');
      assert.ok((await call(mcp, 'delete_email', { uid, permanent: true })).error);
      assert.ok((await inspect(port, 'INBOX')).some((m) => m.uid === uid));
    });
  });

  it('send_draft alone: the draft is sent once, its original named in the Sent copy too', async () => {
    await withServers({ settings: { IMAP_TOOLS: 'send_draft' } }, async ({ mcp, port, smtp }) => {
      assert.deepEqual((await mcp.listTools()).tools.map((t) => t.name), ['send_draft']);
      const raw = mail('mine', { from: 'me@example.com', headers: 'X-Forwarded-Message-Id: <msg7@example.com>\r\nFcc: imap://x/Sent\r\n' });
      const uid = await put(port, drafts, raw, ['\\Draft']);
      const res = await call(mcp, 'send_draft', { uid });
      assert.deepEqual([res.sent, res.draft], [true, 'removed'], res.error);
      assert.equal(smtp.received.length, 1);
      const copy = String((await inspect(port, sent)).at(-1).raw);
      assert.match(copy, /^X-Forwarded-Message-Id: <msg7@example\.com>/im);
      assert.doesNotMatch(copy, /^Fcc:/im, "the mail program's own note is left out");
    });
  });
});

describe('a server that reports a change by another program in the middle of a list', () => {
  it('the list has only the emails it asked for', async () => {
    const state = {};
    await withServers({ plugins: [unsolicitedFetch(state)] }, async ({ mcp }) => {
      const plain = await call(mcp, 'list_emails', { limit: 2 });
      const [{ uid: first }] = plain.messages;
      // A row for an email that wasn't asked for, one for a listed email that has only its flags, and one without a UID.
      for (const row of [{ seq: 99, uid: 99 }, { seq: first, uid: first }, { seq: 1, uid: undefined }]) {
        state.row = row;
        assert.deepEqual((await call(mcp, 'list_emails', { limit: 2 })).messages.map((m) => [m.uid, m.subject]), plain.messages.map((m) => [m.uid, m.subject]));
        const found = await call(mcp, 'search_emails', { unseen_only: false, limit: 2 });
        assert.deepEqual(found.messages.map((m) => m.uid), plain.messages.map((m) => m.uid), found.error);
      }
    });
  });
});

describe("get_email's include_html", () => {
  it('given as the text "false" doesn\'t give the HTML, and everything else is read as before', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const uid = await put(port, archive, 'Subject: page\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>\r\n');
      const given = async (value) => 'html' in (await call(mcp, 'get_email', { uid, folder: archive, include_html: value }));
      for (const value of ['false', ' FALSE ', false, null, 0, '']) assert.equal(await given(value), false, JSON.stringify(value));
      for (const value of [true, 'true', 1]) assert.equal(await given(value), true, JSON.stringify(value));
    });
  });
});
