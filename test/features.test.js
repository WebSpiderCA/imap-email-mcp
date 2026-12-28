// 2.0's own twelve tools with the fixes of 2.0.2: each fix has its own tests elsewhere, mostly on one plain email, and
// here it meets what a user of 2.0 does with it. 2.0 has no send_draft, uids, attachments folder or previews.
import assert from 'node:assert/strict';
import { ImapFlow } from 'imapflow';
import { describe, it, mock } from 'node:test';
import nodemailer from 'nodemailer';

import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, mime, MUTATING_COMMANDS, recordCommands, refuse, startImap, startSmtp, unsolicitedFetch } from './support/mocks.js';

const { archive, drafts } = LAYOUTS.gmail;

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

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** A draft as a mail program saves it: text and HTML that shows an image, and a PDF. */
const draftWithFiles = () => {
  // mime's own boundary is BB: the inner parts need another one.
  const alternative = mime('alternative', [
    'Content-Type: text/plain; charset=utf-8\r\n\r\nSee the plan',
    'Content-Type: text/html; charset=utf-8\r\n\r\n<p>See the plan <img src="cid:logo@x"></p>',
  ]).replaceAll('BB', 'inner');
  const parts = [
    alternative.replace(/^MIME-Version.*\r\n/, ''),
    `Content-Type: image/png; name="logo.png"\r\nContent-ID: <logo@x>\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-Transfer-Encoding: base64\r\n\r\n${PNG.toString('base64')}`,
    'Content-Type: application/pdf; name="plan.pdf"\r\nContent-Disposition: attachment; filename="plan.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nUERG',
  ];
  return `From: me@example.com\r\nTo: Ann <ann@example.com>\r\nSubject: plan\r\n${mime('mixed', parts)}`;
};

describe('drafts', () => {
  it("update_draft keeps a draft's files, also the image that its HTML shows, and says which", async () => {
    await withServers({}, async ({ mcp, port }) => {
      const uid = await put(port, drafts, draftWithFiles(), ['\\Draft']);
      const res = await call(mcp, 'update_draft', { uid, subject: 'plan 2' });
      assert.ok(!res.error, res.error);
      assert.deepEqual(res.kept_attachments, [{ filename: 'logo.png', size: PNG.length }, { filename: 'plan.pdf', size: 3 }]);
      const { parsed, raw } = (await inspect(port, drafts)).find((m) => m.uid === res.new_uid);
      const [logo, plan] = parsed.attachments;
      assert.deepEqual([logo.filename, logo.cid, logo.contentType], ['logo.png', 'logo@x', 'image/png']);
      assert.ok(logo.content.equals(PNG), "the image's bytes are the ones it had");
      assert.deepEqual([plan.filename, String(plan.content), plan.contentType], ['plan.pdf', 'PDF', 'application/pdf']);
      assert.match(String(raw), /cid:logo@x/, 'the HTML still shows the image by its ID');
      // A second change must not lose or double them.
      const again = await call(mcp, 'update_draft', { uid: res.new_uid, body: 'new', html: '<p>new</p>' });
      assert.equal(again.kept_attachments?.length, 2, again.error);
      assert.equal('html' in again, false, 'both were given');
    });
  });

  it("a new body alone leaves the draft's HTML, and the result says so; html \"\" takes it away", async () => {
    await withServers({}, async ({ mcp, port }) => {
      const made = await call(mcp, 'create_draft', { to: 'a@example.com', subject: 's', body: 'old', html: '<p>old</p>' });
      const res = await call(mcp, 'update_draft', { uid: made.uid, body: 'new' });
      assert.match(res.html ?? '', /^unchanged: the draft still has its old HTML/);
      const bare = await call(mcp, 'update_draft', { uid: res.new_uid, html: '' });
      assert.equal(bare.html, undefined, bare.error);
      assert.ok(!(await inspect(port, drafts)).at(-1).parsed.html);
    });
  });

  it('a draft without files has no kept_attachments', async () => {
    await withServers({}, async ({ mcp }) => {
      const { uid } = await call(mcp, 'create_draft', { to: 'a@example.com', subject: 's', body: 'b' });
      const res = await call(mcp, 'update_draft', { uid, body: 'c' });
      assert.ok(!res.error, res.error);
      assert.equal('kept_attachments' in res, false);
    });
  });
});

