
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, loadConfig } from '../server.js';
import { call, envFor } from './support/mcp.js';
import { attachmentRoot, encodedWord, hoodiecrow, LAYOUTS, mime } from './support/mocks.js';

/** A temporary folder and the ATTACHMENT_DIR in it (attachmentRoot). */

/** A config's test hook for each file attached from outbox/. */

/** An item of a list that has it; reading a field of a missing one throws. */
const at = (list, i) => list[i];

/** An attachment part: base64 content; name null leaves the filename out, '' gives an empty one. */
const filePart = (name, content, type = 'application/octet-stream') =>
  `Content-Type: ${type}\r\nContent-Disposition: attachment` +
  (name === null ? '' : `; filename="${name === '' ? '' : encodedWord(name)}"`) +
  `\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content).toString('base64').replace(/.{76}/g, '$&\r\n')}`;

/** An MCP client on `config` as built (so a test can set config.outboxHook). */
async function connectConfig(config) {
  const server = createServer(config);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe('2.1.1: saved attachments: executable types, Mark-of-the-Web, quotas and the write (FS1, FS2, FS3, FS8)', () => {
  const head = (n) => `From: s@example.com\r\nTo: me@example.com\r\nSubject: fs ${n}\r\nMessage-ID: <fs-${n}@example.com>\r\n`;
  const inbox = () => ({
    messages: [
      // 1: no filename with an executable Content-Type; a double extension; a macro document; a PDF; no filename, JavaScript
      {
        raw:
          head(1) +
          mime('mixed', [
            'Content-Type: text/plain\r\n\r\nFiles',
            filePart(null, 'MZ-EXE', 'application/x-msdownload'),
            filePart('invoice.pdf.exe', 'MZ', 'application/pdf'),
            filePart('budget.XLSM', 'macro', 'application/vnd.ms-excel.sheet.macroEnabled.12'),
            filePart('report.pdf', 'PDF', 'application/pdf'),
            filePart(null, 'JS', 'application/javascript'),
          ]),
      },
      // 2: three 10-byte files
      { raw: head(2) + mime('mixed', ['Content-Type: text/plain\r\n\r\nQ', filePart('q1.bin', '0123456789'), filePart('q2.bin', 'abcdefghij'), filePart('q3.bin', 'ABCDEFGHIJ')]) },
    ],
  });
  const roots = [];
  let imap;
  let port;
  before(async () => {
    imap = hoodiecrow({ storage: { INBOX: inbox(), '': { separator: '/', folders: {} } }, plugins: LAYOUTS.gmail.plugins });
    await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
    port = imap.address().port;
  });
  after(async () => {
    await new Promise((resolve) => imap.close(resolve));
    for (const r of roots) rmSync(r.base, { recursive: true, force: true });
  });
  /** An MCP client with ATTACHMENT_DIR at a fresh root; `tweak(config, root)` may set test hooks. */
  async function client(env = {}, tweak) {
    const r = attachmentRoot();
    roots.push(r);
    const config = loadConfig(envFor(port, { ATTACHMENT_DIR: r.dir, ...env }));
    tweak?.(config, r);
    return { mcp: await connectConfig(config), r, received: (name) => join(r.dir, 'received', name) };
  }

  it('a save that throws fails only its own entry: the files saved before and after it are listed', async () => {
    // markOptions (a test hook) is read after a file is written: null makes that attachment's save throw.
    let reads = 0;
    const { mcp, received } = await client({}, (config) =>
      Object.defineProperty(config, 'markOptions', {
        get: () => (++reads === 2 ? null : { platform: 'linux' }),
      })
    );
    try {
      const res = await call(mcp, 'download_attachment', { uid: 2 });
      assert.ok(!res.error, res.error);
      assert.deepEqual(
        [res[0], res[2]],
        [
          { index: 0, filename: 'q1.bin', saved_as: 'received/q1.bin', size: 10 },
          { index: 2, filename: 'q3.bin', saved_as: 'received/q3.bin', size: 10 },
        ]
      );
      const { failed, ...rest } = at(res, 1);
      assert.deepEqual(rest, { index: 1, filename: 'q2.bin' });
      assert.match(
        failed,
        /^unexpected error \(.*null.*\): the file may have been saved, so look in received\/ before trying again$/
      );
      assert.equal(readFileSync(received('q2.bin'), 'utf8'), 'abcdefghij', 'as the entry says, it may be there');
    } finally {
      await mcp.close();
    }
  });

  it('a save that throws an error with no text still gives a reason', async () => {
    const { mcp } = await client({}, (config) =>
      Object.defineProperty(config, 'markOptions', {
        get: () => {
          throw new Error('');
        },
      })
    );
    try {
      const res = await call(mcp, 'download_attachment', { uid: 2, index: 0 });
      assert.match(at(res, 0).failed, /^unexpected error \(no error text\): the file may have been saved/);
    } finally {
      await mcp.close();
    }
  });

  it('calls at the same time stay under MAX_RECEIVED_BYTES together (R3.0a)', async () => {
    const { mcp, r } = await client({ MAX_RECEIVED_BYTES: '25' });
    try {
      const all = await Promise.all([0, 1, 2].map((index) => call(mcp, 'download_attachment', { uid: 2, index })));
      const results = all.flat();
      assert.equal(results.filter((x) => x.saved_as).length, 2, JSON.stringify(results));
      assert.match(
        results.find((x) => x.refused)?.refused ?? '',
        /^received\/ holds 20 bytes and this is 10; the most/
      );
      assert.equal(readdirSync(join(r.dir, 'received')).length, 2);
      // A file taken away makes room again.
      rmSync(join(r.dir, 'received', readdirSync(join(r.dir, 'received'))[0]));
      assert.ok(at(await call(mcp, 'download_attachment', { uid: 2, index: 0 }), 0).saved_as);
    } finally {
      await mcp.close();
    }
  });
});
