// The organise group: mark_email, move_email and delete_email, one UID and bulk, on servers that refuse part of it.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { assertQuotesValue, call, connectMcp, envFor, escapeRegExp } from './support/mcp.js';
import { hoodiecrow, inbox, inspect, LAYOUTS, MUTATING_COMMANDS, recordCommands, refuse, startImap } from './support/mocks.js';
import { parseUidTarget } from '../src/lib/validation.js';
/** What a bulk result says of one UID, in its source_message or its failed. */
const textFor = (texts, uid) => texts[uid];

/** The message with a UID, one the mailbox has. */
const byUid = (messages, uid) => messages.find((m) => m.uid === uid);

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

for (const layout of Object.keys(LAYOUTS)) {
  describe(`${layout} layout: bulk mark and move (B7)`, () => {
    const L = LAYOUTS[layout];
    let imap;
    let port;
    let mcp;
    // Every mutating command the server receives, as sent: proves each names one UID
    const mutations = [];
    // Every SEARCH the server receives: the bulk form's existence check is one command for the whole list
    const searches = [];
    before(async () => {
      imap = await startImap(layout, [recordCommands(MUTATING_COMMANDS, mutations), recordCommands(['UID SEARCH', 'SEARCH'], searches)]);
      port = imap.address().port;
      mcp = await connectMcp(envFor(port));
    });
    after(async () => {
      await mcp.close();
      await new Promise((resolve) => imap.close(resolve));
    });
    const flagsOf = async (folder) => Object.fromEntries((await inspect(port, folder)).map((m) => [m.uid, m.flags.sort()]));
    /** Each mutating command recorded since `from` names exactly one UID, and that UID is in `allowed`. */
    const assertOneUidEach = (from, allowed) => assertOneUidPerCommand(mutations.slice(from), allowed);

    it('marks 5 listed UIDs in one call: 2 missing are not_found, the rest updated, neighbours untouched', async () => {
      const before = await flagsOf('INBOX');
      const from = mutations.length;
      const res = await call(mcp, 'mark_email', { uids: [3, 998, 5, 7, 999], seen: true, flagged: true });
      assert.ok(!res.error, res.error);
      assert.deepEqual(res, {
        updated: [3, 5, 7],
        not_found: [998, 999],
        folder: 'INBOX',
        flags_added: ['\\Seen', '\\Flagged'],
        flags_removed: [],
      });
      const after = await flagsOf('INBOX');
      for (const uid of [3, 5, 7]) assert.deepEqual(after[uid], ['\\Flagged', '\\Seen'], `UID ${uid}`);
      for (const uid of Object.keys(before).filter((u) => ![3, 5, 7].includes(Number(u)))) {
        assert.deepEqual(after[uid], before[uid], `UID ${uid} keeps its flags`);
      }
      assertOneUidEach(from, [3, 5, 7]);
      const cleared = await call(mcp, 'mark_email', { uids: [3, 5], seen: false, flagged: false });
      assert.deepEqual([cleared.updated, cleared.flags_added, cleared.flags_removed], [[3, 5], [], ['\\Seen', '\\Flagged']]);
      const again = await flagsOf('INBOX');
      assert.deepEqual([again[3], again[5], again[7]], [[], [], ['\\Flagged', '\\Seen']]);
    });

    it('duplicates collapse, in the order first given', async () => {
      const from = mutations.length;
      const res = await call(mcp, 'mark_email', { uids: [10, '9', 10, 9, ' 10 '], flagged: true });
      assert.deepEqual([res.updated, res.not_found], [[10, 9], []]);
      assert.equal(mutations.length - from, 2, 'one STORE per message');
      assertOneUidEach(from, [9, 10]);
    });

    it('validates uid/uids and every entry before touching anything', async () => {
      const before = await flagsOf('INBOX');
      const from = mutations.length;
      const many = Array.from({ length: 201 }, (_, i) => i + 1);
      // Strings, 0 and lists over 200 break the schema (items: integer, minimum: 1; maxItems: 200): only a client that
      // skips schema validation, like this one, sends them, and the server must still refuse them
      const cases = [
        [{ uid: 3, uids: [5] }, /Give uid or uids, not both/],
        [{}, /Give uid \(one message\) or uids/],
        [{ uids: many }, /uids must have 1 to 200 entries \(got 201\)/],
        // counted as given: 201 entries are refused even though they are 200 UIDs once the duplicate is dropped
        [{ uids: [...many.slice(0, 200), 1] }, /uids must have 1 to 200 entries \(got 201\)/],
        [{ uids: [] }, /uids must have 1 to 200 entries \(got 0\)/],
        [{ uids: '1:*' }, /uids must be a list of UIDs/],
        [{ uids: [3, '1:*'] }, /uids\[1\] must be a single positive integer UID \(got "1:\*"\)/],
        [{ uids: [3, 5, '1,2'] }, /uids\[2\] must be a single positive integer UID/],
        [{ uids: ['*'] }, /uids\[0\] must be a single positive integer UID/],
        [{ uids: [3, 0] }, /uids\[1\] must be a single positive integer UID/],
        [{ uids: [998, 999] }, /None of the listed UIDs is in "INBOX" \(998, 999\)/],
      ];
      for (const [args, error] of cases) {
        assert.match((await call(mcp, 'mark_email', { ...args, seen: true })).error ?? '', error, `mark_email ${JSON.stringify(args).slice(0, 60)}`);
        assert.match(
          (await call(mcp, 'move_email', { ...args, target_folder: L.archive })).error ?? '',
          error,
          `move_email ${JSON.stringify(args).slice(0, 60)}`
        );
      }
      assert.equal(mutations.length, from, 'no STORE, MOVE, COPY or EXPUNGE was sent');
      assert.deepEqual(await flagsOf('INBOX'), before, 'nothing changed');
      const searchesFrom = searches.length;
      const ok200 = await call(mcp, 'mark_email', { uids: [...many.slice(0, 199), 3], seen: true });
      assert.ok(!ok200.error, ok200.error);
      assert.equal(searches.length - searchesFrom, 1, 'one UID SEARCH checks all 200');
      assert.deepEqual(ok200.not_found, many.slice(31, 199), '200 entries are allowed; UIDs 32 to 199 are missing');
    });

    it('moves 5 listed UIDs; the target holds them and nothing else moved', async () => {
      const inboxBefore = await inspect(port, 'INBOX');
      const from = mutations.length;
      const res = await call(mcp, 'move_email', { uids: [13, 15, 17, 19, 21], target_folder: L.archive });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.moved, res.not_found, res.partial, res.failed], [[13, 15, 17, 19, 21], [], undefined, undefined]);
      assert.deepEqual([res.from, res.to], ['INBOX', L.archive]);
      const archive = await inspect(port, L.archive);
      assert.deepEqual(
        archive.map((m) => m.parsed.subject).sort(),
        ['Message 13', 'Message 15', 'Message 17', 'Message 19', 'Message 21']
      );
      const inbox = await inspect(port, 'INBOX');
      if (layout === 'gmail') {
        assert.deepEqual(Object.values(res.source_message), Array(5).fill('removed'));
        assert.deepEqual(Object.keys(res.new_uids).map(Number), [13, 15, 17, 19, 21]);
        for (const [old, fresh] of Object.entries(res.new_uids)) {
          assert.equal(archive.find((m) => m.uid === fresh)?.parsed.subject, `Message ${old}`, `new_uids[${old}]`);
        }
        assert.equal(inbox.length, inboxBefore.length - 5);
        assert.ok(!inbox.some((m) => [13, 15, 17, 19, 21].includes(m.uid)));
      } else {
        assert.equal(res.new_uids, null, 'no COPYUID without UIDPLUS');
        assert.deepEqual(Object.keys(res.source_message).map(Number), [13, 15, 17, 19, 21]);
        for (const message of Object.values(res.source_message)) assert.match(message, /^flagged \\Deleted in the source folder/);
        assert.equal(inbox.length, inboxBefore.length, 'nothing expunged');
        for (const uid of [13, 15, 17, 19, 21]) assert.ok(inbox.find((m) => m.uid === uid).flags.includes('\\Deleted'));
      }
      for (const m of inbox.filter((msg) => ![13, 15, 17, 19, 21].includes(msg.uid))) {
        const was = inboxBefore.find((b) => b.uid === m.uid);
        assert.deepEqual(m.flags.sort(), was.flags.sort(), `UID ${m.uid} keeps its flags`);
      }
      assert.ok(inbox.some((m) => m.parsed.subject === 'pending purge'), 'the other \\Deleted message survives');
      assertOneUidEach(from, [13, 15, 17, 19, 21]);
    });

    it('a bulk move skips UIDs that are not in the folder', async () => {
      const res = await call(mcp, 'move_email', { uids: [23, 13, 25], target_folder: L.archive });
      assert.ok(!res.error, res.error);
      // On gmail 13 is gone; on plain it is still there, flagged \Deleted, and is copied again as one UID would be
      assert.deepEqual(res.moved, layout === 'gmail' ? [23, 25] : [23, 13, 25]);
      assert.deepEqual(res.not_found, layout === 'gmail' ? [13] : []);
    });

    it('the schemas and descriptions state the bulk form', async () => {
      const { tools } = await mcp.listTools();
      const tool = (name) => tools.find((t) => t.name === name);
      for (const name of ['mark_email', 'move_email']) {
        const { properties, required = [] } = tool(name).inputSchema;
        assert.deepEqual([properties.uids.type, properties.uids.items, properties.uids.minItems, properties.uids.maxItems], ['array', { type: 'integer', minimum: 1 }, 1, 200], name);
        assert.ok(!required.includes('uid'), `${name}: uid is optional now`);
        assert.match(tool(name).description, /one email \(uid\), or many \(uids\)/, name);
      }
      assert.deepEqual(tool('move_email').inputSchema.required, ['target_folder']);
      assert.match(tool('move_email').description, /partial: true there means the UIDs in partial_uids were copied but are, or may be, still in the source folder: do not retry those/);
      assert.match(tool('move_email').description, /not_attempted lists the UIDs left untouched because the connection was lost/);
      assert.match(tool('move_email').description, /"its state is unknown" where the connection was lost during it \("The connection was lost while moving UID <uid> to "<folder>" \(its state is unknown: check both folders before retrying\)": it may have been copied or moved\)/);
      assert.doesNotMatch(tool('move_email').description, /failed gives the reason for each UID the server refused \(nothing changed/);
      assert.match(tool('mark_email').description, /not_updated \(the server refused a change for those or asked to wait, or the connection was lost during it; the other change may have been made; marking them again is safe\), reason \(the server's words for the first refusal that had any, or that it asks to wait: then mark the rest again in a few minutes\) and not_attempted/);
      assert.match(tool('mark_email').description, /flags_added and flags_removed are the changes asked for, made on the updated UIDs/);
    });

    it('the single uid form returns what it returned before', async () => {
      const marked = await call(mcp, 'mark_email', { uid: 27, flagged: true });
      assert.deepEqual(Object.keys(marked), ['uid', 'folder', 'flags']);
      const moved = await call(mcp, 'move_email', { uid: 27, target_folder: L.archive });
      assert.deepEqual(Object.keys(moved), ['moved', 'uid', 'from', 'to', 'new_uid', 'source_message']);
      assert.equal(moved.moved, true);
    });
  });

  describe(`${layout} layout: bulk delete to Trash (B13, D20)`, () => {
    const L = LAYOUTS[layout];
    let imap;
    let port;
    let mcp;
    let permanentMcp;
    // Every mutating command the server receives, as sent: proves each names one UID and that refusals send none
    const mutations = [];
    before(async () => {
      imap = await startImap(layout, [recordCommands(MUTATING_COMMANDS, mutations)]);
      port = imap.address().port;
      mcp = await connectMcp(envFor(port));
      permanentMcp = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: 'true' }));
    });
    after(async () => {
      await mcp.close();
      await permanentMcp.close();
      await new Promise((resolve) => imap.close(resolve));
    });
    /** Every message of INBOX and Trash as [uid, flags], to show a refused call changed nothing. */
    const snapshot = async () => {
      const of = async (folder) => (await inspect(port, folder)).map((m) => [m.uid, m.flags.sort()]);
      return { inbox: await of('INBOX'), trash: await of(L.trash) };
    };

    it('moves 5 listed UIDs to Trash: 2 missing are not_found, the neighbours keep their folder', async () => {
      const inboxBefore = await inspect(port, 'INBOX');
      const from = mutations.length;
      const res = await call(mcp, 'delete_email', { uids: [3, 998, 5, 7, 999] });
      assert.ok(!res.error, res.error);
      assert.deepEqual(Object.keys(res), ['moved', 'not_found', 'from', 'deleted_to', 'new_uids', 'source_message']);
      assert.deepEqual([res.moved, res.not_found, res.from, res.deleted_to], [[3, 5, 7], [998, 999], 'INBOX', L.trash]);
      const trash = await inspect(port, L.trash);
      assert.deepEqual(trash.map((m) => m.parsed.subject).sort(), ['Message 3', 'Message 5', 'Message 7']);
      const inbox = await inspect(port, 'INBOX');
      if (layout === 'gmail') {
        assert.deepEqual(res.source_message, { 3: 'removed', 5: 'removed', 7: 'removed' });
        assert.deepEqual(Object.keys(res.new_uids).map(Number), [3, 5, 7]);
        for (const [old, fresh] of Object.entries(res.new_uids)) {
          assert.equal(trash.find((m) => m.uid === fresh)?.parsed.subject, `Message ${old}`, `new_uids[${old}]`);
        }
        assert.equal(inbox.length, inboxBefore.length - 3);
        assert.ok(!inbox.some((m) => [3, 5, 7].includes(m.uid)));
      } else {
        assert.equal(res.new_uids, null, 'no COPYUID without UIDPLUS');
        assert.deepEqual(Object.keys(res.source_message).map(Number), [3, 5, 7]);
        for (const message of Object.values(res.source_message)) assert.match(message, /^flagged \\Deleted in the source folder/);
        assert.equal(inbox.length, inboxBefore.length, 'nothing expunged');
        for (const uid of [3, 5, 7]) assert.ok(inbox.find((m) => m.uid === uid).flags.includes('\\Deleted'), `UID ${uid}`);
        assert.ok(!mutations.slice(from).some((line) => /EXPUNGE/i.test(line)), 'no EXPUNGE without UIDPLUS');
      }
      for (const m of inbox.filter((msg) => ![3, 5, 7].includes(msg.uid))) {
        const was = inboxBefore.find((b) => b.uid === m.uid);
        assert.deepEqual(m.flags.sort(), was.flags.sort(), `UID ${m.uid} keeps its folder and flags`);
      }
      assert.ok(inbox.some((m) => m.parsed.subject === 'pending purge'), 'the other \\Deleted message survives');
      assertOneUidPerCommand(mutations.slice(from), [3, 5, 7]);
    });

    it('permanent: true with uids is refused, with ALLOW_PERMANENT_DELETE or without, and nothing changes', async () => {
      const before = await snapshot();
      const from = mutations.length;
      const refusal = 'Error: uids are never deleted for good: permanent deletion takes one uid at a time (without permanent, uids are moved to Trash)';
      for (const [name, client] of [['default', mcp], ['ALLOW_PERMANENT_DELETE', permanentMcp]]) {
        for (const args of [{ uids: [9, 11], permanent: true }, { uids: [9], permanent: true }, { uids: [9], permanent: true, folder: L.trash }]) {
          assert.equal((await call(client, 'delete_email', args)).error, refusal, `${name}: ${JSON.stringify(args)}`);
        }
      }
      assert.equal(mutations.length, from, 'no STORE, MOVE, COPY or EXPUNGE was sent');
      assert.deepEqual(await snapshot(), before, 'nothing changed');
    });

    it('uids in the Trash folder itself are refused for the whole call: nothing is expunged', async () => {
      const trashUids = (await inspect(port, L.trash)).map((m) => m.uid);
      assert.equal(trashUids.length, 3, 'the three deleted above');
      const before = await snapshot();
      const from = mutations.length;
      // The same refusal with ALLOW_PERMANENT_DELETE: it names no permanent delete to loop over instead (R2.2, DG6)
      const already = `Error: These emails are already in Trash ("${L.trash}"); a delete with uids never deletes for good.`;
      assert.equal((await call(mcp, 'delete_email', { uids: trashUids, folder: L.trash })).error, already);
      for (const uids of [trashUids, [trashUids[0]], [...trashUids, 998]]) {
        assert.equal((await call(permanentMcp, 'delete_email', { uids, folder: L.trash })).error, already, JSON.stringify(uids));
      }
      assert.equal(mutations.length, from, 'no STORE, MOVE, COPY or EXPUNGE was sent');
      assert.deepEqual(await snapshot(), before, 'nothing changed');
    });

    it('validates uid/uids and every entry before touching anything; duplicates count once', async () => {
      const before = await snapshot();
      const from = mutations.length;
      const many = Array.from({ length: 201 }, (_, i) => i + 1);
      // Strings, 0 and lists over 200 break the schema: only a client that skips schema validation, like this one,
      // sends them, and the server must still refuse them
      const cases = [
        [{ uid: 9, uids: [11] }, /^Error: Give uid or uids, not both$/],
        [{}, /^Error: Give uid \(one message\) or uids/],
        [{ uids: many }, /uids must have 1 to 200 entries \(got 201\)/],
        [{ uids: [...many.slice(0, 200), 1] }, /uids must have 1 to 200 entries \(got 201\)/],
        [{ uids: [] }, /uids must have 1 to 200 entries \(got 0\)/],
        [{ uids: '1:*' }, /uids must be a list of UIDs/],
        [{ uids: [9, '1:*'] }, /uids\[1\] must be a single positive integer UID \(got "1:\*"\)/],
        [{ uids: [9, 11, '1,2'] }, /uids\[2\] must be a single positive integer UID/],
        [{ uids: ['*'] }, /uids\[0\] must be a single positive integer UID/],
        [{ uids: [9, 0] }, /uids\[1\] must be a single positive integer UID/],
        [{ uids: [998, 999] }, /None of the listed UIDs is in "INBOX" \(998, 999\)/],
      ];
      for (const [args, error] of cases) {
        assert.match((await call(mcp, 'delete_email', args)).error ?? '', error, JSON.stringify(args).slice(0, 60));
      }
      assert.equal(mutations.length, from, 'no STORE, MOVE, COPY or EXPUNGE was sent');
      assert.deepEqual(await snapshot(), before, 'nothing changed');
      const res = await call(mcp, 'delete_email', { uids: [9, '9', 9, ' 9 '] });
      assert.deepEqual([res.moved, res.not_found], [[9], []]);
      assert.equal(mutations.length - from, layout === 'gmail' ? 1 : 2, 'one MOVE, or one COPY and one STORE');
      assertOneUidPerCommand(mutations.slice(from), [9]);
    });

    it('the schema and description state the bulk form, and that permanent takes one uid', async () => {
      for (const client of [mcp, permanentMcp]) {
        const tool = (await client.listTools()).tools.find((t) => t.name === 'delete_email');
        const { properties, required = [] } = tool.inputSchema;
        assert.deepEqual([properties.uids.type, properties.uids.items, properties.uids.minItems, properties.uids.maxItems], ['array', { type: 'integer', minimum: 1 }, 1, 200]);
        assert.ok(!required.includes('uid'), 'uid is optional now');
        assert.match(tool.description, /^Move one email \(uid\), or many \(uids\), to Trash/);
        assert.match(tool.description, /partial and partial_uids: copied to Trash but are, or may be, still in the folder, do not retry those/);
        assert.match(tool.description, /with deleted_to, the Trash folder, in place of to/);
        assert.match(tool.description, /uids in the Trash folder itself \(by any spelling of its name\) are refused: a delete with uids never deletes for good/);
      }
      const permanent = (await permanentMcp.listTools()).tools.find((t) => t.name === 'delete_email');
      assert.match(permanent.description, /permanent=true takes one uid only: with uids it is refused/);
      assert.match(permanent.inputSchema.properties.permanent.description, /one uid only, not with uids/);
      for (const client of [mcp, permanentMcp]) {
        const { description } = (await client.listTools()).tools.find((t) => t.name === 'delete_email');
        assert.match(description, /For one uid: deleted: true with a source_message of/);
        assert.match(description, /If the result has partial: true, deleted \(one uid\) is false/);
      }
    });

    it('the single uid form returns what it returned before', async () => {
      const res = await call(mcp, 'delete_email', { uid: 21 });
      assert.deepEqual(Object.keys(res), ['deleted', 'permanent', 'uid', 'folder', 'moved_to', 'new_uid', 'source_message']);
      assert.deepEqual([res.deleted, res.permanent, res.uid, res.folder, res.moved_to], [true, false, 21, 'INBOX', L.trash]);
    });

    it('permanent: false with uids is an ordinary bulk delete, from the folder given', async () => {
      const inboxBefore = (await inspect(port, 'INBOX')).filter((m) => [1, 2].includes(m.uid));
      for (const [client, uid] of [[mcp, 1], [permanentMcp, 2]]) {
        const res = await call(client, 'delete_email', { uids: [uid], permanent: false, folder: L.odd });
        assert.ok(!res.error, res.error);
        assert.deepEqual([res.moved, res.from, res.deleted_to, res.permanent], [[uid], L.odd, L.trash, undefined]);
      }
      const subjects = (await inspect(port, L.trash)).map((m) => m.parsed.subject);
      for (const subject of ['bad date', 'tricky name']) assert.ok(subjects.includes(subject), `${subject} is in Trash`);
      const odd = await inspect(port, L.odd);
      for (const uid of [1, 2]) {
        const m = odd.find((msg) => msg.uid === uid);
        assert.ok(layout === 'gmail' ? !m : m.flags.includes('\\Deleted'), `Odd's UID ${uid} moved, or flagged without UIDPLUS`);
      }
      const inbox = (await inspect(port, 'INBOX')).filter((m) => [1, 2].includes(m.uid));
      assert.deepEqual(inbox.map((m) => [m.uid, m.flags.sort()]), inboxBefore.map((m) => [m.uid, m.flags.sort()]), "INBOX's UIDs 1 and 2 untouched");
    });

    it('the Trash refusal comes before the existence check, and a missing Trash folder before both', async () => {
      const from = mutations.length;
      const already = `Error: These emails are already in Trash ("${L.trash}"); a delete with uids never deletes for good.`;
      assert.equal((await call(mcp, 'delete_email', { uids: [998], folder: L.trash })).error, already);
      assert.equal(mutations.length, from, 'no STORE, MOVE, COPY or EXPUNGE was sent');
      const noTrash = hoodiecrow({ storage: { INBOX: inbox() }, plugins: LAYOUTS[layout].plugins });
      await new Promise((resolve) => noTrash.listen(0, '127.0.0.1', resolve));
      const client = await connectMcp(envFor(noTrash.address().port));
      try {
        const before = (await inspect(noTrash.address().port, 'INBOX')).map((m) => [m.uid, m.flags.sort()]);
        for (const uids of [[998], [1, 3]]) {
          assert.match((await call(client, 'delete_email', { uids })).error, /^Error: Could not find the trash folder\. Set IMAP_TRASH_FOLDER/, JSON.stringify(uids));
        }
        assert.deepEqual((await inspect(noTrash.address().port, 'INBOX')).map((m) => [m.uid, m.flags.sort()]), before, 'nothing changed');
      } finally {
        await client.close();
        await new Promise((resolve) => noTrash.close(resolve));
      }
    });
  });
}

