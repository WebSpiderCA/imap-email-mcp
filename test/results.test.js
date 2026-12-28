// What a result says when an email names thousands of people or files, when a draft has no sender, and when the mail
// server asks to wait.
import { ImapFlow } from 'imapflow';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { nameRefusals } from '../server.js';
import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { appendRaw, inspect, LAYOUTS, mime, startImap, startSmtp } from './support/mocks.js';

const { archive, drafts } = LAYOUTS.gmail;

/** Runs `test` with a client on a new mock IMAP server, an SMTP server, and `settings`; closes all of them after it. */
async function withServers({ layout = 'gmail', plugins = [], settings = {} }, test) {
  const imap = await startImap(layout, plugins);
  const smtp = await startSmtp();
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

const NEW_DRAFT = { to: 'a@example.com', subject: 'plan', body: 'x' };

describe('an email with thousands of people or files', () => {
  const MANY = Array.from({ length: 3000 }, (_, i) => `person${i}@example.com`);

  it("the results of a draft and a send say how many more there are, and leave no one out of the draft", async () => {
    await withServers({}, async ({ mcp, port, smtp }) => {
      const uid = await put(port, drafts, `From: me@example.com\r\nTo: ${MANY.join(',\r\n ')}\r\nSubject: many\r\n\r\nx\r\n`, ['\\Draft']);
      const res = await call(mcp, 'update_draft', { uid, subject: 'many 2' });
      assert.match(res.to ?? '', /^person0@example\.com, .* \+2900$/, res.error);
      const saved = (await inspect(port, drafts)).find((m) => m.uid === res.new_uid);
      assert.equal(saved.parsed.to.value.length, MANY.length);
      const sent = await call(mcp, 'send_email', { to: MANY.join(', '), subject: 's', body: 'x' });
      assert.deepEqual([sent.accepted.length, sent.accepted_not_listed, sent.rejected], [100, 2900, []], sent.error);
      assert.equal(smtp.received[0].envelope.rcptTo.length, MANY.length);
      assert.ok(JSON.stringify([res, sent]).length < 12_000);
      const few = await call(mcp, 'send_email', NEW_DRAFT);
      assert.deepEqual(few.accepted, ['a@example.com']);
      assert.ok(!('accepted_not_listed' in few));
    });
  });

  it("a sender's very long file name is shortened in the result, and the end that says its type stays", async () => {
    await withServers({}, async ({ mcp, port }) => {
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
      assert.ok(JSON.stringify(res).length < 60_000);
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
});

describe('update_draft on a draft without a sender', () => {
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
      const one = await call(mcp, 'mark_email', { uid: 1, seen: true, flagged: false });
      assert.deepEqual([one.not_updated, one.reason], [[1], asks], one.error);
    });
  });

  it('a change that imapflow gives as refused: nothing was changed, and the result says to try again', async () => {
    await withServers({ plugins: [busy('UID STORE')] }, async ({ mcp, port }) => {
      const res = await call(mcp, 'mark_email', { uid: 1, seen: true, flagged: false });
      assert.deepEqual([res.not_updated, res.reason], [[1], `${ASKS}: try again in a few minutes`], res.error);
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
        assert.equal((await inspect(port, 'INBOX')).length, was);
        assert.equal((await inspect(port, target)).length, 0);
      });
    }
  });

  it('a search', async () => {
    await withServers({ plugins: [busy('UID SEARCH')] }, async ({ mcp }) => {
      const { error } = await call(mcp, 'search_emails', { subject: 'x' });
      assert.equal(error, `Error: ${ASKS}: try again in a few minutes`);
    });
  });

  it('after a send there is no advice to try again, which could send it twice, and the answer comes soon', async () => {
    const settings = { IMAP_CONNECTION_TIMEOUT: '1000' };
    for (const command of ['APPEND']) {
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
    });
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