describe('replies', () => {
  it('goes to the sender, threads, and has only what the caller wrote: 2.0 adds no quote', async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const raw =
        'From: "Lee, Ann" <ann@example.com>\r\nTo: testuser@example.com, Cat <cat@example.com>\r\nSubject: plan\r\n' +
        'Message-ID: <plan@example.com>\r\nReferences: <root@example.com>\r\n\r\nhello\r\n';
      const uid = await put(port, archive, raw);
      const res = await call(mcp, 'send_email', { reply_to_uid: uid, reply_to_folder: archive, to: null, body: 'ok' });
      assert.deepEqual(res.accepted, ['ann@example.com'], res.error);
      const saved = (await inspect(port, LAYOUTS.gmail.sent)).at(-1).parsed;
      assert.deepEqual([saved.subject, saved.inReplyTo, saved.text.trim()], ['Re: plan', '<plan@example.com>', 'ok']);
      assert.deepEqual(saved.references, ['<root@example.com>', '<plan@example.com>']);
      assert.equal(smtp.received.length, 1);
    });
  });

  it('reply_to_uid: null is not given, and a null to with it is an error, not an email to no one', async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const made = await call(mcp, 'create_draft', { to: 'a@example.com', subject: 's', body: 'b', reply_to_uid: null });
      assert.ok(made.uid, made.error);
      for (const to of [null, '', ' ']) {
        const { error } = await call(mcp, 'send_email', { to, subject: 's', body: 'b', reply_to_uid: null });
        assert.match(error ?? '', /^Error: to is required/);
      }
      assert.equal(smtp.received.length, 0);
      assert.equal((await inspect(port, drafts)).length, 1);
    });
  });
});

describe('one email at a time', () => {
  it('booleans given as text are refused in every tool that takes one, and nothing changes', async () => {
    await withServers({ settings: { ALLOW_PERMANENT_DELETE: 'true' } }, async ({ mcp, port }) => {
      const before = await inspect(port, 'INBOX');
      for (const [tool, args, name] of [
        ['list_emails', { unseen_only: 'false' }, 'unseen_only'],
        ['search_emails', { subject: 'x', unseen_only: 'false' }, 'unseen_only'],
        ['mark_email', { uid: 5, seen: 'false' }, 'seen'],
        ['mark_email', { uid: 5, flagged: 'no' }, 'flagged'],
        ['delete_email', { uid: 5, permanent: 'false' }, 'permanent'],
      ]) {
        const { error } = await call(mcp, tool, args);
        assert.match(error ?? '', new RegExp(`^Error: ${name} must be`), `${tool} ${JSON.stringify(args)}`);
      }
      const after = await inspect(port, 'INBOX');
      assert.deepEqual(after.map((m) => [m.uid, m.flags]), before.map((m) => [m.uid, m.flags]));
    });
  });

  it("mark_email says what the server refused, with its words, and the email's flags as they are", async () => {
    await withServers({ plugins: [refuse('UID STORE', (data) => /Flagged/i.test(data))] }, async ({ mcp }) => {
      const both = await call(mcp, 'mark_email', { uid: 5, seen: true, flagged: true });
      assert.deepEqual(both.not_updated, [5], both.error);
      assert.match(both.reason, /^the server refused \(the server said "/);
      const seen = await call(mcp, 'mark_email', { uid: 5, seen: true });
      assert.ok(seen.flags.includes('\\Seen'));
      assert.equal('not_updated' in seen, false);
    });
  });

  it('a folder that is Trash under another spelling is still Trash, and a move into the same folder is refused', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const before = (await inspect(port, 'INBOX')).length;
      const { error } = await call(mcp, 'move_email', { uid: 5, source_folder: 'INBOX', target_folder: 'inbox' });
      assert.match(error ?? '', /the same folder on this server/);
      assert.equal((await inspect(port, 'INBOX')).length, before);
    });
  });
});

