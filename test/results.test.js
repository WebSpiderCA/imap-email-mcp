// What a result says when a draft gets another UID during a call, when an email names thousands of people or files, and
// when the mail server asks to wait or stops answering: the points of 2.3.2's review.
import { ImapFlow } from 'imapflow';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';

import { sentDrafts } from '../src/lib/sentDrafts.js';
import { markAnswered, markAnsweredById } from '../src/lib/send.js';
import { nameRefusals } from '../src/lib/refusals.js';
import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, attachmentRoot, inspect, LAYOUTS, mime, stall, startImap, startSmtp } from './support/mocks.js';

const { archive, drafts } = LAYOUTS.gmail;

/** Runs `test` with a client on a new mock IMAP server, an SMTP server, and `settings`; closes all of them after it. */
async function withServers({ layout = 'gmail', plugins = [], settings = {}, onMessage }, test) {
  const imap = await startImap(layout, plugins);
  const smtp = await startSmtp({ onMessage: () => onMessage?.() });
  const { port } = imap.address();
  const mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), ...settings }));
  try {
    await test({ mcp, imap, port, smtp });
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

/** The first message of Drafts gets UID 50 in a new UIDVALIDITY, as after a folder is rebuilt. */
function renumber(imap) {
  const box = imap.getMailbox(drafts);
  box.uidvalidity += 1000;
  box.messages[0].uid = 50;
  box.uidnext = 51;
}

const NEW_DRAFT = { to: 'a@example.com', subject: 'plan', body: 'x' };

describe('a draft that gets another UID while a call works on it', () => {
  it("can't be changed under the new UID while it is sent", async () => {
    let meanwhile;
    let onMessage;
    await withServers({ onMessage: () => onMessage() }, async ({ mcp, imap, smtp }) => {
      const { uid } = await call(mcp, 'create_draft', NEW_DRAFT);
      onMessage = async () => {
        renumber(imap);
        meanwhile = await call(mcp, 'update_draft', { uid: 50, body: 'y' });
      };
      const res = await call(mcp, 'send_draft', { uid });
      assert.equal(res.sent, true, res.error);
      assert.equal(meanwhile.error, 'Error: Draft UID 50 is already being sent by another send_draft call; not changing it');
      assert.equal(smtp.received.length, 1);
    });
  });

  it("can't be sent under the new UID while it is replaced", async () => {
    let meanwhile;
    const state = {};
    const onAppend = (server) => {
      const append = server.getCommandHandler('APPEND');
      server.setCommandHandler('APPEND', (connection, parsed, data, callback) => {
        const go = () => append(connection, parsed, data, callback);
        const { during } = state;
        state.during = undefined;
        return during ? void during().then(go) : go();
      });
    };
    await withServers({ plugins: [onAppend] }, async ({ mcp, imap, smtp }) => {
      const { uid } = await call(mcp, 'create_draft', NEW_DRAFT);
      state.during = async () => {
        renumber(imap);
        meanwhile = await call(mcp, 'send_draft', { uid: 50 });
      };
      const res = await call(mcp, 'update_draft', { uid, body: 'y' });
      assert.equal(res.updated, true, res.error);
      assert.match(meanwhile.error ?? '', /^Error: Draft UID 50 is being replaced by another update_draft call; nothing was sent/);
      assert.equal(smtp.received.length, 0);
      assert.equal((await call(mcp, 'send_draft', { uid: res.new_uid })).sent, true, 'its claims are released');
      assert.equal(sentDrafts.inFlight.size, 0);
    });
  });
});

describe('an email with thousands of people or files', () => {
  const MANY = Array.from({ length: 3000 }, (_, i) => `person${i}@example.com`);

  it("the results of a draft and a send say how many more there are, and leave no one out of the draft", async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const uid = await put(port, drafts, `From: me@example.com\r\nTo: ${MANY.join(',\r\n ')}\r\nSubject: many\r\n\r\nx\r\n`, ['\\Draft']);
      const res = await call(mcp, 'update_draft', { uid, subject: 'many 2' });
      assert.match(res.to ?? '', /^person0@example\.com, .* \+2900$/, res.error);
      const saved = (await inspect(port, drafts)).find((m) => m.uid === res.new_uid);
      assert.equal(saved.parsed.to.value.length, MANY.length);
      const sent = await call(mcp, 'send_draft', { uid: res.new_uid });
      assert.deepEqual([sent.accepted.length, sent.accepted_not_listed, sent.rejected], [100, 2900, []], sent.error);
      assert.equal(smtp.received[0].envelope.rcptTo.length, MANY.length);
      assert.ok(JSON.stringify([res, sent]).length < 12_000);
      const few = await call(mcp, 'send_email', NEW_DRAFT);
      assert.deepEqual(few.accepted, ['a@example.com']);
      assert.ok(!('accepted_not_listed' in few));
    });
  });

  it("a sender's very long file name is shortened in every result, and the end that says its type stays", async () => {
    const { dir } = attachmentRoot();
    await withServers({ settings: { ATTACHMENT_DIR: dir } }, async ({ mcp, port }) => {
      const name = `${'n'.repeat(3000)}.pdf`;
      const part = `Content-Type: application/pdf; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\n\r\nPDF`;
      const raw = (count) =>
        'From: Ann <ann@example.com>\r\nTo: me@example.com\r\nSubject: files\r\n' +
        mime('mixed', ['Content-Type: text/plain\r\n\r\nsee', ...Array.from({ length: count }, () => part)]);
      const uid = await put(port, drafts, raw(120), ['\\Draft']);
      const res = await call(mcp, 'update_draft', { uid, subject: 's' });
      assert.deepEqual([res.kept_attachments.length, res.kept_attachments_not_listed], [100, 20], res.error);
      assert.match(res.kept_attachments[0].filename, /^n+…n+\.pdf$/);
      assert.equal((await inspect(port, drafts)).at(-1).parsed.attachments.length, 120, 'all of them are in the draft');
      const from = await put(port, archive, raw(2));
      const [saved] = await call(mcp, 'download_attachment', { uid: from, folder: archive, index: 0 });
      assert.match(saved.filename, /^n+…n+\.pdf$/);
      const forward = await call(mcp, 'create_draft', { forward_uid: from, forward_folder: archive, to: 'b@example.com' });
      assert.deepEqual(forward.forwarded_attachments.map((a) => a.filename), [saved.filename, saved.filename], forward.error);
      assert.ok(JSON.stringify([res, saved, forward]).length < 60_000);
    });
  });

  it("a reply to a very long subject: the result shows its start", async () => {
    await withServers({}, async ({ mcp, port }) => {
      const uid = await put(port, archive, `From: ann@example.com\r\nSubject: ${'long '.repeat(2000)}\r\n\r\nx\r\n`);
      const res = await call(mcp, 'create_draft', { reply_to_uid: uid, reply_to_folder: archive, body: 'b' });
      assert.match(res.subject ?? '', /^Re: long .*…$/, res.error);
      assert.ok(res.subject.length <= 2001);
    });
  });

  it('download_attachment on an email with thousands of files answers in 201 lines', async () => {
    const { dir } = attachmentRoot();
    const part = { type: 'application/pdf', encoding: '7bit', size: 3, disposition: 'attachment', dispositionParameters: { filename: 'a.pdf' } };
    const { fetchOne } = ImapFlow.prototype;
    const patch = mock.method(ImapFlow.prototype, 'fetchOne', function (range, query, options) {
      if (!query.bodyStructure) return fetchOne.call(this, range, query, options);
      const childNodes = Array.from({ length: 5000 }, (_, i) => ({ ...part, part: `${i + 1}` }));
      return Promise.resolve({ uid: 1, bodyStructure: { type: 'multipart/mixed', childNodes } });
    });
    try {
      await withServers({ settings: { ATTACHMENT_DIR: dir, MAX_RECEIVED_BYTES: '1' } }, async ({ mcp }) => {
        const res = await call(mcp, 'download_attachment', { uid: 1 });
        assert.equal(res.length, 201);
        assert.match(res.at(-1).failed, /^not attempted: 4800 more; at most 100 are tried per call/);
      });
    } finally {
      patch.mock.restore();
    }
  });

  it('download_attachment on an email with thousands of files answers in 201 lines too when received/ is gone', async () => {
    const { dir } = attachmentRoot();
    const part = { type: 'application/pdf', encoding: '7bit', size: 3, disposition: 'attachment', dispositionParameters: { filename: 'a.pdf' } };
    const { fetchOne } = ImapFlow.prototype;
    let gone;
    const patch = mock.method(ImapFlow.prototype, 'fetchOne', function (range, query, options) {
      if (!query.bodyStructure) return fetchOne.call(this, range, query, options);
      gone();
      const childNodes = Array.from({ length: 5000 }, (_, i) => ({ ...part, part: `${i + 1}` }));
      return Promise.resolve({ uid: 1, bodyStructure: { type: 'multipart/mixed', childNodes } });
    });
    try {
      await withServers({ settings: { ATTACHMENT_DIR: dir, MAX_RECEIVED_BYTES: '1' } }, async ({ mcp }) => {
        gone = () => rmSync(join(dir, 'received'), { recursive: true });
        const res = await call(mcp, 'download_attachment', { uid: 1 });
        assert.equal(res.length, 201);
        assert.match(res.at(-1).failed, /^not attempted: 4800 more; /);
        assert.equal(res.at(-1).failed, `not attempted: 4800 more; ${res[0].failed}`);
      });
    } finally {
      patch.mock.restore();
    }
  });
});

