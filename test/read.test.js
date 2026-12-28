
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { call, connectMcp, envFor } from './support/mcp.js';
import { hoodiecrow, inspect, LAYOUTS, mime, startImap, appendRaw } from './support/mocks.js';
import { resolveSpecialFolder, searchUids } from '../server.js';

// B20 (the 2.2 audit's SE1): all_folders lists each Message-ID from the copy that arrived first among those read, as
// get_thread does. Sent holds the owner's "b20 plans"; INBOX a later copy with its Message-ID, From the owner and
// another subject (a stranger's). "b20 label" is in Archive and, arriving later, in INBOX (first in folder order);
// "b20 two labels" in Archive and, later, Sent; "b20 no id" (no Message-ID) in INBOX and Archive. "c20 forged" is the
// owner's in Sent; a stranger's copy of it ("c20 forged, changed") arrived in Archive and, later, INBOX, and a third
// shape ("c20 forged, again") later still in INBOX.
const b20Message = (subject, id, date, arrived = date) => ({
  raw:
    `From: Me <me@example.com>\r\nTo: friend@example.com\r\nSubject: ${subject}\r\n` +
    (id ? `Message-ID: <${id}@example.com>\r\n` : '') +
    `Date: ${new Date(date).toUTCString()}\r\n\r\n${subject}\r\n`,
  internaldate: new Date(arrived),
});

