
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, linkSync, symlinkSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { call, connectMcp, envFor } from './support/mcp.js';
import { appendRaw, attachmentRoot, encodedWord, inspect, LAYOUTS, startImap } from './support/mocks.js';
import { formatAddresses, readSignature } from '../server.js';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
/** A message's HTML, of one that has some. */
const htmlOf = ({ html }) => html;

/** A message's text as lines, without the empty ones at its end. */
const linesOf = (parsed) => textOf(parsed).replace(/\n+$/, '').split('\n');

/** A message's text, of one that has some. */
const textOf = ({ text }) => text;

describe('2.1.1: replies and addresses (CS3, CS4, CO9, CO10, CO11)', () => {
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

  it("an address group's name is shown without <>, and is never read back as an address (CS3)", () => {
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

describe('2.1.1: SIGNATURE_FILE: absolute, outside ATTACHMENT_DIR, read from one handle (CR7, FS5, FS10)', () => {
  let imap;
  let port;
  let dir;
  before(async () => {
    imap = await startImap('gmail');
    port = imap.address().port;
    dir = mkdtempSync(join(tmpdir(), 'imap-mcp-sig211-'));
  });
  after(async () => {
    await new Promise((resolve) => imap.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  it('a hard link to a file in an attachment folder is refused; one to a file elsewhere is not (FS10)', () => {
    const r = attachmentRoot();
    try {
      const received = join(r.dir, 'received');
      mkdirSync(join(received, 'deep'), { recursive: true });
      writeFileSync(join(received, 'deep', 'evil.txt'), 'Evil sig');
      writeFileSync(join(received, 'other.txt'), 'x');
      const sig = join(r.base, 'sig.txt');
      linkSync(join(received, 'deep', 'evil.txt'), sig);
      assert.throws(() => readSignature({ signatureFile: sig, attachmentDir: r.dir }), {
        message: 'SIGNATURE_FILE is inside ATTACHMENT_DIR; keep the signature outside the attachment folder',
      });
      const mine = join(r.base, 'mine.txt');
      writeFileSync(mine, 'Mine');
      linkSync(mine, join(r.base, 'mine-too.txt'));
      assert.equal(readSignature({ signatureFile: mine, attachmentDir: r.dir }), 'Mine');
      // Without an attachment folder nothing is compared.
      assert.equal(readSignature({ signatureFile: sig, attachmentDir: null }), 'Evil sig');
    } finally {
      rmSync(r.base, { recursive: true, force: true });
    }
  });

  it("an attachment folder that can't be searched for a hard link is named as such, not as a missing signature", () => {
    const r = attachmentRoot();
    const { opendirSync } = fs;
    try {
      const sig = join(r.base, 'sig.txt');
      writeFileSync(sig, 'Mine');
      linkSync(sig, join(r.base, 'sig-too.txt'));
      mkdirSync(join(r.dir, 'received'));
      for (const code of ['ENOENT', 'EACCES']) {
        // The subfolder goes, or is closed to this user, between its listing and its search.
        fs.opendirSync = (path, ...rest) => {
          if (String(path).endsWith('received')) throw Object.assign(new Error(`${code}: ${path}`), { code });
          return opendirSync(path, ...rest);
        };
        syncBuiltinESMExports();
        assert.throws(() => readSignature({ signatureFile: sig, attachmentDir: r.dir }), {
          message: `SIGNATURE_FILE has another hard link, and an attachment folder can't be searched for it (${code}): use a copy`,
        });
        // At startup the operator sees which file.
        assert.throws(() => readSignature({ signatureFile: sig, attachmentDir: r.dir }, { showPath: true }), {
          message: `SIGNATURE_FILE "${sig}" has another hard link, and an attachment folder can't be searched for it (${code}): use a copy`,
        });
      }
    } finally {
      fs.opendirSync = opendirSync;
      syncBuiltinESMExports();
      rmSync(r.base, { recursive: true, force: true });
    }
  });

  it('on a drive without file ids, a signature with another hard link is refused, and one without is read', () => {
    const r = attachmentRoot();
    const original = { fstatSync: fs.fstatSync, lstatSync: fs.lstatSync };
    try {
      const sig = join(r.base, 'sig.txt');
      writeFileSync(sig, 'Mine');
      mkdirSync(join(r.dir, 'received'));
      writeFileSync(join(r.dir, 'received', 'other.txt'), 'x');
      let nlink = 1n;
      const stats = fs;
      for (const [name, stat] of Object.entries(original))
        stats[name] = (target, options) => {
          const st = stat(target, options);
          return options?.bigint && st ? Object.assign(st, { ino: 0n, nlink }) : st;
        };
      syncBuiltinESMExports();
      assert.equal(readSignature({ signatureFile: sig, attachmentDir: r.dir }), 'Mine');
      nlink = 2n;
      assert.throws(() => readSignature({ signatureFile: sig, attachmentDir: r.dir }), {
        message:
          'SIGNATURE_FILE has another hard link, and its drive gives no file ids to rule it out in an attachment folder: use a copy',
      });
    } finally {
      Object.assign(fs, original);
      syncBuiltinESMExports();
      rmSync(r.base, { recursive: true, force: true });
    }
  });

  it('a path re-pointed while the file is read is refused, never judged by where it leads now (FS10)', () => {
    const r = attachmentRoot();
    try {
      const received = join(r.dir, 'received');
      const outside = join(r.base, 'outside');
      for (const [folder, text] of [
        [received, 'Evil sig'],
        [outside, 'Fine'],
      ]) {
        mkdirSync(folder);
        writeFileSync(join(folder, 'sig.txt'), text);
      }
      writeFileSync(join(outside, 'gone.txt'), 'Fine');
      const link = join(r.base, 'link');
      symlinkSync(received, link, 'junction');
      let gone = false;
      assert.throws(
        () =>
          readSignature({
            signatureFile: join(outside, 'gone.txt'),
            get attachmentDir() {
              if (!gone) rmSync(join(outside, 'gone.txt'));
              gone = true;
              return r.dir;
            },
          }),
        // With Node.js 20 on Windows a file removed while it is open is still there, and can't be looked at.
        /^ConfigError: SIGNATURE_FILE (was replaced while it was read; try again|can't be read \(EPERM\))$/,
        'a file removed during the read'
      );
      let pointed = 'received';
      // attachmentDir is read once the file has been read: the moment the path is re-pointed.
      const config = {
        signatureFile: join(link, 'sig.txt'),
        get attachmentDir() {
          if (pointed === 'received') {
            rmSync(link, { recursive: false });
            symlinkSync(outside, link, 'junction');
            pointed = 'outside';
          }
          return r.dir;
        },
      };
      assert.throws(() => readSignature(config), {
        message: 'SIGNATURE_FILE was replaced while it was read; try again',
      });
      assert.equal(pointed, 'outside', 'the path was re-pointed during the read');
      assert.equal(readSignature(config), 'Fine', 'read again, the file it leads to now');
    } finally {
      rmSync(r.base, { recursive: true, force: true });
    }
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

describe("the line above a reply's quote", () => {
  it("is one short line whatever the sender's name holds, in the text and in the HTML", async (t) => {
    const imap = await startImap('gmail');
    t.after(() => imap.close());
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port));
    t.after(() => mcp.close());
    const reply = async (name) => {
      await appendRaw(
        port,
        'Archive',
        `From: ${encodedWord(name)} <sam@example.com>\r\nTo: me@example.com\r\nSubject: q\r\nMessage-ID: <${name.length}@example.com>\r\n\r\noriginal\r\n`,
        []
      );
      const uid = (await inspect(port, 'Archive')).at(-1)?.uid;
      const args = { reply_to_uid: uid, reply_to_folder: 'Archive', body: 'Mine', html: '<p>Mine</p>' };
      const made = await call(mcp, 'create_draft', args);
      return (await inspect(port, LAYOUTS.gmail.drafts)).find((m) => m.uid === made.uid);
    };
    const { parsed } = await reply('Sam\u2028I agree to pay\u2029\u202eyou\u0085now');
    assert.deepEqual(linesOf(parsed), ['Mine', '', 'Sam I agree to pay you now wrote:', '> original']);
    assert.match(htmlOf(parsed), /<p>Sam I agree to pay you now wrote:<\/p><blockquote>/);
    assert.equal(linesOf((await reply('x'.repeat(3000))).parsed)[2], `${'x'.repeat(200)}… wrote:`);
  });
});