describe('listing, reading and searching', () => {
  it('an email with only HTML and a file is read, and only its file is listed', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const body = mime('mixed', [
        'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Please pay by Friday</p>',
        'Content-Type: application/pdf; name="a.pdf"\r\nContent-Disposition: attachment; filename="a.pdf"\r\n\r\nPDF',
      ]);
      const uid = await put(port, archive, `From: ann@example.com\r\nTo: me@example.com\r\nSubject: bill\r\n${body}`);
      const res = await call(mcp, 'get_email', { uid, folder: archive });
      assert.equal(res.text.trim(), 'Please pay by Friday', res.error);
      assert.equal(res.has_html, true);
      assert.deepEqual(res.attachments.map((a) => a.filename), ['a.pdf']);
      assert.ok(!Object.keys(res).some((key) => key.startsWith('_')), 'nothing internal is shown');
    });
  });

  it('dates before 1900 are refused, not read as 1950 or 2050', async () => {
    await withServers({}, async ({ mcp }) => {
      for (const tool of ['list_emails', 'search_emails']) {
        for (const name of ['since_date', 'before_date']) {
          for (const date of ['0050-01-01', '1899-12-31'])
            assert.match((await call(mcp, tool, { [name]: date })).error ?? '', new RegExp(name), `${tool} ${name} ${date}`);
          assert.equal((await call(mcp, tool, { [name]: '1900-01-01' })).error, undefined, `${tool} ${name}`);
        }
      }
    });
  });

  it('a search criterion is one line of at most 1,000 characters', async () => {
    const commands = [];
    await withServers({ plugins: [recordCommands(commands, ['UID SEARCH'])] }, async ({ mcp }) => {
      for (const field of ['subject', 'from', 'to', 'body']) {
        assert.match((await call(mcp, 'search_emails', { [field]: 'a\r\nb' })).error ?? '', /must be one line of text/, field);
        assert.match((await call(mcp, 'search_emails', { [field]: 'x'.repeat(1001) })).error ?? '', /at most 1000 characters/, field);
      }
      assert.equal(commands.length, 0, 'nothing reached the server');
      assert.equal((await call(mcp, 'search_emails', { subject: 'Message 9' })).total_matches, 1);
    });
  });
});

describe('send_email once the server has accepted the message', () => {
  /** `fn()` with ImapFlow's `method` rejecting with `value`; restored whatever happens. */
  async function rejecting(method, value, fn) {
    const patch = mock.method(ImapFlow.prototype, method, () => Promise.reject(value));
    try {
      return await fn();
    } finally {
      patch.mock.restore();
    }
  }
  const message = { to: 'a@example.com', subject: 'accepted', body: 'x' };

  it('never fails: a Sent copy that fails in any way is reported beside sent: true', async () => {
    for (const method of ['append', 'connect']) {
      for (const value of [null, undefined, new Error('no luck')]) {
        await withServers({}, async ({ mcp, smtp }) => {
          const res = await rejecting(method, value, () => call(mcp, 'send_email', message));
          assert.equal(res.sent, true, `${method}: ${res.error}`);
          assert.match(res.sent_copy, /^failed: /);
          assert.equal(smtp.received.length, 1);
        });
      }
    }
  });

  it("nor does an SMTP transport that throws while closing make it fail", async () => {
    const { createTransport } = nodemailer;
    const patch = mock.method(nodemailer, 'createTransport', (...args) =>
      Object.assign(createTransport(...args), {
        close: () => {
          throw new Error('no close');
        },
      })
    );
    try {
      await withServers({}, async ({ mcp, smtp }) => {
        const res = await call(mcp, 'send_email', message);
        assert.equal(res.sent, true, res.error);
        assert.ok(patch.mock.callCount() > 0);
        assert.equal(smtp.received.length, 1);
      });
    } finally {
      patch.mock.restore();
    }
  });

  it('EMAIL_FROM without an address is refused before anything is sent', async () => {
    await withServers({ settings: { EMAIL_FROM: 'Just A Name' } }, async ({ mcp, smtp }) => {
      assert.equal((await call(mcp, 'send_email', message)).error, 'Error: EMAIL_FROM has no address to send from');
      assert.equal(smtp.received.length, 0);
      const draft = await call(mcp, 'create_draft', message);
      assert.match(draft.no_from ?? '', /^the draft has no sender/, draft.error);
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
