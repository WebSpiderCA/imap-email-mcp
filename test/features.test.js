// 2.1's own features (reply_all and quotes, signatures, attachments, send_draft, uids, all_folders) together with the
// fixes of 2.1.2: each fix has its own tests elsewhere, mostly on one plain email, and here it meets what 2.1 added.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, attachmentRoot, inspect, LAYOUTS, mime, MUTATING_COMMANDS, recordCommands, refuse, startImap, startSmtp, unsolicitedFetch } from './support/mocks.js';

const { archive, drafts, sent, trash } = LAYOUTS.gmail;

/** Runs `test` with a client on a new mock of `layout`, an SMTP server, and `settings`; closes all of them after it. */
async function withServers({ layout = 'gmail', plugins = [], settings = {} }, test) {
  const imap = await startImap(layout, plugins);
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

/** An email from Ann to the owner and Cat, copied to Dan. */
const mail = (id, body = '\r\nhello\r\n', headers = '') =>
  `From: Ann <ann@example.com>\r\nTo: testuser@example.com, Cat <cat@example.com>\r\nCc: Dan <dan@example.com>\r\n` +
  `Subject: plan ${id}\r\nMessage-ID: <${id}@example.com>\r\n${headers}Date: Tue, 02 Jun 2026 09:30:00 +0000\r\n${body}`;

const HTML_AND_FILE = mime('mixed', [
  'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Please pay by Friday</p>',
  'Content-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\nPDF',
]);

/** An attachment folder whose outbox/ holds note.txt. */
function outbox() {
  const { dir } = attachmentRoot();
  mkdirSync(join(dir, 'outbox'), { recursive: true });
  writeFileSync(join(dir, 'outbox', 'note.txt'), 'a note');
  return dir;
}

describe('replies, with the fixes of 2.1.2', () => {
  it('reply_all to an email that is only HTML, with a file: everyone gets it, and the quote has its text', async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const uid = await put(port, archive, mail('html', HTML_AND_FILE));
      const res = await call(mcp, 'send_email', { reply_to_uid: uid, reply_to_folder: archive, reply_all: true, body: 'ok' });
      assert.equal(res.sent, true, res.error);
      const text = String(smtp.received.at(-1).raw ?? smtp.received.at(-1).data);
      assert.match(text, /^> Please pay by Friday/m);
      for (const name of ['ann', 'cat', 'dan']) assert.ok(res.accepted.includes(`${name}@example.com`), name);
    });
  });

  it("a cc that can't be read stops a reply_all, and nobody gets it", async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const uid = await put(port, archive, mail('cc'));
      const reply = { reply_to_uid: uid, reply_to_folder: archive, reply_all: true, body: 'ok' };
      for (const cc of ['Bob', 'eve@example.com fay@example.com', 'eve@example.com, Bob <bob>']) {
        for (const tool of ['create_draft', 'send_email']) {
          const { error } = await call(mcp, tool, { ...reply, cc });
          assert.match(error ?? '', /^Error: cc: .* can't be read as a recipient, so nothing was saved or sent\./, `${tool} ${cc}`);
        }
      }
      assert.equal(smtp.received.length, 0);
      assert.equal((await inspect(port, drafts)).length, 0);
    });
  });
});