for (const layout of Object.keys(LAYOUTS)) {
  describe(`${layout} layout: all_folders lists the first-arriving copy of a Message-ID (B20)`, () => {
    const L = LAYOUTS[layout];
    let server;
    let mcp;
    before(async () => {
      const storage = L.storage();
      const folders = (storage[''] || storage['INBOX.']).folders;
      const sent = layout === 'gmail' ? folders['[Gmail]'].folders['Sent Mail'] : folders.Sent;
      delete folders.Odd; // its "plans" would match too
      storage.INBOX = {
        messages: [
          b20Message('b20 no id', '', '2026-02-01T12:00:00Z'),
          b20Message('b20 label', 'b20-label', '2026-04-02T12:00:00Z', '2026-04-03T12:00:00Z'),
          b20Message('b20 changed plans', 'b20-plans', '2026-04-05T12:00:00Z'),
          b20Message('c20 forged, changed', 'c20-forged', '2026-04-09T12:00:00Z', '2026-04-11T12:00:00Z'),
          b20Message('c20 forged, again', 'c20-forged', '2026-04-12T12:00:00Z'),
        ],
      };
      sent.messages = [
        b20Message('b20 plans', 'b20-plans', '2026-04-01T12:00:00Z'),
        b20Message('b20 two labels', 'b20-two', '2026-03-02T12:00:00Z', '2026-03-03T12:00:00Z'),
        b20Message('c20 forged', 'c20-forged', '2026-04-06T12:00:00Z'),
      ];
      folders.Archive = {
        messages: [
          b20Message('b20 two labels', 'b20-two', '2026-03-02T12:00:00Z'),
          b20Message('b20 label', 'b20-label', '2026-04-02T12:00:00Z'),
          b20Message('b20 no id', '', '2026-02-01T12:00:00Z', '2026-02-02T12:00:00Z'),
          b20Message('c20 forged, changed', 'c20-forged', '2026-04-09T12:00:00Z', '2026-04-10T12:00:00Z'),
        ],
      };
      server = hoodiecrow({ storage, plugins: L.plugins });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      mcp = await connectMcp(envFor(server.address().port));
    });
    after(async () => {
      await mcp.close();
      await new Promise((resolve) => server.close(resolve));
    });
    const search = async (args) => {
      const res = await call(mcp, 'search_emails', { all_folders: true, previews: false, ...args });
      assert.ok(!res.error, res.error);
      return res;
    };
    const listed = (res) => res.messages.map((m) => [m.folder, m.subject, ...(m.duplicate_message_id ? ['duplicate'] : [])]);

    it('a later copy that differs (a stranger reusing the ID of your sent message) is listed beside yours, both flagged', async () => {
      const res = await search({ subject: 'plans' });
      assert.deepEqual(listed(res), [['INBOX', 'b20 changed plans', 'duplicate'], [L.sent, 'b20 plans', 'duplicate']]);
      assert.equal(res.duplicates_skipped, undefined, 'nothing is left out');
      assert.ok(res.messages.every((m) => m.duplicate_message_id === true), JSON.stringify(res.messages));
    });

    it('identical copies in two folders: one entry, from the folder of the copy that arrived first', async () => {
      const res = await search({ subject: 'two labels' });
      assert.deepEqual(listed(res), [[L.archive, 'b20 two labels']], 'Archive\'s copy (3 March), not Sent\'s (4 March)');
      assert.equal(res.duplicates_skipped, 1);
      assert.equal(res.total_matches, 2);
    });

    it('an identical copy that arrived later in a folder earlier in folder order (INBOX) does not stand in for the first', async () => {
      const res = await search({ subject: 'b20 label' });
      assert.deepEqual(res.folders_searched[0], 'INBOX');
      assert.deepEqual(listed(res), [[L.archive, 'b20 label']]);
      assert.equal(res.duplicates_skipped, 1);
    });

    it('limit applies after the copies are merged; messages without a Message-ID are never merged', async () => {
      const all = await search({ subject: 'b20', limit: 10 });
      assert.deepEqual(listed(all), [
        ['INBOX', 'b20 changed plans', 'duplicate'],
        [L.archive, 'b20 label'],
        [L.sent, 'b20 plans', 'duplicate'],
        [L.archive, 'b20 two labels'],
        [L.archive, 'b20 no id'],
        ['INBOX', 'b20 no id'],
      ]);
      assert.equal(all.duplicates_skipped, 2);
      for (const limit of [1, 2, 3]) {
        const res = await search({ subject: 'b20', limit });
        assert.ok(res.messages.length <= limit, `limit ${limit}: ${JSON.stringify(listed(res))}`);
        assert.deepEqual(listed(res), listed(all).slice(0, limit), `limit ${limit}`);
        // Only the copies of a listed message count: with limit 1, b20 label's INBOX copy is not counted
        assert.equal(res.duplicates_skipped, limit === 1 ? undefined : 1, `limit ${limit}`);
      }
    });

    it('a differing copy in two folders is listed once, from its first copy; a third shape is listed and flagged too', async () => {
      const res = await search({ subject: 'forged', limit: 10 });
      assert.deepEqual(listed(res), [
        ['INBOX', 'c20 forged, again', 'duplicate'],
        [L.archive, 'c20 forged, changed', 'duplicate'],
        [L.sent, 'c20 forged', 'duplicate'],
      ], 'the stranger\'s INBOX copy (11 April) collapses into its Archive copy (10 April)');
      assert.equal(res.duplicates_skipped, 1);
      assert.equal(res.total_matches, 4);
    });

    it('a listed copy keeps its flag when the copies that differ from it are past limit', async () => {
      const one = await search({ subject: 'forged', limit: 1 });
      assert.deepEqual(listed(one), [['INBOX', 'c20 forged, again', 'duplicate']]);
      assert.equal(one.duplicates_skipped, undefined, 'the left-out copy is of a message past limit');
      const two = await search({ subject: 'forged', limit: 2 });
      assert.deepEqual(listed(two), [['INBOX', 'c20 forged, again', 'duplicate'], [L.archive, 'c20 forged, changed', 'duplicate']]);
      assert.equal(two.duplicates_skipped, 1);
    });
  });
}

describe('the attachment rule and previews, directly', () => {

  it('previewText: a reference named like an Object.prototype property is left as written', async () => {
    const { previewText } = await import('../server.js');
    const html = (s) => previewText(Buffer.from(s), { type: 'text/html', charset: 'utf-8' });
    for (const name of ['constructor', 'Constructor', 'toString', 'valueOf', 'hasOwnProperty'])
      assert.equal(html(`<p>a &${name}; b</p>`), `a &${name}; b`);
    assert.equal(html('&amp;&LT;&gt;&quot;&apos;&nbsp;&#65;&#x42;&bogus;'), '&<>"\' AB&bogus;');
  });
});

