// The organise group: mark_email and move_email (one UID and bulk) and delete_email, on servers that refuse part of it.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { call, connectMcp, envFor, escapeRegExp } from './support/mcp.js';
import { hoodiecrow, inspect, LAYOUTS, MUTATING_COMMANDS, recordCommands, refuse, startImap } from './support/mocks.js';
import { parseUidTarget } from '../server.js';

/** Each of the recorded mutating commands `sent` names exactly one UID, and that UID is in `allowed`. */
function assertOneUidPerCommand(sent, allowed) {
  assert.ok(sent.length, 'some command was recorded');
  for (const line of sent) {
    // The tools always send the UID form ({ uid: true }); a bare STORE/MOVE/COPY/EXPUNGE is a failure here
    const m = /^\S+ UID (?:STORE|MOVE|COPY|EXPUNGE) (\S+)/i.exec(line);
    assert.ok(m, `recognised: ${line}`);
    assert.match(m[1], /^\d+$/, `one UID, no set or range: ${line}`);
    assert.ok(allowed.includes(Number(m[1])), `UID ${m[1]} was listed: ${line}`);
  }
}

/** A plugin that does `command`, then drops the connection instead of answering. */
const doThenDrop = (command) => (server) => {
  const original = server.getCommandHandler(command);
  server.setCommandHandler(command, (connection, parsed, data, callback) => {
    connection.send = () => connection.socket.destroy();
    return original(connection, parsed, data, callback);
  });
};

/** A plugin that does and answers `command`, then drops the connection: the next command finds it gone. */
const dropAfter = (command, when = () => true) => (server) => {
  const original = server.getCommandHandler(command);
  server.setCommandHandler(command, (connection, parsed, data, callback) =>
    original(connection, parsed, data, (...args) => {
      callback(...args);
      if (when(String(data))) connection.socket.end();
    })
  );
};

/** A plugin that refuses UID EXPUNGE, and drops the connection at the next UID FETCH, which asks what is left. */
const refuseThenDrop = (server) => {
  let isRefused = false;
  server.setCommandHandler('UID EXPUNGE', (connection, parsed, data, callback) => {
    isRefused = true;
    connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'No' }] }, 'UID EXPUNGE', parsed, data);
    return callback();
  });
  const original = server.getCommandHandler('UID FETCH');
  server.setCommandHandler('UID FETCH', (connection, parsed, data, callback) => {
    if (!isRefused) return original(connection, parsed, data, callback);
    connection.socket.destroy();
    return callback();
  });
};

/** The error for a move that the lost connection cut short. */
const lostWhileMoving = (uid, folder) =>
  `The connection was lost while moving UID ${uid} to "${folder}" (its state is unknown: check both folders before retrying)`;

