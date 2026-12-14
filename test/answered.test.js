// B25: unanswered mail and reply safety. unanswered: true on list_emails and search_emails (no \Answered, not a draft,
// not from the account's own addresses, in the server's search); \Answered set on the original once a reply is sent
// (send_email's reply_to_uid, send_draft's In-Reply-To); and a reply to a message that isn't the newest in its
// conversation (from someone else) refused unless reply_to_latest: false. End-to-end against hoodiecrow-imap and a
// capturing smtp-server; the reply tests run on both mock layouts.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, validateConfig } from '../src/lib/config.js';
import { call, connectConfig, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { accountImap, appendRaw, hoodiecrow, inspect, LAYOUTS, recordCommands, refuse, startImap, startSmtp } from './support/mocks.js';

const close = (server) => new Promise((resolve) => server.close(resolve));
const uids = (res) => res.messages.map((m) => m.uid);

/** Message i's arrival: 2026-11-01 08:00 plus i minutes, so the order is the UID order. */
const at = (i) => new Date(Date.UTC(2026, 10, 1, 8, i));

function message(i, from, { headers = '', flags = [] } = {}) {
  return {
    raw:
      `From: ${from}\r\nTo: me@example.com\r\nSubject: message ${i}\r\nMessage-ID: <u${i}@example.com>\r\n` +
      `Date: ${at(i).toUTCString()}\r\n${headers}\r\nBody of ${i}`,
    flags,
    internaldate: at(i),
  };
}

/**
 * INBOX by UID: 1 shown; 2 answered; 3 and 4 the owner's (EMAIL_FROM, in another case); 5 a draft; 6 from an address
 * that holds the IMAP login "testuser" (not an address, so never searched as FROM); 7 ignored by IGNORE_SENDERS; 8
 * read; 9 automated; 10 from SMTP_USER. Archive: 101 shown, 102 answered, 103 the owner's.
 */
function unansweredStorage() {
  return {
    INBOX: {
      messages: [
        message(1, 'Alice <alice@example.com>'),
        message(2, 'Bob <bob@example.com>', { flags: ['\\Answered'] }),
        message(3, 'Me <me@example.com>'),
        message(4, 'Me Too <ME@Example.COM>'),
        message(5, 'Carol <carol@example.com>', { flags: ['\\Draft'] }),
        message(6, 'testuser-friend@example.com'),
        message(7, 'noreply@shop.example'),
        message(8, 'Dave <dave@example.com>', { flags: ['\\Seen'] }),
        message(9, 'Erin <erin@list.example>', { headers: 'List-Unsubscribe: <mailto:u@list.example>\r\n' }),
        message(10, 'alias@example.com'),
      ],
    },
    '': {
      separator: '/',
      folders: {
        Archive: { messages: [message(101, 'Fred <fred@example.com>'), message(102, 'Gina <gina@example.com>', { flags: ['\\Answered'] }), message(103, 'me@example.com')] },
        Trash: { 'special-use': '\\Trash' },
      },
    },
  };
}

describe('unanswered: true (B25)', () => {
  let imap;
  let mcp;
  let ignoring;
  const searches = [];
  before(async () => {
    imap = hoodiecrow({ storage: unansweredStorage(), plugins: ['SPECIAL-USE', 'UIDPLUS', 'MOVE', recordCommands(['UID SEARCH', 'SEARCH'], searches)] });
    await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
    const port = imap.address().port;
    mcp = await connectMcp(envFor(port, { SMTP_USER: 'alias@example.com' }));
    ignoring = await connectMcp(envFor(port, { SMTP_USER: 'alias@example.com', IGNORE_SENDERS: 'noreply@' }));
  });
  after(async () => {
    for (const c of [mcp, ignoring]) await c?.close();
    if (imap) await close(imap);
  });

  it('hides answered mail, drafts and the account\'s own mail, in the server\'s search', async () => {
    assert.equal((await call(mcp, 'list_emails', { limit: 50 })).total_matches, 10);
    searches.length = 0;
    const res = await call(mcp, 'list_emails', { unanswered: true, limit: 50, previews: false });
    assert.deepEqual(uids(res), [9, 8, 7, 6, 1]);
    assert.equal(res.total_matches, 5, 'total_matches counts only the unanswered mail');
    const sent = searches.join('\n');
    assert.match(sent, /UNANSWERED/);
    assert.match(sent, /UNDRAFT/);
    assert.match(sent, /NOT/);
    assert.match(sent, /FROM "?me@example\.com"?/);
    assert.match(sent, /FROM "?alias@example\.com"?/);
    assert.doesNotMatch(sent, /FROM "?testuser"?(\s|\))/, 'a login that is not an address is never a FROM substring');
  });

  it('applies before limit, and search_emails takes it too', async () => {
    assert.deepEqual(uids(await call(mcp, 'list_emails', { unanswered: true, limit: 2 })), [9, 8]);
    const res = await call(mcp, 'search_emails', { unanswered: true, subject: 'message', limit: 50 });
    assert.deepEqual(uids(res), [9, 8, 7, 6, 1]);
    assert.equal(res.total_matches, 5);
    assert.deepEqual(uids(await call(mcp, 'search_emails', { unanswered: true, from: 'example.com', limit: 50 })), [8, 6, 1]);
  });

  it('combines with unseen_only, the ignore list and hide_automated', async () => {
    assert.deepEqual(uids(await call(mcp, 'list_emails', { unanswered: true, unseen_only: true })), [9, 7, 6, 1]);
    const ignored = await call(ignoring, 'list_emails', { unanswered: true });
    assert.deepEqual(uids(ignored), [9, 8, 6, 1]);
    assert.equal(ignored.ignored_hidden, 1, 'only the unanswered mail the list hid');
    const both = await call(ignoring, 'search_emails', { unanswered: true, hide_automated: true });
    assert.deepEqual(uids(both), [8, 6, 1]);
    assert.deepEqual([both.ignored_hidden, both.automated_hidden, both.total_matches], [1, 1, 3]);
    const compact = await call(ignoring, 'list_emails', { unanswered: true, include_ignored: true, format: 'compact' });
    assert.deepEqual(compact.lines.map((l) => Number(l.split('\t')[0])), [9, 8, 7, 6, 1]);
  });

  it('works with all_folders', async () => {
    const res = await call(mcp, 'search_emails', { unanswered: true, all_folders: true, limit: 50, previews: false });
    assert.deepEqual(res.messages.map((m) => [m.folder, m.subject]), [
      ['Archive', 'message 101'],
      ['INBOX', 'message 9'],
      ['INBOX', 'message 8'],
      ['INBOX', 'message 7'],
      ['INBOX', 'message 6'],
      ['INBOX', 'message 1'],
    ]);
    assert.equal(res.total_matches, 6);
  });

  it('is a boolean', async () => {
    assert.match((await call(mcp, 'list_emails', { unanswered: 'yes' })).error, /unanswered must be true or false/);
    const tools = (await mcp.listTools()).tools;
    for (const name of ['list_emails', 'search_emails']) {
      const tool = tools.find((t) => t.name === name);
      assert.equal(tool.inputSchema.properties.unanswered.type, 'boolean');
      assert.match(tool.description, /unanswered: true .*doesn't set \\Answered/);
    }
  });
});

describe('unanswered across accounts and with new_only (B25)', () => {
  it('"all" leaves out each account\'s own addresses', async () => {
    const work = await accountImap('gmail', 'alice', `pw-${randomUUID()}`);
    const home = await accountImap('plain', 'bob', `pw-${randomUUID()}`);
    const env = {};
    [[work, 'sender30@example.com'], [home, 'Home <sender29@example.com>']].forEach(([imap, from], i) => {
      const settings = { NAME: ['work', 'home'][i], HOST: '127.0.0.1', PORT: imap.port, TLS: 'false', REQUIRE_TLS: 'false', USER: 'testuser', PASSWORD: 'testpass', EMAIL_FROM: from };
      for (const [k, v] of Object.entries(settings)) env[`IMAP_${i + 1}_${k}`] = String(v);
    });
    const config = loadConfig(env);
    assert.deepEqual(validateConfig(config), []);
    const mcp = await connectConfig(config);
    try {
      const res = await call(mcp, 'list_emails', { account: 'all', unanswered: true, limit: 3, previews: false });
      const [w, h] = res.accounts;
      assert.deepEqual(w.messages.map((m) => m.subject), ['pending purge', 'Message 29', 'Message 28']);
      assert.deepEqual(h.messages.map((m) => m.subject), ['pending purge', 'Message 30', 'Message 28']);
      const searched = await call(mcp, 'search_emails', { account: 'all', all_folders: true, unanswered: true, limit: 50, previews: false });
      const subjects = searched.accounts.map((a) => a.messages.map((m) => m.subject));
      assert.ok(!subjects[0].includes('Message 30') && subjects[0].includes('Message 29'), JSON.stringify(subjects[0]));
      assert.ok(subjects[1].includes('Message 30') && !subjects[1].includes('Message 29'), JSON.stringify(subjects[1]));
    } finally {
      await mcp.close();
      for (const s of [work, home]) await close(s.server);
    }
  });

  it('new_only lists only the new mail that is unanswered', async () => {
    const base = mkdtempSync(join(tmpdir(), 'imap-mcp-b25-'));
    const imap = await startImap('gmail');
    const port = imap.address().port;
    const mcp = await connectMcp(envFor(port, { IMAP_STATE_DIR: join(base, 'state') }));
    const append = (from, flags = []) => appendRaw(port, 'INBOX', `From: ${from}\r\nSubject: new\r\nMessage-ID: <${randomUUID()}@example.com>\r\n\r\nnew`, flags);
    try {
      assert.equal((await call(mcp, 'list_emails', { new_only: true, mark_checked: true, limit: 5 })).marked_checked_uid, 31);
      await append('friend@example.com'); // 32
      await append('Me <me@example.com>'); // 33
      await append('other@example.com', ['\\Answered']); // 34
      const next = await call(mcp, 'list_emails', { new_only: true, unanswered: true });
      assert.deepEqual(uids(next), [32]);
      assert.equal(next.total_matches, 1);
    } finally {
      await mcp.close();
      await close(imap);
      rmSync(base, { recursive: true, force: true });
    }
  });
});

/** Every message's flags in `folder`, by UID, without the session's \Recent. */
async function flagsOf(port, folder) {
  return Object.fromEntries((await inspect(port, folder)).map((m) => [m.uid, [...m.flags].filter((f) => f !== '\\Recent').sort()]));
}

for (const layout of Object.keys(LAYOUTS)) {
  const L = LAYOUTS[layout];

  describe(`${layout} layout: \\Answered after send_email sends a reply (B25)`, () => {
    const run = async (test, { plugins = [], mutate } = {}) => {
      const imap = await startImap(layout, plugins);
      const port = imap.address().port;
      const smtp = await startSmtp({ onMessage: () => mutate?.(imap) });
      const mcp = await connectMcp(envFor(port, sendEnv(smtp)));
      try {
        await test({ mcp, port, smtp });
      } finally {
        await mcp.close();
        await close(smtp.server);
        await close(imap);
      }
    };

    it('sets it on the original only, its other flags kept and nothing marked read', async () => {
      await run(async ({ mcp, port, smtp }) => {
        const before = await flagsOf(port, 'INBOX');
        const res = await call(mcp, 'send_email', { reply_to_uid: 1, body: 'Thanks' });
        assert.ok(!res.error, res.error);
        assert.equal(res.sent, true);
        assert.equal(res.answered, 'set');
        assert.equal(res.reply_to_latest, 'checked');
        assert.equal(smtp.received.length, 1);
        const now = await flagsOf(port, 'INBOX');
        assert.deepEqual(now[1], ['\\Answered'], 'only \\Answered added: not \\Seen');
        assert.deepEqual({ ...now, 1: before[1] }, before, 'no other message changed');
        // One already read keeps \Seen; one in another folder is flagged there.
        assert.equal((await call(mcp, 'send_email', { reply_to_uid: 2, body: 'x' })).answered, 'set');
        assert.deepEqual((await flagsOf(port, 'INBOX'))[2], ['\\Answered', '\\Seen']);
        assert.equal((await call(mcp, 'send_email', { reply_to_uid: 4, reply_to_folder: L.odd, body: 'x' })).answered, 'set');
        assert.deepEqual((await flagsOf(port, L.odd))[4], ['\\Answered']);
      });
    });

    it('reports a refused STORE as answered: "failed: ..." with sent: true', async () => {
      await run(
        async ({ mcp, port, smtp }) => {
          const res = await call(mcp, 'send_email', { reply_to_uid: 1, body: 'Thanks' });
          assert.ok(!res.error, res.error);
          assert.equal(res.sent, true);
          assert.match(res.answered, /^failed: /);
          assert.equal(smtp.received.length, 1);
          assert.deepEqual((await flagsOf(port, 'INBOX'))[1], []);
        },
        { plugins: [refuse('UID STORE', (data) => /Answered/i.test(data))] }
      );
    });

    it('flags nothing when the folder\'s UIDVALIDITY changed during the send', async () => {
      await run(
        async ({ mcp }) => {
          const res = await call(mcp, 'send_email', { reply_to_uid: 1, body: 'Thanks' });
          assert.equal(res.sent, true);
          assert.match(res.answered, /^failed: the UIDVALIDITY of "INBOX" changed/);
        },
        { mutate: (imap) => (imap.getMailbox('INBOX').uidvalidity += 1000) }
      );
    });

    it('gives no answered or reply_to_latest for a message that is not a reply', async () => {
      await run(async ({ mcp, port }) => {
        const before = await flagsOf(port, 'INBOX');
        const res = await call(mcp, 'send_email', { to: 'a@example.com', subject: 'new', body: 'x' });
        assert.equal(res.sent, true);
        assert.equal(res.answered, undefined);
        assert.equal(res.reply_to_latest, undefined);
        assert.deepEqual(await flagsOf(port, 'INBOX'), before);
      });
    });
  });

  describe(`${layout} layout: \\Answered after send_draft sends a reply (B25)`, () => {
    let imap;
    let port;
    let smtp;
    let mcp;
    const searches = [];
    before(async () => {
      imap = hoodiecrow({ storage: L.storage(), plugins: [...L.plugins, recordCommands(['UID SEARCH', 'SEARCH'], searches)] });
      await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
      port = imap.address().port;
      smtp = await startSmtp();
      mcp = await connectMcp(envFor(port, sendEnv(smtp)));
      for (const n of [1, 2]) await appendRaw(port, 'INBOX', `From: twin@example.com\r\nSubject: twin ${n}\r\nMessage-ID: <twice@example.com>\r\n\r\nx`, []);
    });
    after(async () => {
      await mcp?.close();
      if (smtp) await close(smtp.server);
      if (imap) await close(imap);
    });

    /** Save a draft with these extra headers, as a mail client would, and send it. */
    const sendDraft = async (subject, headers) => {
      await appendRaw(port, L.drafts, `From: me@example.com\r\nTo: sender5@example.com\r\nSubject: ${subject}\r\n${headers}\r\nreply text`);
      const uid = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === subject).uid;
      const res = await call(mcp, 'send_draft', { uid });
      assert.ok(!res.error, res.error);
      assert.equal(res.sent, true);
      return res;
    };

    it('sets it on the one INBOX message with the In-Reply-To\'s Message-ID', async () => {
      const before = await flagsOf(port, 'INBOX');
      const res = await sendDraft('re five', 'In-Reply-To: <msg5@example.com>\r\nReferences: <msg5@example.com>\r\n');
      assert.equal(res.answered, 'set');
      assert.equal(res.partial, undefined);
      const now = await flagsOf(port, 'INBOX');
      assert.deepEqual(now[5], ['\\Answered']);
      assert.deepEqual({ ...now, 5: before[5] }, before, 'no other message changed');
    });

    it('reports an In-Reply-To not found in INBOX', async () => {
      const before = await flagsOf(port, 'INBOX');
      assert.equal((await sendDraft('re gone', 'In-Reply-To: <gone@example.com>\r\n')).answered, 'not found in INBOX');
      assert.deepEqual(await flagsOf(port, 'INBOX'), before);
    });

    it('flags nothing when two INBOX messages have that Message-ID', async () => {
      const before = await flagsOf(port, 'INBOX');
      const res = await sendDraft('re twin', 'In-Reply-To: <twice@example.com>\r\n');
      assert.equal(res.answered, 'more than one message in INBOX has that Message-ID');
      assert.deepEqual(await flagsOf(port, 'INBOX'), before);
    });

    it('does nothing for a draft without In-Reply-To', async () => {
      const before = await flagsOf(port, 'INBOX');
      assert.equal((await sendDraft('not a reply', '')).answered, undefined);
      assert.deepEqual(await flagsOf(port, 'INBOX'), before);
    });

    it('sends no SEARCH for an In-Reply-To that fails get_thread\'s ID check', async () => {
      searches.length = 0;
      const res = await sendDraft('re odd id', 'In-Reply-To: <q"uote@example.com>\r\n');
      assert.match(res.answered, /^not set: /);
      assert.ok(!searches.some((s) => /MESSAGE-ID/i.test(s)), searches.join('\n'));
    });
  });

  describe(`${layout} layout: a reply to a message that is not the newest in its conversation (B25)`, () => {
    let imap;
    let port;
    let smtp;
    let mcp;
    const day = (d) => new Date(Date.UTC(2026, 8, d, 12));
    const msg = (id, from, subject, d, extra = '') => ({
      raw: `From: ${from}\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${id}@example.com>\r\nDate: ${day(d).toUTCString()}\r\n${extra}\r\ntext of ${id}\r\n`,
      internaldate: day(d),
    });
    const wide = Array.from({ length: 60 }, (_, i) => `<w-${i}@example.com>`).join('\r\n ');
    before(async () => {
      const storage = L.storage();
      // INBOX: 1 r-a; 2 r-c, after the owner's r-b; 3 f-a, answered by the owner's f-b; 4 w-a and 5 w-b, whose References
      // pass get_thread's bound; 6 no Message-ID.
      storage.INBOX = {
        messages: [
          msg('r-a', 'Alice <alice@example.com>', 'plan', 1),
          msg('r-c', 'Bob <bob@example.com>', 'Re: plan', 3, 'In-Reply-To: <r-b@example.com>\r\nReferences: <r-a@example.com> <r-b@example.com>\r\n'),
          msg('f-a', 'Alice <alice@example.com>', 'follow', 4),
          msg('w-a', 'Alice <alice@example.com>', 'wide', 6),
          msg('w-b', 'Bob <bob@example.com>', 'Re: wide', 7, `In-Reply-To: <w-a@example.com>\r\nReferences: <w-a@example.com>\r\n ${wide}\r\n`),
          { raw: `From: Alice <alice@example.com>\r\nTo: me@example.com\r\nSubject: no id\r\n\r\nno ids\r\n`, internaldate: day(8) },
        ],
      };
      const sent = [
        { ...msg('r-b', 'Me <me@example.com>', 'Re: plan', 2, 'In-Reply-To: <r-a@example.com>\r\nReferences: <r-a@example.com>\r\n'), flags: ['\\Seen'] },
        { ...msg('f-b', 'Me <me@example.com>', 'Re: follow', 5, 'In-Reply-To: <f-a@example.com>\r\nReferences: <f-a@example.com>\r\n'), flags: ['\\Seen'] },
      ];
      if (layout === 'gmail') storage[''].folders['[Gmail]'].folders['Sent Mail'].messages = sent;
      else storage['INBOX.'].folders.Sent.messages = sent;
      imap = hoodiecrow({ storage, plugins: L.plugins });
      await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
      port = imap.address().port;
      smtp = await startSmtp();
      mcp = await connectMcp(envFor(port, sendEnv(smtp)));
    });
    after(async () => {
      await mcp?.close();
      if (smtp) await close(smtp.server);
      if (imap) await close(imap);
    });

    const drafts = async () => (await inspect(port, L.drafts)).length;

    for (const tool of ['send_email', 'create_draft']) {
      it(`${tool}: refuses it, naming the newer message, and nothing is saved or sent`, async () => {
        const saved = await drafts();
        const mailed = smtp.received.length;
        const res = await call(mcp, tool, { reply_to_uid: 1, body: 'late' });
        assert.match(res.error, /^Error: UID 1 in "INBOX" is not the latest message in its conversation: a newer one from someone else is UID 2 in "INBOX"/);
        assert.match(res.error, /date "2026-09-03T12:00:00\.000Z", from "Bob <bob@example\.com>", subject "Re: plan"/);
        assert.match(res.error, /reply_to_uid: 2, reply_to_folder: "INBOX"\), or give reply_to_latest: false/);
        assert.equal(await drafts(), saved);
        assert.equal(smtp.received.length, mailed);
      });

      it(`${tool}: reply_to_latest: false replies to it anyway`, async () => {
        const res = await call(mcp, tool, { reply_to_uid: 1, body: 'late', reply_to_latest: false });
        assert.ok(!res.error, res.error);
        assert.equal(res.reply_to_latest, 'skipped');
      });

      it(`${tool}: the newest message is checked, and the owner's own later reply doesn't count`, async () => {
        assert.equal((await call(mcp, tool, { reply_to_uid: 2, body: 'ok' })).reply_to_latest, 'checked');
        const res = await call(mcp, tool, { reply_to_uid: 3, body: 'one more thing' });
        assert.ok(!res.error, res.error);
        assert.equal(res.reply_to_latest, 'checked');
      });

      it(`${tool}: a conversation past a bound, or with no Message-ID, goes ahead "not checked"`, async () => {
        const capped = await call(mcp, tool, { reply_to_uid: 4, body: 'x' });
        assert.ok(!capped.error, capped.error);
        assert.match(capped.reply_to_latest, /^not checked: the conversation reached a bound get_thread follows/);
        const bare = await call(mcp, tool, { reply_to_uid: 6, body: 'x' });
        assert.ok(!bare.error, bare.error);
        assert.match(bare.reply_to_latest, /^not checked: the message has no Message-ID/);
      });
    }

    it('reply_to_latest is a boolean, only with reply_to_uid', async () => {
      assert.match((await call(mcp, 'create_draft', { reply_to_uid: 2, reply_to_latest: 'no' })).error, /reply_to_latest must be true or false/);
      assert.match((await call(mcp, 'create_draft', { to: 'a@example.com', subject: 's', reply_to_latest: false })).error, /reply_to_latest is used only with reply_to_uid/);
    });
  });
}
