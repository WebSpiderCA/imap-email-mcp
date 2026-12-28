// MatchScan directly: automated mail left out and counted here (Gmail, B98), beside has_attachment, on a stand-in client.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchScan, MatchScan } from '../src/lib/matchScan.js';

const NEWSLETTER = { headers: Buffer.from('List-Id: <news.example>\r\n\r\n') };
const FILE = { bodyStructure: { type: 'application/pdf' } };
const TEXT = { bodyStructure: { type: 'text/plain' } };

/** A client whose message `uid` is `row(uid)`; a FETCH of the UID set `refused` fails. */
const mailbox = (row, refused) => ({
  fetchAll: async (set) => {
    if (set === refused) throw new Error('refused');
    return set.split(',').flatMap((range) => {
      const [from, to = from] = range.split(':').map(Number);
      return Array.from({ length: to - from + 1 }, (_, i) => ({ uid: from + i, ...row(from + i) }));
    });
  },
});
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('MatchScan: what a listing checks here (B98)', () => {
  it('there is nothing to check unless has_attachment is asked, or automated mail is left out here', () => {
    assert.equal(matchScan({}, {}), undefined);
    assert.ok(matchScan({}, { want: false }));
    assert.ok(matchScan({}, { hideAutomated: true }));
    for (const attachmentScanLimit of [-1, 1.5, NaN]) {
      assert.throws(() => matchScan({ attachmentScanLimit }, { hideAutomated: true }), /whole number of at least 0/);
    }
  });

  it('automated mail is left out and counted, before anything else is asked of a message', async () => {
    // 1: automated, without a structure; 2: automated, with a file; 3: a file; 4: none.
    const rows = [NEWSLETTER, { ...NEWSLETTER, ...FILE }, FILE, TEXT];
    const client = mailbox((uid) => rows[uid - 1]);
    const all = new MatchScan(undefined, 10, true);
    assert.deepEqual(await all.checkEveryMatch(client, range(1, 4)), [3, 4]);
    assert.deepEqual(all.matchCounts(2), { total_matches: 2, automated_hidden: 2 });
    const files = new MatchScan(true, 10, true);
    assert.equal(await files.checkEveryMatch(client, range(1, 4)), undefined, 'has_attachment gives no total');
    assert.deepEqual(await files.scanMatches(client, range(1, 4), 5), [3]);
    assert.deepEqual(files.matchCounts(9), { scanned: 4, automated_hidden: 2 });
  });

  it("a total's check that fails counts no automated mail", async () => {
    const scan = new MatchScan(undefined, 1100, true);
    await assert.rejects(scan.checkEveryMatch(mailbox(() => NEWSLETTER, '1001:1100'), range(1, 1100)), /refused/);
    assert.deepEqual(scan.matchCounts(0), { total_matches: 0, automated_hidden: 0 });
  });

  it('passedTo is the last UID checked, only when the budget stopped a scan that hides automated mail', async () => {
    const client = mailbox(() => TEXT);
    const scan = new MatchScan(undefined, 3, true);
    assert.deepEqual(await scan.scanMatches(client, [4, 6, 8, 9], 3), [4, 6, 8]);
    assert.equal(scan.passedTo(), undefined, 'limit was found');
    const stopped = new MatchScan(undefined, 3, true);
    assert.deepEqual(await stopped.scanMatches(client, [4, 6, 8, 9], 4), [4, 6, 8]);
    assert.equal(stopped.passedTo(), 8);
    const files = new MatchScan(false, 3);
    await files.scanMatches(client, [4, 6, 8, 9], 4);
    assert.deepEqual([files.passedTo(), files.matchCounts(0)], [undefined, { scanned: 3, scan_limit_reached: true }]);
  });
});