// R2.2 (DG1, DG3): a server whose personal namespace is "INBOX." (Courier, a cPanel Dovecot). imapflow adds the prefix
// to a name without it, so "Trash" and "INBOX.Trash" open the same mailbox; a server that ignores case opens "trash"
// (INBOX.trash) and "INBOX.TRASH" too. Every spelling of Trash is refused by delete_email (bulk and single), and move_email's same-folder check sees
// through it, before any command that changes a message; a real folder that differs only in case is still another one.
describe('a namespace-prefixed server: Trash and a move\'s source by any spelling (R2.2, DG1, DG3)', () => {
  const msgs = (tag) => Array.from({ length: 3 }, (_, i) => ({ raw: `Subject: ${tag} ${i + 1}\r\nMessage-ID: <${tag}-${i + 1}@example.com>\r\n\r\nbody\r\n` }));
  for (const plugins of [['NAMESPACE'], ['NAMESPACE', 'UIDPLUS', 'MOVE']]) {
    it(`${plugins.join(', ')}: refused by name with and without the prefix, and in another case`, async () => {
      const storage = {
        INBOX: { messages: msgs('in') },
        'INBOX.': { type: 'personal', separator: '.', folders: { Trash: { messages: msgs('tr') }, Archive: { messages: msgs('ar') }, archive: { messages: msgs('lc') } } },
      };
      const mutations = [];
      const server = hoodiecrow({ storage, plugins: [...plugins, recordCommands(MUTATING_COMMANDS, mutations)] });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;
      // Trash found by its name (INBOX.Trash, as list_folders shows it), and Trash set without the prefix
      const found = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: 'true' }));
      const named = await connectMcp(envFor(port, { IMAP_TRASH_FOLDER: 'Trash' }));
      const subjects = async (folder) => (await inspect(port, folder)).map((m) => `${m.uid} ${m.parsed.subject}${m.flags.includes('\\Deleted') ? ' [D]' : ''}`);
      try {
        const before = { trash: await subjects('INBOX.Trash'), archive: await subjects('INBOX.Archive') };
        for (const [client, trash, folder] of [
          [found, 'INBOX.Trash', 'Trash'],
          [found, 'INBOX.Trash', 'INBOX.TRASH'],
          [found, 'INBOX.Trash', 'trash'],
          [named, 'Trash', 'INBOX.Trash'],
          [named, 'Trash', 'Trash'],
        ]) {
          const res = await call(client, 'delete_email', { uids: [1, 2], folder });
          assert.equal(res.error, `Error: These emails are already in Trash ("${trash}"); a delete with uids never deletes for good.`, folder);
        }
        for (const [client, folder] of [[found, 'Trash'], [named, 'INBOX.Trash']]) {
          assert.match((await call(client, 'delete_email', { uid: 3, folder })).error ?? '', /^Error: The email is already in Trash /, folder);
        }
        for (const [source, target] of [['INBOX.Archive', 'Archive'], ['Archive', 'INBOX.Archive']]) {
          for (const target_ of [{ uid: 1 }, { uids: [1, 2] }]) {
            const res = await call(found, 'move_email', { ...target_, source_folder: source, target_folder: target });
            assert.equal(
              res.error,
              'Error: source_folder and target_folder are the same folder on this server (compared as it opens them: its ' +
                'namespace prefix added, and names that differ only in case taken as one folder unless list_folders shows both)',
              `${source} -> ${target}`
            );
          }
        }
        assert.deepEqual(mutations, [], 'no STORE, MOVE, COPY or EXPUNGE was sent');
        assert.deepEqual({ trash: await subjects('INBOX.Trash'), archive: await subjects('INBOX.Archive') }, before, 'nothing changed');
        // Not everything is refused: INBOX's mail goes to Trash, and the case-sensitive server's "archive" is its own folder
        const deleted = await call(named, 'delete_email', { uids: [1] });
        assert.deepEqual([deleted.moved, deleted.deleted_to], [[1], 'Trash'], JSON.stringify(deleted));
        const moved = await call(found, 'move_email', { uid: 1, source_folder: 'INBOX.archive', target_folder: 'Archive' });
        assert.equal(moved.moved, true, JSON.stringify(moved));
        assert.ok((await subjects('INBOX.Archive')).some((m) => m.endsWith(' lc 1')), 'moved from INBOX.archive into INBOX.Archive');
      } finally {
        await found.close();
        await named.close();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }
});