// A newsletter's HTML often starts with more than 4 KB of styles: its first 4 KB hold no text (B99).
describe('previews of HTML whose text starts after 4 KB (B99)', () => {
  const STYLES = `<html><head><style>${'p { color: red } '.repeat(400)}</style></head><body>`;
  /** The previews of messages with these bodies (HTML, unless a type is given), and each FETCH's UIDs and length. */
  const previewsOf = async (bodies) => {
    const { fetchPreviews } = await import('../server.js');
    const parts = bodies.map((body) => (typeof body === 'string' ? ['text/html', body] : body));
    const fetches = [];
    const fetchAll = (uids, query) => {
      const { maxLength } = query.bodyParts[0];
      fetches.push([uids, maxLength]);
      const rows = parts.map(([, text], i) => ({
        seq: i + 1,
        uid: i + 1,
        bodyParts: new Map([['1', Buffer.from(text).subarray(0, maxLength)]]),
      }));
      // Rows that weren't asked for are dropped by fetchByUid.
      return Promise.resolve(rows);
    };
    const msgs = parts.map(([type, text], i) => ({
      uid: i + 1,
      bodyStructure: { part: '1', type, encoding: '7bit', size: text.length },
    }));
    const client = { fetchAll };
    const previews = await fetchPreviews(client, msgs);
    return { previews: msgs.map((m) => previews.get(m.uid)), fetches };
  };

  it('only those are read once more, up to 32 KB', async () => {
    const { previews, fetches } = await previewsOf([
      `${STYLES}<p>Hello there</p>`,
      '<p>Short</p>',
      `<p>Early</p>${STYLES}`,
      '<p> </p>',
      ['text/plain', ' '.repeat(5000) + 'late'],
      `${STYLES}<p>Second</p>`,
    ]);
    assert.deepEqual(previews, ['Hello there', 'Short', 'Early', '', '', 'Second']);
    assert.deepEqual(fetches, [
      ['1:6', 4096],
      ['1,6', 32768],
    ]);
  });

  it("the invisible characters that pad a newsletter's first line aren't shown, and aren't text", async () => {
    const filler = '&#847;&zwnj;&nbsp;&#8199;&shy;&zwj;&#8203;&#xFEFF;'.repeat(20);
    const { previews, fetches } = await previewsOf([
      `<div>Sale ends</div><div>${filler}</div><p>Hello</p>`,
      `<div>${filler}</div>${STYLES}<p>After the styles</p>`,
    ]);
    assert.deepEqual(previews, ['Sale ends Hello', 'After the styles']);
    assert.equal(fetches[1]?.[0], '2');
  });

  it('no text in 32 KB either: no preview, and no third read', async () => {
    const { previews, fetches } = await previewsOf([STYLES.repeat(8) + '<p>Far</p>']);
    assert.deepEqual([previews, fetches.length], [[''], 2]);
  });

  it('each part number is read again on its own, encoded HTML too, and a server may send the whole part', async () => {
    const { fetchPreviews } = await import('../server.js');
    const html = (text) => Buffer.from(`${STYLES}<p>${text}</p>`);
    const base64 = Buffer.from(html('Encoded').toString('base64').replace(/.{76}/g, '$&\r\n'));
    const mails = [
      { uid: 1, part: '1', encoding: '7bit', content: html('Whole') },
      { uid: 2, part: '2', encoding: 'base64', content: base64 },
      { uid: 3, part: '2', encoding: '7bit', content: html('Gone') },
    ];
    const fetches = [];
    const fetchAll = (uids, query) => {
      const { key, maxLength } = query.bodyParts[0];
      fetches.push([key, uids, maxLength]);
      // Part 1 is sent whole, whatever was asked for. Email 3 is gone by the second read.
      const there = mails.filter((m) => m.part === key && !(m.uid === 3 && maxLength > 4096));
      return Promise.resolve(
        there.map(({ uid, part, content }) => ({
          seq: uid,
          uid,
          bodyParts: new Map([[part, part === '1' ? content : content.subarray(0, maxLength)]]),
        }))
      );
    };
    const msgs = mails.map(({ uid, part, encoding, content }) => ({
      uid,
      bodyStructure: { part, type: 'text/html', encoding, size: content.length },
    }));
    const client = { fetchAll };
    const previews = await fetchPreviews(client, msgs);
    assert.deepEqual(
      msgs.map((m) => previews.get(m.uid)),
      ['Whole', 'Encoded', '']
    );
    assert.deepEqual(fetches, [
      ['1', '1', 4096],
      ['1', '1', 32768],
      ['2', '2:3', 4096],
      ['2', '2:3', 32768],
    ]);
  });

  it('a server that sends less than it was asked for: the rest is read too', async () => {
    const { fetchPreviews } = await import('../server.js');
    const content = Buffer.from(`<style>${'a{b:c}'.repeat(400)}</style><p>Late text</p>`);
    const fetches = [];
    const fetchAll = (uids, query) => {
      const { maxLength } = query.bodyParts[0];
      fetches.push(maxLength);
      const sent = content.subarray(0, maxLength > 4096 ? maxLength : 1000);
      return Promise.resolve([{ seq: 1, uid: 1, bodyParts: new Map([['1', sent]]) }]);
    };
    const previewWith = (size) => fetchPreviews({ fetchAll }, [{ uid: 1, bodyStructure: { type: 'text/html', size } }]);
    assert.deepEqual([...(await previewWith(content.length))], [[1, 'Late text']]);
    assert.deepEqual(fetches.splice(0), [4096, 32768]);
    // Without a size there is no telling, so nothing more is asked for.
    assert.deepEqual([...(await previewWith(undefined))], [[1, '']]);
    assert.deepEqual(fetches, [4096]);
  });

  it('HTML without text that is 4 KB exactly came whole, so it is not read again', async () => {
    const page = (bytes) => `<style>${' '.repeat(bytes - 15)}</style>`;
    assert.equal(page(4096).length, 4096);
    assert.equal((await previewsOf([page(4096)])).fetches.length, 1);
    assert.equal((await previewsOf([page(4097)])).fetches.length, 2);
  });

  it('nothing is fetched twice when every first read has text', async () => {
    assert.equal((await previewsOf(['<p>One</p>', '<p>Two</p>'])).fetches.length, 1);
  });

  it('hostile HTML of 32 KB is still read in time', async () => {
    const { previewText } = await import('../server.js');
    const start = Date.now();
    for (let i = 0; i < 100; i++) previewText(Buffer.from('<head'.repeat(6_500)), { type: 'text/html' });
    const took = Date.now() - start;
    assert.ok(took < 1_000, `100 previews took ${took} ms`);
  });
});