describe('drafts and sending them, with the fixes of 2.1.2', () => {
  it("a draft with a file that couldn't be removed after it was sent isn't sent twice", async () => {
    await withServers({ plugins: ['UIDPLUS', refuse('UID STORE')], settings: { ATTACHMENT_DIR: outbox() } }, async ({ mcp, smtp }) => {
      const args = { to: 'bob@example.com', subject: 'file', body: 'see', attachments: ['note.txt'] };
      const { uid } = await call(mcp, 'create_draft', args);
      const first = await call(mcp, 'send_draft', { uid });
      assert.deepEqual([first.sent, first.partial], [true, true], first.error);
      const again = await call(mcp, 'send_draft', { uid });
      assert.match(again.error ?? '', /was already sent by this server|was sent earlier by this server/);
      assert.equal(smtp.received.length, 1);
    });
  });

  it("a forwarded message that a mail program saved as a draft: its sender's signature isn't taken for the owner's", async () => {
    const { base, dir } = attachmentRoot();
    try {
      const file = join(dir, 'signature.txt');
      writeFileSync(file, 'Me, Inc.');
      await withServers({ settings: { SIGNATURE_FILE: file } }, async ({ mcp, port }) => {
        const top = 'From: testuser@example.com\r\nTo: bob@example.com\r\nSubject: Fwd: plan\r\nMIME-Version: 1.0\r\n';
        // Gmail's line, its older one, and Thunderbird's
        for (const line of ['---------- Forwarded message ---------', '---------- Forwarded message ----------', '-------- Forwarded Message --------']) {
          const theirs = `${line}\nFrom: Ann <ann@example.com>\n\nhello\n\n-- \nAnn, Ltd.\n`;
          const uid = await put(port, drafts, `${top}\r\nsee below\r\n\r\n${theirs.replaceAll('\n', '\r\n')}`, ['\\Draft']);
          const res = await call(mcp, 'update_draft', { uid, body: `see page 2\n\n${theirs}` });
          assert.ok(!res.error, res.error);
          const { text } = (await inspect(port, drafts)).at(-1).parsed;
          assert.match(text, /^see page 2\n/);
          assert.match(text, /\n-- \nAnn, Ltd\.\n\n-- \nMe, Inc\.\n$/, `${line}: the owner has a signature of their own`);
          // The new version has it, so another change doesn't add a second one.
          const again = await call(mcp, 'update_draft', { uid: res.new_uid, body: text });
          assert.ok(!again.error, again.error);
          assert.equal((await inspect(port, drafts)).at(-1).parsed.text.split('Me, Inc.').length, 2);

          const html = `<div class="quote"><div dir="ltr" class="attr">${line}<br>From: Ann</div>hello<br>-- <br>Ann, Ltd.</div>`;
          const inHtml = await put(port, drafts, `${top}Content-Type: text/html; charset=utf-8\r\n\r\n<p>see below</p>${html}`, ['\\Draft']);
          const made = await call(mcp, 'update_draft', { uid: inHtml, html: `<p>see page 2</p>${html}` });
          assert.ok(!made.error, made.error);
          assert.match(String((await inspect(port, drafts)).at(-1).parsed.html), /Ann, Ltd\.[^]*-- <br>Me, Inc\./, `${line}, HTML`);
        }
      });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('uids, folders and lists, with the fixes of 2.1.2', () => {
  it('delete_email takes one uid, whatever permanent is, and a permanent that is text is refused', async () => {
    await withServers({ plugins: ['UIDPLUS'], settings: { ALLOW_PERMANENT_DELETE: 'true' } }, async ({ mcp, port }) => {
      const before = (await inspect(port, 'INBOX')).length;
      for (const permanent of [undefined, false, true]) {
        const { error } = await call(mcp, 'delete_email', { uids: [3, 5], permanent });
        assert.equal(error, 'Error: delete_email deletes one message at a time: give uid, not uids');
      }
      assert.match((await call(mcp, 'delete_email', { uid: 3, permanent: 'true' })).error ?? '', /permanent must be/);
      assert.equal((await inspect(port, 'INBOX')).length, before);
      assert.equal((await inspect(port, trash)).length, 0);
    });
  });

  it("a move of several uids says for each what the server refused, with the server's words", async () => {
    await withServers({ layout: 'plain', plugins: [refuse('UID COPY')] }, async ({ mcp, port }) => {
      const res = await call(mcp, 'move_email', { uids: [3, 5], target_folder: LAYOUTS.plain.archive });
      const words = JSON.stringify(res);
      assert.match(words, /nothing changed/);
      assert.match(words, /the server said/);
      assert.ok((await inspect(port, 'INBOX')).some((m) => m.uid === 3), 'still there');
    });
  });

  it('all_folders with has_attachment lists both emails that share an ID, when they differ', async () => {
    await withServers({}, async ({ mcp, port }) => {
      await put(port, sent, mail('shared', HTML_AND_FILE));
      await put(port, archive, mail('shared', HTML_AND_FILE).replace('Subject: plan shared', 'Subject: plan shared, changed'));
      const res = await call(mcp, 'search_emails', { all_folders: true, has_attachment: true, subject: 'plan shared' });
      const rows = res.messages ?? [];
      assert.deepEqual(rows.map((m) => m.subject).sort(), ['plan shared', 'plan shared, changed'], JSON.stringify(res));
      assert.ok(rows.every((m) => m.duplicate_message_id === true));
      assert.ok(rows.every((m) => m.preview === 'Please pay by Friday'), 'previews of HTML with a file');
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

describe('a mail server that ignores the letter case of folder names', () => {
  it("another spelling of Trash is still Trash, and another spelling of a move's source is the same folder", async () => {
    const { archive: filed, trash } = LAYOUTS.plain;
    /** A mock server's plugin: a folder's name is found in any letter case. */
    const ignoresCase = (server) => {
      const exact = server.getMailbox;
      server.getMailbox = function getMailbox(path) {
        const known = Object.keys(this.folderCache).find((name) => name.toLowerCase() === path.toLowerCase());
        return exact.call(this, known ?? path);
      };
    };
    const sent = [];
    await withServers({ layout: 'plain', plugins: ['UIDPLUS', ignoresCase, recordCommands(MUTATING_COMMANDS, sent)] }, async ({ mcp, port }) => {
      const raw = 'From: ann@example.com\r\nSubject: kept\r\n\r\nhi\r\n';
      const inTrash = await put(port, trash, raw);
      const inFiled = await put(port, filed, raw);
      sent.length = 0;
      for (const folder of [trash.toUpperCase(), trash.toLowerCase()]) {
        const { error } = await call(mcp, 'delete_email', { uid: inTrash, folder });
        assert.ok(error?.startsWith(`Error: The email is already in Trash ("${trash}").`), `${folder}: ${error}`);
      }
      const { error } = await call(mcp, 'move_email', { uid: inFiled, source_folder: filed.toUpperCase(), target_folder: filed });
      assert.match(error ?? '', /^Error: source_folder and target_folder are the same folder on this server/);
      assert.deepEqual(sent, [], 'nothing was changed');
    });
  });
});
