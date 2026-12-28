
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { call, connectMcp, envFor } from './support/mcp.js';
import { hoodiecrow, inspect, LAYOUTS, mime, startImap, appendRaw } from './support/mocks.js';
import { resolveSpecialFolder, searchUids } from '../server.js';

describe('a repeated To, Cc or Bcc header hides no recipient', () => {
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

  it('a repeated From or Reply-To is shown whole too, as a reply will use it', async () => {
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

describe("one email can't make a result too long to use", () => {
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

  it('in a listing', async () => {
    const listed = await call(mcp, 'list_emails', { folder: L.archive });
    assert.equal(listed.messages.length, raws.length);
    for (const m of listed.messages) assert.ok(JSON.stringify(m).length < MOST.listed, `UID ${m.uid}`);
    const byUid = new Map(listed.messages.map((m) => [m.uid, m]));
    assert.match(byUid.get(1)?.subject ?? '', /^(words ){83}wo…$/);
    assert.match(byUid.get(2)?.to ?? '', /^Person 0 <p0@example\.com>, .*, Person 19 <p19@example\.com> \+2980$/);
    assert.match(byUid.get(3)?.to ?? '', /^(n ){100}… <me@example\.com>$/);
    assert.match(byUid.get(4)?.from ?? '', / \+2980$/);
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

describe('arguments and folder flags read exactly', () => {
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