describe('a repeated To, Cc or Bcc header hides no recipient (FIX-B37)', () => {
  const L = LAYOUTS.gmail;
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
  /** Store a message with these address headers in `folder`; its UID. */
  const store = async (folder, subject, headers) => {
    const flags = folder === L.drafts ? ['\\Draft', '\\Seen'] : ['\\Seen'];
    const raw = `From: Sam <sam@example.com>\r\n${headers.join('\r\n')}\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\n\r\nbody\r\n`;
    await appendRaw(port, folder, raw, flags);
    return (await inspect(port, folder)).find((m) => m.parsed.subject === subject).uid;
  };
  /** The message as get_email reads it from INBOX and as get_draft reads it from Drafts. */
  const readBoth = async (subject, headers) => [
    await call(mcp, 'get_email', { uid: await store('INBOX', subject, headers) }),
    await call(mcp, 'get_draft', { uid: await store(L.drafts, subject, headers) }),
  ];

  it("two of each: every address is shown, in the message's order, a duplicate kept", async () => {
    const both = await readBoth('two-of-each', [
      'To: one@example.com',
      'Cc: c1@example.com',
      'Bcc: b1@example.com',
      'To: "Two, T" <two@example.com>, one@example.com',
      'Cc: Cee <c2@example.com>',
      'Bcc: b2@example.com',
    ]);
    for (const m of both) {
      assert.equal(m.to, 'one@example.com, "Two, T" <two@example.com>, one@example.com', JSON.stringify(m));
      assert.equal(m.cc, 'c1@example.com, "Cee" <c2@example.com>');
      assert.equal(m.bcc, 'b1@example.com, b2@example.com');
    }
  });

  it('a repeated From or Reply-To is shown whole too, as a reply will use it (R3.0a)', async () => {
    const both = await readBoth('two-from', [
      'From: =?utf-8?Q?Caf=C3=A9?= <cafe@example.com>',
      'Reply-To: Sam <sam@example.com>',
      'Reply-To: other@example.com',
      'To: me@example.com',
    ]);
    for (const m of both) {
      assert.equal(m.from, '"Sam" <sam@example.com>, "Café" <cafe@example.com>', JSON.stringify(m));
      assert.equal(m.reply_to, '"Sam" <sam@example.com>, other@example.com');
    }
  });

  it("one of the two an empty group or empty: the other's addresses are shown", async () => {
    const both = await readBoth('one-empty', [
      'To: undisclosed-recipients:;',
      'To: shown@example.com',
      'Cc:',
      'Cc: seen@example.com',
    ]);
    for (const m of both) {
      assert.equal(m.to, '"undisclosed-recipients": ;, shown@example.com', JSON.stringify(m));
      assert.equal(m.cc, 'seen@example.com', 'no separator for the empty header');
    }
  });
});