it('two servers in one process that save into one received/ at once stay under MAX_RECEIVED_BYTES together', async () => {
  const { base, dir } = attachmentRoot();
  mkdirSync(join(dir, 'received'), { recursive: true });
  const settings = { ATTACHMENT_DIR: dir, MAX_RECEIVED_BYTES: '15' };
  await withServers({ settings }, async ({ mcp, port }) => {
    const second = await connectMcp(envFor(port, settings));
    try {
      const body = mime('mixed', [
        'Content-Type: text/plain\r\n\r\nsee',
        'Content-Type: application/octet-stream; name="b.bin"\r\nContent-Disposition: attachment; filename="b.bin"\r\n\r\n0123456789',
      ]);
      const uid = await put(port, archive, `From: ann@example.com\r\nSubject: file\r\n${body}`);
      const args = { uid, folder: archive };
      const [[one], [two]] = await Promise.all([mcp, second].map((client) => call(client, 'download_attachment', args)));
      assert.deepEqual([one, two].map((r) => r.saved_as).filter(Boolean), ['received/b.bin']);
      assert.match(one.refused ?? two.refused, /MAX_RECEIVED_BYTES/);
      const held = readdirSync(join(dir, 'received')).map((name) => statSync(join(dir, 'received', name)).size);
      assert.deepEqual(held, [10]);
    } finally {
      await second.close();
    }
  });
  rmSync(base, { recursive: true, force: true });
});