describe('a server that refuses to flag messages \\Deleted', () => {
  it('reports a copy that could not flag its original instead of failing after the copy', async () => {
    const refuseDeletedFlag = (server) => {
      const original = server.getCommandHandler('UID STORE');
      server.setCommandHandler('UID STORE', (connection, parsed, data, callback) => {
        if (/\\Deleted/i.test(data)) {
          connection.send({ tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'No' }] }, 'UID STORE', parsed, data);
          return callback();
        }
        return original(connection, parsed, data, callback);
      });
    };
    const server = await startImap('plain', [refuseDeletedFlag]);
    const port = server.address().port;
    const mcp = await connectMcp(envFor(port));
    const moved = await call(mcp, 'move_email', { uid: 9, target_folder: LAYOUTS.plain.archive });
    assert.ok(!moved.error, moved.error);
    assert.equal(moved.moved, false, 'not "moved" while the original is still in the source folder');
    assert.equal(moved.partial, true);
    assert.match(moved.source_message, /still in the source folder.*do not retry/);
    assert.ok(!(await inspect(port, 'INBOX')).find((m) => m.uid === 9).flags.includes('\\Deleted'));
    assert.ok((await inspect(port, LAYOUTS.plain.archive)).some((m) => m.parsed.subject === 'Message 9'));
    await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'keep me', body: 'one' });
    const draft = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === 'keep me');
    const updated = await call(mcp, 'update_draft', { uid: draft.uid, body: 'two' });
    assert.ok(!updated.error, updated.error);
    assert.equal(updated.updated, true, 'the new version was saved');
    assert.equal(updated.partial, true);
    assert.match(updated.old_draft, /still in Drafts.*do not retry/);
    const deleted = await call(mcp, 'delete_email', { uid: 8 });
    assert.ok(!deleted.error, deleted.error);
    assert.equal(deleted.deleted, false, 'not "deleted" while the email is still in INBOX');
    assert.equal(deleted.partial, true);
    assert.equal(deleted.moved_to, LAYOUTS.plain.trash);
    assert.ok((await inspect(port, 'INBOX')).some((m) => m.uid === 8));
    assert.ok((await inspect(port, LAYOUTS.plain.trash)).some((m) => m.parsed.subject === 'Message 8'));
    await mcp.close();
    await new Promise((resolve) => server.close(resolve));
  });
});