describe("one email can't make a result too long to use (R3.0a)", () => {
  const L = LAYOUTS.gmail;
  /** The most characters one message may take in a listing, and one read with a short text. */
  const MOST = { listed: 5_000, read: 40_000 };
  const people = Array.from({ length: 3000 }, (_, i) => `Person ${i} <p${i}@example.com>`);
  const fold = (s) => s.replace(/((?:\S+ ){11}\S+) /g, '$1\r\n ');
  const head = 'From: a@example.com\r\nMessage-ID: <long@example.com>\r\n';
  const raws = [
    ['subject', `${head}To: me@example.com\r\nSubject: ${fold('words '.repeat(16_000))}\r\n\r\nx`],
    ['recipients', `${head}To: ${people.join(',\r\n ')}\r\nCc: ${people.join(',\r\n ')}\r\nSubject: many\r\n\r\nx`],
    ['names', `${head}To: ${fold('n '.repeat(20_000))}<me@example.com>\r\nSubject: name\r\n\r\nx`],
    ['senders', `From: ${people.join(',\r\n ')}\r\nSubject: senders\r\nDate: ${'soon '.repeat(5_000)}\r\n\r\nx`],
    [
      'files',
      `${head}Subject: files\r\n${mime('mixed', Array(900).fill(`Content-Type: image/x; name=${'n'.repeat(300)}.exe\r\n\r\nx`))}`,
    ],
  ];
  let imap;
  let mcp;
  before(async () => {
    imap = await startImap('gmail');
    const { port } = imap.address();
    for (const [, raw] of raws) await appendRaw(port, L.archive, raw, []);
    mcp = await connectMcp(envFor(port));
  });
  after(async () => {
    await mcp.close();
    await new Promise((resolve) => imap.close(resolve));
  });

  it('in a listing and in a conversation', async () => {
    const listed = await call(mcp, 'list_emails', { folder: L.archive });
    assert.equal(listed.messages.length, raws.length);
    for (const m of listed.messages) assert.ok(JSON.stringify(m).length < MOST.listed, `UID ${m.uid}`);
    const byUid = new Map(listed.messages.map((m) => [m.uid, m]));
    assert.match(byUid.get(1)?.subject ?? '', /^(words ){83}wo…$/);
    assert.match(byUid.get(2)?.to ?? '', /^Person 0 <p0@example\.com>, .*, Person 19 <p19@example\.com> \+2980$/);
    assert.match(byUid.get(3)?.to ?? '', /^(n ){100}… <me@example\.com>$/);
    assert.match(byUid.get(4)?.from ?? '', / \+2980$/);

    const thread = await call(mcp, 'get_thread', { folder: L.archive, uid: 1 });
    assert.ok(thread.messages.length > 0);
    for (const m of thread.messages) assert.ok(JSON.stringify(m).length < MOST.listed, `UID ${m.uid}`);
  });

  it("in get_email, which says how many addresses and attachments it doesn't show", async () => {
    const emails = [];
    for (const [i, [name]] of raws.entries()) {
      const email = await call(mcp, 'get_email', { folder: L.archive, uid: i + 1, max_chars: 100 });
      assert.ok(JSON.stringify(email).length < MOST.read, `${name}: ${JSON.stringify(email).length}`);
      emails.push(email);
    }
    const [subject, recipients, , , files] = emails;
    assert.equal(subject?.subject?.length, 2001);
    assert.match(recipients?.to ?? '', /, Person 99 <p99@example\.com> \+2900$/);
    assert.match(recipients?.cc ?? '', /, Person 99 <p99@example\.com> \+2900$/);
    assert.equal(files?.attachments?.length, 100);
    assert.equal(files?.attachments_not_listed, 800);
    assert.match(files?.attachments?.[0]?.filename ?? '', /^n{200}…n{51}\.exe$/, 'the ending is still seen');
  });
});