describe('update_draft on a draft without a sender', () => {
  it('says that it has one now', async () => {
    await withServers({}, async ({ mcp, port }) => {
      for (const from of ['', 'From: Nobody\r\n']) {
        const uid = await put(port, drafts, `${from}To: a@example.com\r\nSubject: s\r\n\r\nx\r\n`, ['\\Draft']);
        const res = await call(mcp, 'update_draft', { uid, subject: 't' });
        assert.deepEqual(res.from_changed, { from: null, to: 'me@example.com' }, res.error);
      }
    });
  });
});

describe('send_draft when something goes wrong around the send', () => {
  it('answers soon after the send when the IMAP server falls silent, and the draft is not sent again', async () => {
    const state = { stalled: false };
    const settings = { IMAP_CONNECTION_TIMEOUT: '400' };
    const onMessage = () => (state.stalled = true);
    await withServers({ plugins: [stall(['APPEND'], state)], settings, onMessage }, async ({ mcp, smtp }) => {
      const { uid } = await call(mcp, 'create_draft', NEW_DRAFT);
      const start = Date.now();
      // IMAP_SOCKET_TIMEOUT is 5 minutes here.
      const answer = await mcp.callTool({ name: 'send_draft', arguments: { uid } }, undefined, { timeout: 10_000 });
      assert.ok(Date.now() - start < 8000, `answered after ${Date.now() - start} ms`);
      const res = JSON.parse(answer.content[0].text);
      assert.deepEqual([res.sent, res.partial], [true, true]);
      assert.match(res.sent_copy, /did not answer in time .*so the copy may or may not be in Sent$/);
      state.stalled = false;
      assert.match((await call(mcp, 'send_draft', { uid })).error ?? '', /was already sent by this server/);
      assert.equal(smtp.received.length, 1);
    });
  });

  it('a new draft whose header would be over 1 MiB is refused, and nothing is saved', async () => {
    await withServers({}, async ({ mcp, port }) => {
      const subject = 'x'.repeat(1_200_000);
      const text = /^Error: The draft's subject and addresses are too long for an email \(.+\), so nothing was saved or changed$/;
      assert.match((await call(mcp, 'create_draft', { ...NEW_DRAFT, subject })).error ?? '', text);
      const { uid } = await call(mcp, 'create_draft', NEW_DRAFT);
      assert.match((await call(mcp, 'update_draft', { uid, subject })).error ?? '', text);
      assert.deepEqual((await inspect(port, drafts)).map((m) => m.uid), [uid]);
    });
  });

  it('a draft with over 1 MiB of headers: the error says what still works', async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const raw = `From: me@example.com\r\nTo: a@example.com\r\nX-Long: ${'x '.repeat(600_000)}\r\nSubject: s\r\n\r\nx\r\n`;
      await appendRaw(port, drafts, raw, ['\\Draft']);
      const [{ uid }] = (await call(mcp, 'list_drafts')).messages;
      assert.match((await call(mcp, 'send_draft', { uid })).error ?? '', /^Error: This email has too many parts, or too long a header, to be read/);
      assert.equal(smtp.received.length, 0);
    });
  });

  it("the original's \\Answered flag: a value that can't be made text is a failure in the result", async () => {
    const odd = Object.create(null);
    const rejecting = () => Promise.reject(odd);
    const client = { mailboxOpen: rejecting, search: rejecting, messageFlagsAdd: rejecting };
    const failed = 'failed: an error without a readable message';
    assert.equal(await markAnswered(client, { folder: 'INBOX', uid: 1 }), failed);
    const parsed = { headers: new Map([['in-reply-to', '<a@example.com>']]), inReplyTo: '<a@example.com>' };
    assert.equal(await markAnsweredById(client, parsed), failed);
  });
});