describe('a server that refuses to copy', () => {
  it('reports "nothing changed" and changes nothing', async (t) => {
    const refuseUidCopy = (server) => {
      server.setCommandHandler('UID COPY', (connection, parsed, data, callback) => {
        connection.send(
          { tag: parsed.tag, command: 'NO', attributes: [{ type: 'TEXT', value: 'No' }] },
          'UID COPY',
          parsed,
          data
        );
        return callback();
      });
    };
    const server = await startImap('plain', [refuseUidCopy]);
    const port = server.address().port;
    const mcp = await connectMcp(envFor(port));
    t.after(async () => {
      await mcp.close();
      await new Promise((resolve) => server.close(resolve));
    });
    for (const [tool, args, target] of [
      ['move_email', { uid: 9, target_folder: LAYOUTS.plain.archive }, LAYOUTS.plain.archive],
      ['delete_email', { uid: 9 }, LAYOUTS.plain.trash],
    ]) {
      const res = await call(mcp, tool, args);
      assert.match(res.error, /Server refused to copy UID 9 to ".*" \(the server said "No"\); nothing changed/, tool);
      assert.ok(!byUid(await inspect(port, 'INBOX'), 9).flags.includes('\\Deleted'), `${tool}: original not flagged`);
      assert.ok(!(await inspect(port, target)).some((m) => m.parsed.subject === 'Message 9'), `${tool}: no copy`);
    }
  });
});