/** A plugin whose LIST gives \\Noselect in upper case for the folder Upper, else in lower case: the mock knows one spelling. */
const flagsAsWritten = (server) => {
  const original = server.getCommandHandler('LIST');
  server.setCommandHandler('LIST', (connection, parsed, data, callback) => {
    const { send } = connection;
    connection.send = (response, ...rest) => {
      const [flags, , path] = response.attributes ?? [];
      for (const flag of Array.isArray(flags) ? flags : []) {
        if (flag.value === '\\Noselect') flag.value = /Upper/.test(JSON.stringify(path)) ? '\\NOSELECT' : '\\noselect';
      }
      return send.call(connection, response, ...rest);
    };
    try {
      return original(connection, parsed, data, callback);
    } finally {
      connection.send = send;
    }
  });
};

describe('arguments and folder flags read exactly (FIX-LOWS)', () => {
  let server;
  let mcp;
  before(async () => {
    server = hoodiecrow({
      storage: {
        INBOX: { messages: [{ raw: 'Subject: h\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>' }] },
        '': {
          separator: '/',
          folders: {
            // Trash by name, so only the flag keeps it from being found.
            Trash: { flags: ['\\noselect'], folders: { Bin: {} } },
            Upper: { flags: ['\\NOSELECT'], folders: { Leaf: {} } },
          },
        },
      },
      plugins: [flagsAsWritten],
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    mcp = await connectMcp(envFor(server.address().port));
  });
  after(async () => {
    await mcp?.close();
    await new Promise((resolve) => server.close(resolve));
  });

  it('\\Noselect counts in any letter case: not selectable in list_folders, never the Trash folder', async () => {
    const selectable = Object.fromEntries((await call(mcp, 'list_folders')).map((f) => [f.path, f.selectable]));
    assert.deepEqual(selectable, { INBOX: true, Trash: false, 'Trash/Bin': true, Upper: false, 'Upper/Leaf': true });
    // Only what resolveSpecialFolder reads of a folder and of the config.
    const box = (path, ...flags) => ({ path, name: path.split('/').at(-1), delimiter: '/', flags: new Set(flags) });
    const list = async () => [box('Trash', '\\noselect'), box('Trash/Bin')];
    const config = { folders: {} };
    assert.equal(await resolveSpecialFolder({ list }, config, 'trash'), 'Trash/Bin');
  });

  it("searchUids: no folder open (imapflow's undefined) is the error a refused SEARCH is, never a list", async () => {
    for (const answer of [undefined, false])
      await assert.rejects(searchUids({ search: async () => answer }, { all: true }, 'Box'), {
        message: 'The server refused to search "Box"',
      });
    assert.deepEqual(await searchUids({ search: async () => [] }, { all: true }, 'Box'), []);
  });
});