describe('a mail server that asks to wait', () => {
  const THROTTLED = 'Request is throttled. Suggested Backoff Time: 60000 milliseconds';
  /** A client whose next command the server throttles, as imapflow gives it. */
  const throttled = () => {
    const error = Object.assign(new Error('Command failed'), { code: 'ETHROTTLE', responseStatus: 'BAD', responseText: `${THROTTLED} pw-Secret` });
    const operations = ['messageCopy', 'messageDelete', 'messageFlagsAdd', 'messageFlagsRemove', 'search'];
    const client = { exec: () => Promise.reject(error), ...Object.fromEntries(operations.map((name) => [name, async () => false])) };
    nameRefusals(client, { user: 'me', pass: 'pw-Secret' });
    return client;
  };

  it('the error says so, for a read and any other command, without the password', async () => {
    for (const command of ['UID FETCH', 'SELECT', 'APPEND']) {
      await assert.rejects(throttled().exec(command), {
        message: `The mail server asks to wait before the next command (the server said "${THROTTLED} [password]"): try again in a few minutes`,
      });
    }
  });

  /** A plugin whose server answers `command` as Microsoft 365 does an account that sends commands too fast. */
  const busy = (command, pause = 1) => (server) => {
    server.setCommandHandler(command, (connection, parsed, data, callback) => {
      const value = `Request is throttled. Suggested Backoff Time: ${pause} milliseconds`;
      connection.send({ tag: parsed.tag, command: 'BAD', attributes: [{ type: 'TEXT', value }] });
      callback();
    });
  };
  const SAID = '(the server said "Request is throttled. Suggested Backoff Time: 1 milliseconds")';
  const ASKS = `The mail server asks to wait before the next command ${SAID}`;

  it('mark_email says that the server asks to wait, also when it refused something else before', async () => {
    /** A plugin whose server refuses the first STORE with words, and asks to wait at the next. */
    const refusedThenBusy = (server) => {
      busy('UID STORE')(server);
      const wait = server.getCommandHandler('UID STORE');
      let calls = 0;
      server.setCommandHandler('UID STORE', (...args) => {
        const [connection, parsed, , callback] = args;
        if (calls++ % 2) return wait(...args);
        connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'not allowed' }] });
        callback();
      });
    };
    await withServers({ plugins: [refusedThenBusy] }, async ({ mcp }) => {
      const asks = `${ASKS}: try again in a few minutes`;
      // Both changes of one email, then the only change of two.
      const one = await call(mcp, 'mark_email', { uid: 1, seen: true, flagged: false });
      assert.deepEqual([one.not_updated, one.reason], [[1], asks], one.error);
      const both = await call(mcp, 'mark_email', { uids: [1, 2], seen: true, flagged: false });
      assert.deepEqual([both.not_updated, both.not_attempted, both.reason], [[1], [2], asks], both.error);
      const many = await call(mcp, 'mark_email', { uids: [1, 2, 3], seen: true });
      assert.deepEqual([many.not_updated, many.not_attempted, many.reason], [[1, 2], [3], asks], many.error);
    });
  });

  it('a change that imapflow gives as refused: nothing was changed, and the result says to try again', async () => {
    await withServers({ plugins: [busy('UID STORE')] }, async ({ mcp, port }) => {
      const res = await call(mcp, 'mark_email', { uid: 1, seen: true, flagged: false });
      assert.deepEqual([res.not_updated, res.reason], [[1], `${ASKS}: try again in a few minutes`], res.error);
      const list = await call(mcp, 'mark_email', { uids: [1, 2, 3], seen: true });
      assert.deepEqual([list.updated, list.not_updated, list.not_attempted, list.reason], [[], [1], [2, 3], res.reason], list.error);
      assert.deepEqual((await inspect(port, 'INBOX'))[0].flags, []);
    });
    for (const [layout, command] of [
      ['gmail', 'UID MOVE'],
      ['plain', 'UID COPY'],
    ]) {
      const { archive: target } = LAYOUTS[layout];
      await withServers({ layout, plugins: [busy(command)] }, async ({ mcp, port }) => {
        const was = (await inspect(port, 'INBOX')).length;
        const { error } = await call(mcp, 'move_email', { uid: 1, target_folder: target });
        assert.equal(error, `Error: ${ASKS}, so UID 1 was not moved: try again in a few minutes`);
        const list = await call(mcp, 'move_email', { uids: [1, 2], target_folder: target });
        assert.deepEqual([list.moved, list.failed, list.not_attempted], [[], { 1: error.slice('Error: '.length) }, [2]], list.error);
        assert.equal((await inspect(port, 'INBOX')).length, was);
        assert.equal((await inspect(port, target)).length, 0);
      });
    }
  });

  it('a search', async () => {
    await withServers({ plugins: [busy('UID SEARCH')] }, async ({ mcp }) => {
      const { error } = await call(mcp, 'search_emails', { text: 'x' });
      assert.equal(error, `Error: ${ASKS}: try again in a few minutes`);
    });
  });

  it('after a send there is no advice to try again, which could send it twice, and the answer comes soon', async () => {
    const settings = { IMAP_CONNECTION_TIMEOUT: '1000' };
    for (const command of ['UID STORE', 'APPEND']) {
      await withServers({ plugins: [busy(command, 60_000)], settings: { ...settings, SMTP_SAVE_SENT: 'true' } }, async ({ mcp }) => {
        const start = performance.now();
        const res = await call(mcp, 'send_email', { to: 'ann@x.com', body: 'b', reply_to_uid: 1 });
        assert.equal(res.sent, true, res.error);
        assert.ok(performance.now() - start < 8000, 'soon');
        assert.match(JSON.stringify(res), /The mail server asks to wait before the next command/);
        assert.ok(!JSON.stringify(res).includes('try again'), JSON.stringify(res));
      });
    }
  });

  it('a sent draft that could not be removed: the answer comes soon', async () => {
    const settings = { IMAP_CONNECTION_TIMEOUT: '1000' };
    await withServers({ plugins: [busy('UID EXPUNGE', 60_000)], settings }, async ({ mcp }) => {
      const { uid } = await call(mcp, 'create_draft', NEW_DRAFT);
      const start = performance.now();
      const res = await call(mcp, 'send_draft', { uid });
      assert.equal(res.sent, true, res.error);
      assert.ok(performance.now() - start < 8000, 'soon');
      assert.match(res.draft, /^flagged \\Deleted, not removed \(the server said "Request is throttled/);
    });
  });

  it('a login', async () => {
    const imap = await startImap('gmail', [busy('LOGIN'), busy('AUTHENTICATE PLAIN')]);
    const mcp = await connectMcp(envFor(imap.address().port));
    try {
      assert.equal(
        (await call(mcp, 'list_folders')).error,
        `Error: The mail server asks to wait before the next login ${SAID}: try again in a few minutes`
      );
    } finally {
      await mcp.close();
      await new Promise((done) => imap.close(done));
    }
  });

  it('a copy, or a new version, that is made before the server asks: the old one is not said to be refused', async () => {
    const LEFT = `the server asked to wait and did not flag`;
    await withServers({ layout: 'plain', plugins: [busy('UID STORE')] }, async ({ mcp }) => {
      const res = await call(mcp, 'move_email', { uid: 1, target_folder: LAYOUTS.plain.archive });
      assert.equal(res.partial, true, res.error);
      assert.equal(res.source_message, `still in the source folder: copied, but ${LEFT} the original as deleted ${SAID} (do not retry)`);
    });
    await withServers({ plugins: [busy('UID STORE')] }, async ({ mcp }) => {
      const { uid } = await call(mcp, 'create_draft', NEW_DRAFT);
      const res = await call(mcp, 'update_draft', { uid, body: 'y' });
      assert.equal(res.old_draft, `still in Drafts: the new version was saved, but ${LEFT} the old one ${SAID} (do not retry)`, res.error);
      const sent = await call(mcp, 'send_draft', { uid: res.new_uid });
      assert.deepEqual([sent.sent, sent.partial], [true, true], sent.error);
      assert.ok(sent.draft.startsWith(`not removed: ${LEFT} it as deleted ${SAID} (do not retry: it was sent;`), sent.draft);
    });
  });

  it('many moves on a server without MOVE: once it asks to wait, no other email is copied', async () => {
    const { archive: target } = LAYOUTS.plain;
    for (const [plugins, left] of [
      [[busy('UID STORE')], true],
      [['UIDPLUS', busy('UID EXPUNGE')], false],
    ]) {
      await withServers({ layout: 'plain', plugins }, async ({ mcp, port }) => {
        const res = await call(mcp, 'move_email', { uids: [1, 2, 3], target_folder: target });
        assert.deepEqual([res.moved, res.partial_uids, res.not_attempted], [left ? [] : [1], left ? [1] : undefined, [2, 3]], res.error);
        assert.ok(res.source_message[1].includes('Request is throttled'));
        assert.equal((await inspect(port, target)).length, 1);
      });
    }
  });

  it('a login after a send: no advice to try again', async () => {
    let logins = 0;
    /** A plugin whose server lets the first login in, and asks to wait before any other. */
    const busyLater = (server) => {
      for (const command of ['LOGIN', 'AUTHENTICATE PLAIN']) {
        const original = server.getCommandHandler(command);
        busy(command)(server);
        const refuse = server.getCommandHandler(command);
        server.setCommandHandler(command, (...args) => (logins++ ? refuse : original)(...args));
      }
    };
    await withServers({ plugins: [busyLater], settings: { SMTP_SAVE_SENT: 'true' } }, async ({ mcp, smtp }) => {
      const res = await call(mcp, 'send_email', { to: 'ann@x.com', body: 'b', reply_to_uid: 1 });
      assert.equal(res.sent, true, res.error);
      assert.equal(smtp.received.length, 1);
      assert.equal(res.sent_copy, `failed: The mail server asks to wait before the next login ${SAID}`);
      assert.ok(!JSON.stringify(res).includes('try again'), JSON.stringify(res));
    });
  });

  it('a folder that could not be opened for it is not said to be refused, nor its name wrong', async () => {
    const { mailboxOpen } = ImapFlow.prototype;
    const patch = mock.method(ImapFlow.prototype, 'mailboxOpen', function (path, options) {
      if (path !== archive) return mailboxOpen.call(this, path, options);
      return Promise.reject(Object.assign(new Error('asks to wait'), { code: 'ETHROTTLE', responseStatus: 'BAD' }));
    });
    try {
      await withServers({}, async ({ mcp }) => {
        assert.equal((await call(mcp, 'list_emails', { folder: archive })).error, 'Error: asks to wait');
      });
    } finally {
      patch.mock.restore();
    }
  });
});