// With one uid a connection lost here was "nothing changed", or only "Connection not available" (2.3.2).
describe('one uid, and a connection lost after the server did it: its state is unknown', () => {
  for (const [layout, command] of [
    ['gmail', 'UID MOVE'],
    ['plain', 'UID COPY'],
  ]) {
    for (const [tool, args, folder] of [
      ['move_email', { uid: 5, target_folder: LAYOUTS[layout].archive }, 'archive'],
      ['delete_email', { uid: 5 }, 'trash'],
    ]) {
      it(`${tool}, ${command}`, async () => {
        const imap = await startImap(layout, [doThenDrop(command)]);
        const { port } = imap.address();
        const mcp = await connectMcp(envFor(port));
        const target = LAYOUTS[layout][folder];
        try {
          assert.equal((await call(mcp, tool, args)).error, `Error: ${lostWhileMoving(5, target)}`);
          assert.equal((await inspect(port, target)).length, 1, 'the email is there');
        } finally {
          await mcp.close();
          await new Promise((resolve) => imap.close(resolve));
        }
      });
    }
  }

  it('delete_email with permanent, the connection gone before the first change', async () => {
    const imap = await startImap('gmail', [dropAfter('UID SEARCH')]);
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: 'true' }));
    try {
      const { error } = await call(mcp, 'delete_email', { uid: 5, permanent: true });
      assert.equal(
        error,
        'Error: The connection was lost while deleting UID 5 for good (its state is unknown: check "INBOX" before retrying)'
      );
      assert.ok((await inspect(port, 'INBOX')).some((m) => m.uid === 5), 'nothing was deleted');
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });

  // Once the copy exists, a retry would make a second one: the result says so, and never that the server refused.
  const MAY_BE_LEFT =
    'may still be in the source folder: copied, but the connection was lost while the original was being removed (do not retry)';
  const target = LAYOUTS.plain.archive;
  for (const [what, plugins, gone] of [
    ['the original is expunged', ['UIDPLUS', doThenDrop('UID EXPUNGE')], true],
    ['the original is flagged, with UIDPLUS', ['UIDPLUS', doThenDrop('UID STORE')], false],
    ['the original is flagged, without UIDPLUS', [doThenDrop('UID STORE')], false],
    ['the copy is made', [dropAfter('UID COPY')], false],
  ]) {
    it(`a connection lost as ${what}: partial, for one uid and, in a move, for a list`, async () => {
      for (const [tool, args, folder] of [
        ['move_email', { target_folder: target }, target],
        ['delete_email', {}, LAYOUTS.plain.trash],
      ]) {
        for (const isList of tool === 'move_email' ? [false, true] : [false]) {
          const imap = await startImap('plain', plugins);
          const { port } = imap.address();
          const mcp = await connectMcp(envFor(port));
          try {
            const res = await call(mcp, tool, { ...(isList ? { uids: [5, 7] } : { uid: 5 }), ...args });
            assert.ok(!res.error, res.error);
            assert.equal(res.partial, true);
            assert.equal(isList ? res.source_message[5] : res.source_message, MAY_BE_LEFT);
            if (isList) assert.deepEqual([res.moved, res.partial_uids, res.not_attempted, res.failed], [[], [5], [7], undefined]);
            else assert.equal(res.moved ?? res.deleted, false);
            assert.deepEqual((await inspect(port, folder)).map((m) => m.parsed.subject), ['Message 5'], 'one copy');
            assert.equal(!(await inspect(port, 'INBOX')).some((m) => m.uid === 5), gone);
          } finally {
            await mcp.close();
            await new Promise((resolve) => imap.close(resolve));
          }
        }
      }
    });
  }

  it('a connection lost as what is left after a refused expunge is looked up: the flag that the server set is known', async () => {
    const imap = await startImap('plain', ['UIDPLUS', refuseThenDrop]);
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port));
    try {
      const res = await call(mcp, 'move_email', { uid: 5, target_folder: target });
      assert.equal(res.moved, true, res.error);
      assert.equal(
        res.source_message,
        'flagged \\Deleted in the source folder, not removed (the server said "No") (your mail client will purge it)'
      );
      assert.ok((await inspect(port, 'INBOX')).find((m) => m.uid === 5)?.flags.includes('\\Deleted'), 'it is flagged');
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });

  it('delete_email with permanent on a server with UIDPLUS', async () => {
    const imap = await startImap('gmail', [doThenDrop('UID EXPUNGE')]);
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: 'true' }));
    try {
      const { error } = await call(mcp, 'delete_email', { uid: 5, permanent: true });
      assert.equal(
        error,
        'Error: The connection was lost while deleting UID 5 for good (its state is unknown: check "INBOX" before retrying)'
      );
      assert.ok(!(await inspect(port, 'INBOX')).some((m) => m.uid === 5), 'it is gone');
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

// Gmail's EXPUNGE takes a label off and leaves the message in All Mail; only Trash really deletes (seen on a real mailbox).
describe('delete_email permanent=true on Gmail goes by way of Trash (B100)', () => {
  const TRASH = LAYOUTS.gmail.trash;
  /** Runs `test` against a new Gmail mock, with the mutating commands and SELECTs that it was sent. */
  const onGmail = async (test, plugins = []) => {
    const commands = [];
    const imap = await startImap('gmail', [
      'X-GM-EXT-1',
      ...plugins,
      recordCommands(['SELECT', ...MUTATING_COMMANDS], commands),
    ]);
    const { port } = imap.address();
    const mcp = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: 'true' }));
    try {
      await test(mcp, port, commands);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  };
  const subjects = async (port, folder) => (await inspect(port, folder)).map((m) => m.parsed.subject);

  it('moves the one email to Trash, then expunges it there by its new UID; every other email stays', async () => {
    await onGmail(async (mcp, port, commands) => {
      const before = await subjects(port, 'INBOX');
      assert.equal((await call(mcp, 'delete_email', { uid: 3 })).deleted, true);
      const from = commands.length;
      const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
      assert.deepEqual(res, { deleted: true, permanent: true, uid: 5, folder: 'INBOX' });
      assert.deepEqual(
        await subjects(port, 'INBOX'),
        before.filter((subject) => subject !== 'Message 3' && subject !== 'Message 5')
      );
      assert.deepEqual(await subjects(port, TRASH), ['Message 3'], 'the one that was in Trash stays');
      const sent = commands.slice(from).filter((line) => !/ SELECT /i.test(line));
      assertOneUidPerCommand(sent, [5, 2]);
      assert.match(sent.at(-1) ?? '', /UID EXPUNGE 2$/i);
      assert.ok(!sent.some((line) => /(STORE|EXPUNGE) 5\b/i.test(line)), 'nothing is expunged in the folder itself');
    });
  });

  it('an email in Trash is expunged there, and not moved', async () => {
    await onGmail(async (mcp, port, commands) => {
      await call(mcp, 'delete_email', { uid: 3 });
      const from = commands.length;
      const res = await call(mcp, 'delete_email', { uid: 1, folder: TRASH, permanent: true });
      assert.deepEqual(res, { deleted: true, permanent: true, uid: 1, folder: TRASH });
      assert.deepEqual(await subjects(port, TRASH), []);
      assert.ok(!commands.slice(from).some((line) => /MOVE|COPY/i.test(line)));
    });
  });

  it('when Gmail refuses to remove it from Trash, the result says that it is there', async () => {
    await onGmail(
      async (mcp, port) => {
        const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.deepEqual([res.deleted, res.partial, res.uid, res.folder], [false, true, 5, 'INBOX']);
        assert.equal(
          res.source_message,
          `moved to "${TRASH}" as UID 1, but not removed there (the server said "No") (do not retry)`
        );
        assert.deepEqual(await subjects(port, TRASH), ['Message 5']);
      },
      [refuse('UID EXPUNGE')]
    );
  });

  /** A plugin that changes the UIDs that a MOVE says it gave (COPYUID). */
  const newUids = (change) => (server) => {
    const move = server.getCommandHandler('UID MOVE');
    server.setCommandHandler('UID MOVE', (connection, parsed, data, callback) => {
      const { send } = connection;
      connection.send = (response, description, command, text, ...extra) => {
        if (description === 'UID MOVE COPYUID') {
          const copied = extra[0];
          extra[0] = { ...copied, ...change(copied) };
        }
        send.call(connection, response, description, command, text, ...extra);
      };
      return move(connection, parsed, data, () => {
        connection.send = send;
        callback();
      });
    });
  };

  for (const [what, change] of [
    ["another email's", () => ({ targetUids: [1] })],
    ['one that no email has', () => ({ targetUids: [99] })],
    ['none', () => ({ sourceUids: [], targetUids: [] })],
  ]) {
    it(`the new UID is ${what}: nothing is deleted for good, and the result says that it is in Trash`, async () => {
      let isWrong = false;
      await onGmail(
        async (mcp, port, commands) => {
          await call(mcp, 'delete_email', { uid: 3 });
          isWrong = true;
          const from = commands.length;
          const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
          assert.deepEqual([res.deleted, res.partial], [false, true]);
          assert.equal(
            res.source_message,
            `moved to "${TRASH}", but not removed there: its UID there isn't certain (do not retry)`
          );
          assert.deepEqual(await subjects(port, TRASH), ['Message 3', 'Message 5'], 'both are still in Trash');
          assert.ok(!commands.slice(from).some((line) => /STORE|EXPUNGE/i.test(line)));
        },
        [newUids((copied) => (isWrong ? change() : copied))]
      );
    });
  }

  it('Gmail gives no ID: refused, and nothing changes', async () => {
    const noId = (server) => {
      const fetch = server.getCommandHandler('UID FETCH');
      server.setCommandHandler('UID FETCH', (connection, parsed, data, callback) => {
        const [set, items] = parsed.attributes;
        const attributes = [set, items.filter((item) => item.value !== 'X-GM-MSGID')];
        return fetch(connection, { ...parsed, attributes }, data, callback);
      });
    };
    await onGmail(
      async (mcp, port, commands) => {
        const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.match(res.error, /^Error: Gmail didn't give the ID of UID 5, .*Nothing was changed\.$/);
        assert.deepEqual(
          commands.filter((line) => !/ SELECT /i.test(line)),
          []
        );
      },
      [noId]
    );
  });

  const dropExpunge = doThenDrop('UID EXPUNGE');

  it('a connection lost while it is moved to Trash is an error that says its state is unknown', async () => {
    await onGmail(
      async (mcp, port) => {
        const { error } = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.equal(error, `Error: ${lostWhileMoving(5, TRASH)}`);
        assert.deepEqual(await subjects(port, TRASH), ['Message 5'], 'it was moved');
      },
      [doThenDrop('UID MOVE')]
    );
  });

  it('Trash that cannot be opened after the move: the result says that the email is there', async () => {
    await onGmail(
      async (mcp, port) => {
        const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.deepEqual([res.deleted, res.partial], [false, true]);
        assert.match(res.source_message, new RegExp(`^moved to "${escapeRegExp(TRASH)}" as UID 1, but not removed there`));
        assert.deepEqual(await subjects(port, TRASH), ['Message 5']);
      },
      [refuse('SELECT', (data) => data.includes('Trash'))]
    );
  });

  it('a connection lost while it is removed from Trash is an error that says where it may be', async () => {
    await onGmail(
      async (mcp) => {
        const { error } = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.equal(
          error,
          `Error: The connection was lost while deleting UID 5 for good: it was moved to "${TRASH}" as UID 1, and may still be there`
        );
      },
      [dropExpunge]
    );
  });

  it('a refused MOVE: the copy in Trash is removed once the original is gone', async () => {
    await onGmail(
      async (mcp, port, commands) => {
        const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.deepEqual(res, { deleted: true, permanent: true, uid: 5, folder: 'INBOX' });
        assert.ok(commands.some((line) => /UID COPY 5 .*Trash/i.test(line)), 'it went by way of Trash');
        assert.match(commands.at(-1), /UID EXPUNGE 1$/i, 'the copy is what is removed last');
        assert.deepEqual(await subjects(port, TRASH), []);
        assert.ok(!(await subjects(port, 'INBOX')).includes('Message 5'));
      },
      [refuse('UID MOVE')]
    );
  });

  it('a refused MOVE, and a connection lost while the original is removed: not said to be still there', async () => {
    await onGmail(
      async (mcp, port) => {
        const { error } = await call(mcp, 'delete_email', { uid: 5, permanent: true });
        assert.equal(
          error,
          `Error: The connection was lost while deleting UID 5 for good: it was copied to "${TRASH}", and may still be in "INBOX" too`
        );
        assert.deepEqual(await subjects(port, TRASH), ['Message 5']);
      },
      [refuse('UID MOVE'), dropExpunge]
    );
  });

  it("a label that is only named Trash isn't Gmail's own: refused, and nothing changes", async () => {
    const storage = LAYOUTS.gmail.storage();
    storage[''].folders['[Gmail]'].folders.Trash = {};
    const commands = [];
    const imap = hoodiecrow({
      storage,
      plugins: [...LAYOUTS.gmail.plugins, 'X-GM-EXT-1', recordCommands(MUTATING_COMMANDS, commands)],
    });
    await new Promise((resolve) => imap.listen(0, '127.0.0.1', resolve));
    const mcp = await connectMcp(envFor(imap.address().port, { ALLOW_PERMANENT_DELETE: 'true' }));
    try {
      const res = await call(mcp, 'delete_email', { uid: 5, permanent: true });
      assert.match(String(res.error), /Gmail deletes for good only from its Trash.*Nothing was changed/);
      assert.deepEqual(commands, []);
    } finally {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    }
  });
});

it('parseUidTarget refuses a list with a hole: every place in it is checked, not only those set', () => {
  const sparse = [3];
  sparse[2] = 5;
  assert.throws(() => parseUidTarget({ uids: sparse }), /^InputError: uids\[1\] must be a single positive integer UID/);
  assert.throws(
    () => parseUidTarget({ uids: new Array(2) }),
    /^InputError: uids\[0\] must be a single positive integer UID/
  );
  assert.deepEqual(parseUidTarget({ uids: [3, '5', 3] }), { uids: [3, 5] });
});