describe('servers that refuse part of a move', () => {
  const withServer = async (layout, plugins, run, env = {}) => {
    const server = await startImap(layout, plugins);
    const port = server.address().port;
    const mcp = await connectMcp(envFor(port, env));
    try {
      await run(mcp, port);
    } finally {
      await mcp.close();
      await new Promise((resolve) => server.close(resolve));
    }
  };

  it('a refused MOVE falls back to copy and UID EXPUNGE', async () => {
    await withServer('gmail', [refuse('UID MOVE')], async (mcp, port) => {
      const moved = await call(mcp, 'move_email', { uid: 9, target_folder: 'Archive' });
      assert.ok(!moved.error, moved.error);
      assert.equal(moved.moved, true);
      assert.equal(moved.source_message, 'removed');
      assert.ok(!(await inspect(port, 'INBOX')).some((m) => m.uid === 9), 'gone from INBOX');
      assert.equal((await inspect(port, 'Archive')).filter((m) => m.parsed.subject === 'Message 9').length, 1, 'one copy');
      const inbox = await inspect(port, 'INBOX');
      assert.ok(inbox.some((m) => m.parsed.subject === 'pending purge'), 'other \\Deleted message survives');
    });
  });

  it('a refused MOVE and COPY change nothing', async () => {
    await withServer('gmail', [refuse('UID MOVE'), refuse('UID COPY')], async (mcp, port) => {
      const moved = await call(mcp, 'move_email', { uid: 9, target_folder: 'Archive' });
      assert.match(
        moved.error,
        /Server refused to move or copy UID 9 to "Archive" \(the server said "No"\); nothing changed/
      );
      assert.ok((await inspect(port, 'INBOX')).some((m) => m.uid === 9 && !m.flags.includes('\\Deleted')));
      assert.ok(!(await inspect(port, 'Archive')).some((m) => m.parsed.subject === 'Message 9'));
    });
  });

  it('with UIDPLUS but a refused UID EXPUNGE, the original is reported flagged, not thrown', async () => {
    await withServer('plain', ['UIDPLUS', refuse('UID EXPUNGE')], async (mcp, port) => {
      const moved = await call(mcp, 'move_email', { uid: 9, target_folder: LAYOUTS.plain.archive });
      assert.ok(!moved.error, moved.error);
      assert.equal(moved.moved, true);
      assert.match(moved.source_message, /flagged \\Deleted in the source folder, not removed/);
      assert.ok((await inspect(port, 'INBOX')).find((m) => m.uid === 9).flags.includes('\\Deleted'));
      assert.equal((await inspect(port, LAYOUTS.plain.archive)).filter((m) => m.parsed.subject === 'Message 9').length, 1);
      await call(mcp, 'create_draft', { to: 'a@example.com', subject: 'keep me', body: 'one' });
      const draft = (await call(mcp, 'list_drafts')).messages.find((m) => m.subject === 'keep me');
      const updated = await call(mcp, 'update_draft', { uid: draft.uid, body: 'two' });
      assert.ok(!updated.error, updated.error);
      assert.equal(updated.updated, true);
      assert.match(updated.old_draft, /flagged \\Deleted, not removed/);
      await assertQuotesValue(mcp, 'update_draft', 'old_draft', updated.old_draft);
    });
  });

  it('a server with MOVE but no UIDPLUS removes on delete, and flags without an expunge after a refused MOVE', async () => {
    await withServer('plain', ['MOVE'], async (mcp, port) => {
      const del = await call(mcp, 'delete_email', { uid: 11 });
      assert.ok(!del.error, del.error);
      assert.deepEqual([del.deleted, del.partial, del.source_message], [true, undefined, 'removed']);
      assert.ok(!(await inspect(port, 'INBOX')).some((m) => m.uid === 11), 'MOVE removed it');
    });
    await withServer('plain', ['MOVE', refuse('UID MOVE')], async (mcp, port) => {
      const moved = await call(mcp, 'move_email', { uid: 9, target_folder: LAYOUTS.plain.archive });
      assert.ok(!moved.error, moved.error);
      assert.deepEqual([moved.moved, moved.partial], [true, undefined]);
      assert.match(moved.source_message, /^flagged \\Deleted in the source folder, not removed/);
      await assertQuotesValue(mcp, 'move_email', 'source_message', moved.source_message);
      const inbox = await inspect(port, 'INBOX');
      assert.ok(inbox.find((m) => m.uid === 9).flags.includes('\\Deleted'), 'flagged, not expunged');
      assert.ok(inbox.some((m) => m.parsed.subject === 'pending purge'), 'other \\Deleted message survives');
      assert.equal((await inspect(port, LAYOUTS.plain.archive)).filter((m) => m.parsed.subject === 'Message 9').length, 1);
    });
  });

  it('a refused expunge or flag during a permanent delete reports deleted: false, partial only when flagged', async () => {
    const permanent = { ALLOW_PERMANENT_DELETE: 'true' };
    await withServer('gmail', [refuse('UID EXPUNGE')], async (mcp, port) => {
      const res = await call(mcp, 'delete_email', { uid: 13, permanent: true });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.deleted, res.partial, res.permanent], [false, true, true]);
      assert.match(res.source_message, /flagged \\Deleted but not removed.*do not retry/);
      const inbox = await inspect(port, 'INBOX');
      assert.ok(inbox.find((m) => m.uid === 13).flags.includes('\\Deleted'), 'still there, flagged');
      assert.ok(inbox.some((m) => m.parsed.subject === 'pending purge'), 'other \\Deleted message survives');
    }, permanent);
    await withServer('gmail', [refuse('UID STORE', (data) => /\\Deleted/i.test(data))], async (mcp, port) => {
      const res = await call(mcp, 'delete_email', { uid: 13, permanent: true });
      assert.ok(!res.error, res.error);
      assert.equal(res.deleted, false);
      assert.equal(res.partial, undefined, 'nothing changed, so not partial');
      assert.match(res.source_message, /unchanged/);
      const inbox = await inspect(port, 'INBOX');
      assert.ok(!inbox.find((m) => m.uid === 13).flags.includes('\\Deleted'), 'still there, unflagged');
      assert.ok(inbox.some((m) => m.parsed.subject === 'pending purge'), 'other \\Deleted message survives');
    }, permanent);
  });
});

