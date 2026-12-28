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

  it("a forward that another mail program saved as a draft: its sender's signature isn't taken for the owner's, which goes above it", async () => {
    const { base, dir } = attachmentRoot();
    const own = join(dir, 'sig.txt');
    writeFileSync(own, 'Old Me');
    try {
      await withServers({ settings: { SIGNATURE_FILE: own } }, async ({ mcp: client, port }) => {
        const latest = async (subject) => (await inspect(port, drafts)).filter((m) => m.parsed.subject === subject && !m.flags.includes('\\Deleted')).at(-1);
        // Gmail's line, its older one, and Thunderbird's
        for (const line of ['---------- Forwarded message ---------', '---------- Forwarded message ----------', '-------- Forwarded Message --------']) {
          const text = `${line}\nFrom: Ann <ann@example.com>\n\nhi\n\n-- \nAnn, Ltd.`;
          const html = `<div class="quote"><div dir="ltr" class="attr">${line}<br>From: Ann</div>hi<br>-- <br>Ann, Ltd.</div>`;
          for (const [type, field, theirs, signature] of [
            ['plain', 'body', `\n\n${text}`, '\n\n-- \n'],
            ['html', 'html', html, '<br><br>-- <br>'],
          ]) {
            writeFileSync(own, 'Old Me');
            const subject = `Fwd: ${type} ${line}`;
            const head = `To: bob@example.com\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/${type}; charset=utf-8`;
            await appendRaw(port, drafts, `${head}\r\n\r\n${`see below${theirs}`.replaceAll('\n', '\r\n')}`, ['\\Draft']);
            const saved = async () => {
              const { parsed } = await latest(subject);
              return String(field === 'html' ? parsed.html : parsed.text).trimEnd();
            };
            const change = async (value) => {
              const res = await call(client, 'update_draft', { uid: (await latest(subject)).uid, [field]: value });
              assert.equal(res.updated, true, JSON.stringify(res));
              return saved();
            };
            const space = field === 'html' ? '<br><br>' : '';
            const signed = await change(`see page 2${theirs}`);
            assert.equal(signed, `see page 2${signature}Old Me${space}${theirs}`, subject);
            // The draft has the owner's signature now: no edit adds a second one, not even with another signature in the file.
            writeFileSync(own, 'New Me');
            const edited = signed.replace('page 2', 'page 3').replace('hi', 'hello');
            assert.equal(await change(edited), edited, subject);
          }
        }
        // An email of the owner's own, forwarded as text: the signature in it isn't this draft's.
        const mine = '\n\n---------- Forwarded message ---------\nFrom: Me\n\nhi\n\n-- \nNew Me';
        const first = await call(client, 'create_draft', { to: 'bob@example.com', subject: 'Fwd: mine', body: 'x', signature: false });
        const forwarded = await call(client, 'update_draft', { uid: first.uid ?? (await latest('Fwd: mine')).uid, body: `ok${mine}` });
        assert.equal(forwarded.updated, true, JSON.stringify(forwarded));
        assert.equal(String((await latest('Fwd: mine')).parsed.text).trimEnd(), `ok\n\n-- \nNew Me${mine}`);
        // Where the forwarded text starts, and what isn't one: [the HTML given, the HTML saved]
        const line = '---------- Forwarded message ---------';
        const quote = `<p>ok</p><blockquote><div>${line}<br>hi<br>-- <br>Ann</div></blockquote>`;
        const cases = [
          [quote, `${quote}<br><br>-- <br>New Me`],
          [`${quote}<p>see</p><div>${line}<br>a</div>`, `${quote}<p>see</p><br><br>-- <br>New Me<br><br><div>${line}<br>a</div>`],
          [`see<br>${line}<br>a`, `see<br><br>-- <br>New Me<br><br>${line}<br>a`],
          [`see\n${line}\na`, `see\n<br><br>-- <br>New Me<br><br>${line}\na`],
          [`<div>${line}<br>a</div>`, `-- <br>New Me<br><br><div>${line}<br>a</div>`],
          [`see<br><br><br><br><div>${line}<br>a</div>`, `see<br><br>-- <br>New Me<br><br><br><br><div>${line}<br>a</div>`],
          [`\n\n${line}<br>a`, `\n-- <br>New Me<br><br>\n${line}<br>a`],
          [`see <b>${line}</b><br>a`, `see <br><br>-- <br>New Me<br><br><b>${line}</b><br>a`],
          // The owner's own signature in a quote, and one that only starts like it
          ['<p>ok</p><blockquote>hi<br>-- <br>New Me</blockquote>', '<p>ok</p><blockquote>hi<br>-- <br>New Me</blockquote><br><br>-- <br>New Me'],
          [`ok<div>${line}<br>-- <br>New Men</div>`, `ok<br><br>-- <br>New Me<br><br><div>${line}<br>-- <br>New Men</div>`],
          ['-- <br>my own line', '-- <br>my own line<br><br>-- <br>New Me'],
          ['see -- <br>New Me', 'see -- <br>New Me<br><br>-- <br>New Me'],
          // An email of the owner's own, forwarded: the signature in it isn't this draft's.
          [`ok<div>${line}<br>hi<br>-- <br>New Me</div>`, `ok<br><br>-- <br>New Me<br><br><div>${line}<br>hi<br>-- <br>New Me</div>`],
          ['<br>> -- <br>New Me', '<br>> -- <br>New Me<br><br>-- <br>New Me'],
          ['<p>ok</p><div><br>-- <br>New Me</div>', '<p>ok</p><div><br>-- <br>New Me</div>'],
          [`ok<br><br>-- <br>New Me\n${line}<br>a`, `ok<br><br>-- <br>New Me\n${line}<br>a`],
          [`-- <br>New Me \n  ${line}<br>a`, `-- <br>New Me \n  ${line}<br>a`],
          [`<pre>see<br>  ${line}<br>a</pre>`, `<pre>see<br><br>-- <br>New Me<br><br>  ${line}<br>a</pre>`],
          [`\u00a0<div>${line}</div>`, `\u00a0-- <br>New Me<br><br><div>${line}</div>`],
          [`see<br-x>${line}<br>a`, `see<br-x><br><br>-- <br>New Me<br><br>${line}<br>a`],
          [`a < b > -- <br>New Me`, `a < b > -- <br>New Me<br><br>-- <br>New Me`],
        ];
        for (const [i, [html, expected]] of cases.entries()) {
          const subject = `forward or not ${i}`;
          const made = await call(client, 'create_draft', { to: 'bob@example.com', subject, body: 'ok', html, signature: false });
          assert.equal(made.created, true, JSON.stringify(made));
          const signed = await call(client, 'update_draft', { uid: made.uid ?? (await latest(subject)).uid, html });
          assert.equal(signed.updated, true, JSON.stringify(signed));
          const saved = async () => String((await latest(subject)).parsed.html).trimEnd();
          assert.equal(await saved(), expected);
          // Another signature in the file: the draft keeps the one it has.
          writeFileSync(own, 'Newer Me');
          const again = await call(client, 'update_draft', { uid: (await latest(subject)).uid, html: expected });
          assert.equal(again.updated, true, JSON.stringify(again));
          assert.equal(await saved(), expected);
          writeFileSync(own, 'New Me');
        }
        // What is a tag before "-- <br>": [the HTML given, whether it is signed already]
        const tagged = [
          [`ok<p title="a > b">-- <br>New Me</p>`, true],
          [`ok<p title=${'a'.repeat(3000)}>-- <br>New Me</p>`, true],
          [`ok<!-- c -->-- <br>New Me`, false],
        ];
        for (const [i, [html, isSigned]] of tagged.entries()) {
          const subject = `tag ${i}`;
          const made = await call(client, 'create_draft', { to: 'bob@example.com', subject, body: 'ok', html, signature: false });
          assert.equal(made.created, true, JSON.stringify(made));
          const res = await call(client, 'update_draft', { uid: (await latest(subject)).uid, html });
          assert.equal(res.updated, true, JSON.stringify(res));
          assert.equal(String((await latest(subject)).parsed.html).trimEnd(), isSigned ? html : `${html}<br><br>-- <br>New Me`);
        }
        // A signature that itself holds a line like a forwarded text's first
        writeFileSync(own, `My Sig\n\n${line}\nMore`);
        const inIt = `-- \nMy Sig\n\n${line}\nMore`;
        for (const [i, below] of ['', `\n\n${line}\nhi`].entries()) {
          const subject = `line in the signature ${i}`;
          const body = `ok\n\n${inIt}${below}`;
          const html = body.replaceAll('\n', '<br>');
          const made = await call(client, 'create_draft', { to: 'bob@example.com', subject, body: 'ok', html: 'ok', signature: false });
          assert.equal(made.created, true, JSON.stringify(made));
          const res = await call(client, 'update_draft', { uid: (await latest(subject)).uid, body, html });
          assert.equal(res.updated, true, JSON.stringify(res));
          const { parsed } = await latest(subject);
          assert.deepEqual([String(parsed.text).trimEnd(), String(parsed.html).trimEnd()], [body, html]);
        }
        writeFileSync(own, 'New Me');
        // One that starts with such a line: the draft keeps it when the file has another one.
        writeFileSync(own, `${line}\nOld`);
        const old = { to: 'bob@example.com', subject: 'line first', body: 'ok', html: 'ok' };
        assert.equal((await call(client, 'create_draft', old)).created, true);
        writeFileSync(own, 'New Me');
        const edit = { body: `ok2\n\n-- \n${line}\nOld`, html: `ok2<br><br>-- <br>${line}<br>Old` };
        const edited = await call(client, 'update_draft', { uid: (await latest('line first')).uid, ...edit });
        assert.equal(edited.updated, true, edited.error);
        const kept = (await latest('line first')).parsed;
        assert.deepEqual([String(kept.text).trimEnd(), String(kept.html).trimEnd()], [edit.body, edit.html]);
        // An old signature that is moved below a forwarded text is part of that text.
        const made = await call(client, 'create_draft', { to: 'bob@example.com', subject: 'moved', body: 'see' });
        assert.equal(made.created, true, JSON.stringify(made));
        writeFileSync(own, 'Newer Me');
        const below = `${line}\nhi\n\n-- \nNew Me`;
        const moved = await call(client, 'update_draft', { uid: (await latest('moved')).uid, body: `see\n\n${below}` });
        assert.equal(moved.updated, true, JSON.stringify(moved));
        assert.equal(String((await latest('moved')).parsed.text).trimEnd(), `see\n\n-- \nNewer Me\n\n${below}`);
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