describe('bulk mark and move on servers that refuse or drop part of it (B7)', () => {
  const withServer = async (layout, plugins, run) => {
    const server = await startImap(layout, plugins);
    const port = server.address().port;
    const mcp = await connectMcp(envFor(port));
    try {
      await run(mcp, port);
    } finally {
      await mcp.close();
      await new Promise((resolve) => server.close(resolve));
    }
  };
  const forUid = (uid, also = /./) => (data) => new RegExp(`^\\S+ UID \\S+ ${uid} `).test(data) && also.test(data);
  /**
   * A plugin that drops the connection, without answering, when `command` arrives and `when(data)` holds; `dropped`
   * gets the text of each command it dropped on.
   */
  const dropOn = (command, when, dropped = []) => (server) => {
    const original = server.getCommandHandler(command);
    assert.equal(typeof original, 'function', `the mock server has a ${command} handler to wrap`);
    server.setCommandHandler(command, (connection, parsed, data, callback) => {
      if (when(String(data))) {
        dropped.push(String(data));
        connection.socket.destroy();
        return callback();
      }
      return original(connection, parsed, data, callback);
    });
  };

  /** move_email's and delete_email's reason for a UID whose move the lost connection cut short. */
  const lostWhileMoving = (uid, folder) =>
    `The connection was lost while moving UID ${uid} to "${folder}" (its state is unknown: check both folders before retrying)`;

  it('a refused \\Deleted flag makes only that UID partial, with "do not retry"', async () => {
    await withServer('plain', [refuse('UID STORE', forUid(15, /\\Deleted/i))], async (mcp, port) => {
      const res = await call(mcp, 'move_email', { uids: [13, 15, 17], target_folder: LAYOUTS.plain.archive });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.moved, res.partial, res.partial_uids, res.failed], [[13, 17], true, [15], undefined]);
      assert.match(
        textFor(res.source_message, 15),
        /^still in the source folder: copied.*deleted \(the server said "No"\) \(do not retry\)$/
      );
      assert.match(textFor(res.source_message, 13), /^flagged \\Deleted in the source folder/);
      const inbox = await inspect(port, 'INBOX');
      assert.ok(!byUid(inbox, 15).flags.includes('\\Deleted'), 'UID 15 is still there, unflagged');
      assert.equal((await inspect(port, LAYOUTS.plain.archive)).length, 3, 'all three copied');
    });
  });

  it('a refused copy fails only that UID ("nothing changed") and the rest go on', async () => {
    await withServer('plain', [refuse('UID COPY', forUid(15))], async (mcp, port) => {
      const res = await call(mcp, 'move_email', { uids: [13, 15, 17], target_folder: LAYOUTS.plain.archive });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.moved, res.partial, res.not_attempted], [[13, 17], undefined, undefined]);
      assert.deepEqual(Object.keys(res.failed), ['15']);
      assert.match(
        textFor(res.failed, 15),
        /^Server refused to copy UID 15 to "INBOX\.Archive" \(the server said "No"\); nothing changed$/
      );
      assert.equal(textFor(res.source_message, 15), undefined);
      assert.ok(!byUid(await inspect(port, 'INBOX'), 15).flags.includes('\\Deleted'));
      assert.deepEqual((await inspect(port, LAYOUTS.plain.archive)).map((m) => m.parsed.subject).sort(), [
        'Message 13',
        'Message 17',
      ]);
    });
  });

  it('a connection lost mid-run stops it: that UID is of unknown state, the rest not_attempted', async () => {
    await withServer('gmail', [dropOn('UID MOVE', forUid(15))], async (mcp, port) => {
      const res = await call(mcp, 'move_email', { uids: [13, 15, 17, 19], target_folder: 'Archive' });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.moved, res.not_attempted], [[13], [17, 19]]);
      assert.deepEqual(Object.keys(res.failed), ['15']);
      assert.equal(res.failed[15], lostWhileMoving(15, 'Archive'));
      const inbox = await inspect(port, 'INBOX');
      for (const uid of [15, 17, 19]) assert.ok(inbox.some((m) => m.uid === uid && !m.flags.includes('\\Deleted')), `UID ${uid} untouched`);
      assert.deepEqual((await inspect(port, 'Archive')).map((m) => m.parsed.subject), ['Message 13']);
    });
  });

  it('a connection lost after one UID is done leaves the rest not_attempted, with nothing failed', async () => {
    // UID 13 is copied, then the connection drops on its \\Deleted flag: 13 is partial, 15 and 17 are never tried
    await withServer('plain', [dropOn('UID STORE', forUid(13, /\\Deleted/i))], async (mcp, port) => {
      const res = await call(mcp, 'move_email', { uids: [13, 15, 17], target_folder: LAYOUTS.plain.archive });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.moved, res.partial, res.partial_uids, res.not_attempted, res.failed], [[], true, [13], [15, 17], undefined]);
      assert.match(res.source_message[13], /\(do not retry\)$/);
      assert.deepEqual((await inspect(port, LAYOUTS.plain.archive)).map((m) => m.parsed.subject), ['Message 13']);
    });
  });

  it('a copy that fails because the connection dropped is of unknown state, not "nothing changed"', async () => {
    await withServer('plain', [dropOn('UID COPY', forUid(15))], async (mcp, port) => {
      const res = await call(mcp, 'move_email', { uids: [13, 15, 17], target_folder: LAYOUTS.plain.archive });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.moved, res.not_attempted], [[13], [17]]);
      assert.deepEqual(Object.keys(res.failed), ['15']);
      assert.equal(res.failed[15], lostWhileMoving(15, 'INBOX.Archive'));
      const inbox = await inspect(port, 'INBOX');
      for (const uid of [15, 17]) assert.ok(!inbox.find((m) => m.uid === uid).flags.includes('\\Deleted'), `UID ${uid} untouched`);
    });
  });

  for (const [layout, command] of [['gmail', 'UID MOVE'], ['plain', 'UID COPY']]) {
    it(`${layout}: a bulk delete_email cut short by a lost connection reports failed and not_attempted as move_email does (B13)`, async () => {
      const { trash } = LAYOUTS[layout];
      await withServer(layout, [dropOn(command, forUid(15))], async (mcp, port) => {
        const res = await call(mcp, 'delete_email', { uids: [13, 15, 17, 19] });
        assert.ok(!res.error, res.error);
        assert.deepEqual([res.moved, res.not_attempted, res.from, res.deleted_to], [[13], [17, 19], 'INBOX', trash]);
        assert.deepEqual(res.failed, { 15: lostWhileMoving(15, trash) });
        const inbox = await inspect(port, 'INBOX');
        for (const uid of [15, 17, 19]) assert.ok(inbox.some((m) => m.uid === uid && !m.flags.includes('\\Deleted')), `UID ${uid} untouched`);
        assert.deepEqual((await inspect(port, trash)).map((m) => m.parsed.subject), ['Message 13']);
      });
    });
  }

  it('a bulk delete_email whose \\Deleted flag is refused makes only that UID partial, with "do not retry" (B13)', async () => {
    const { trash } = LAYOUTS.plain;
    await withServer('plain', [refuse('UID STORE', forUid(15, /\\Deleted/i))], async (mcp, port) => {
      const res = await call(mcp, 'delete_email', { uids: [13, 15, 17, 19] });
      assert.ok(!res.error, res.error);
      assert.deepEqual(Object.keys(res), [
        'moved',
        'partial',
        'partial_uids',
        'not_found',
        'from',
        'deleted_to',
        'new_uids',
        'source_message',
      ]);
      assert.deepEqual([res.moved, res.partial, res.partial_uids, res.deleted_to], [[13, 17, 19], true, [15], trash]);
      assert.match(
        textFor(res.source_message, 15),
        /^still in the source folder: copied.*deleted \(the server said "No"\) \(do not retry\)$/
      );
      assert.match(textFor(res.source_message, 13), /^flagged \\Deleted in the source folder/);
      assert.ok(
        !byUid(await inspect(port, 'INBOX'), 15).flags.includes('\\Deleted'),
        'UID 15 is still there, unflagged'
      );
      assert.equal((await inspect(port, trash)).length, 4, 'all four copied');
    });
  });

  it('a connection lost mid-mark keeps what was marked: that UID not_updated, the rest not_attempted', async () => {
    await withServer('gmail', [dropOn('UID STORE', forUid(5))], async (mcp, port) => {
      const res = await call(mcp, 'mark_email', { uids: [3, 5, 7, 9], flagged: true });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.updated, res.not_updated, res.not_attempted, res.not_found], [[3], [5], [7, 9], []]);
      const inbox = await inspect(port, 'INBOX');
      assert.deepEqual([3, 5, 7, 9].map((uid) => inbox.find((m) => m.uid === uid).flags.includes('\\Flagged')), [true, false, false, false]);
    });
  });

  it('a connection lost on the first of two changes stops the mark: the second one throws, the outcomes are kept', async () => {
    // The add on 5 gets no answer; the removal then meets a closed connection and throws, inside the same UID
    const dropped = [];
    await withServer('gmail', [dropOn('UID STORE', forUid(5, /\+FLAGS/i), dropped)], async (mcp, port) => {
      const res = await call(mcp, 'mark_email', { uids: [3, 5, 7], seen: true, flagged: false });
      assert.ok(!res.error, res.error);
      assert.equal(dropped.length, 1);
      assert.match(dropped[0], /^\S+ UID STORE 5 \+FLAGS/i, 'the drop was on the add, the first of the two changes');
      assert.deepEqual([res.updated, res.not_updated, res.not_attempted], [[3], [5], [7]]);
      assert.ok((await inspect(port, 'INBOX')).find((m) => m.uid === 3).flags.includes('\\Seen'), 'UID 3 was marked');
    });
  });

  it('a connection lost on the second change of a UID stops the mark there too', async () => {
    // The add of \\Seen on 5 is made; the connection drops on its \\Flagged removal
    await withServer('gmail', [dropOn('UID STORE', forUid(5, /-FLAGS/i))], async (mcp) => {
      const res = await call(mcp, 'mark_email', { uids: [3, 5, 7], seen: true, flagged: false });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.updated, res.not_updated, res.not_attempted], [[3], [5], [7]]);
    });
  });

  it('a refused add does not skip the removal: both changes are tried, the UID is not_updated', async () => {
    await withServer('gmail', [refuse('UID STORE', forUid(5, /\+FLAGS.*\\Seen/i))], async (mcp, port) => {
      assert.deepEqual((await call(mcp, 'mark_email', { uids: [3, 5, 7], flagged: true })).updated, [3, 5, 7]);
      const res = await call(mcp, 'mark_email', { uids: [3, 5, 7], seen: true, flagged: false });
      assert.ok(!res.error, res.error);
      assert.deepEqual([res.updated, res.not_updated, res.not_attempted], [[3, 7], [5], undefined]);
      const inbox = await inspect(port, 'INBOX');
      assert.deepEqual(inbox.find((m) => m.uid === 5).flags.filter((f) => /Seen|Flagged/.test(f)), [], 'UID 5: \\Flagged removed, \\Seen refused');
    });
  });

  it('a refused STORE leaves only that UID not_updated', async () => {
    await withServer('gmail', [refuse('UID STORE', forUid(5), 'Over the limit')], async (mcp, port) => {
      const res = await call(mcp, 'mark_email', { uids: [3, 5, 7], flagged: true });
      assert.ok(!res.error, res.error);
      assert.equal(res.reason, 'the server refused (the server said "Over the limit")', 'kept after UID 7 went well');
      assert.deepEqual([res.updated, res.not_updated, res.not_found], [[3, 7], [5], []]);
      const inbox = await inspect(port, 'INBOX');
      assert.deepEqual(
        [3, 5, 7].map((uid) => byUid(inbox, uid).flags.includes('\\Flagged')),
        [true, false, true]
      );
    });
  });
});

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
    it(`a connection lost as ${what}: partial, for one uid and for a list`, async () => {
      for (const [tool, args, folder] of [
        ['move_email', { target_folder: target }, target],
        ['delete_email', {}, LAYOUTS.plain.trash],
      ]) {
        for (const isList of [false, true]) {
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
