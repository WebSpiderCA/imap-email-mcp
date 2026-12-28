/**
 * IMAP Email MCP Server: what a listing must check here, message by message, because the server's search can't be
 * asked: has_attachment, and on Gmail hide_automated's headers (2.3.2). search.js lists what is left.
 *
 * @license MIT
 */

import { AUTOMATED_FIELDS, isAutomated } from './automated.js';
import { fetchByUid, hasAttachments, messageParts } from './messageParts.js';

/**
 * The most messages one call checks here, by their structure (has_attachment) or their headers (hide_automated on
 * Gmail); config.attachmentScanLimit lowers it in tests.
 */
export const ATTACHMENT_SCAN_LIMIT = 2000;

/** Messages fetched in one batch of a scan that stops at `limit`. */
export const SCAN_BATCH = 100;

/** How many UIDs one FETCH of INTERNALDATE, or of every match's headers, asks for (a packed set, so a short command). */
export const DATE_BATCH = 1000;

/**
 * What one account's listing checks here in one call, and the budget that every folder of the call shares. Make one
 * with matchScan, for each account and call.
 *
 * Each folder's matches go to checkEveryMatch first, which checks them all while a total can still be known, then, when
 * it doesn't take them, to scanMatches, which stops at `limit` or when the budget is spent. The two pay from budgets of
 * their own, so a total never costs a folder its turn. What is asked for is paid before it is fetched, so a FETCH that
 * fails is paid for too.
 */
export class MatchScan {
  /** has_attachment's answer looked for; undefined: not asked. */
  #want;
  /** Whether automated mail is left out here, by its headers: the server can't search by them. */
  #hideAutomated;
  /** What may still be taken off the budget, the messages checked, and those left out as automated mail. */
  #tally;
  /** Whether the budget stopped the scan. */
  #capped = false;
  /** The messages whose structure the server didn't give. */
  #unknown = 0;
  /** Every match of every folder so far was checked, so the total is known. Never true again once it is false. */
  #exact;
  /** How many more messages the call may check for a total. */
  #forTotal;
  /** The last UID checked when the budget stopped a scan that hides automated mail; undefined: none was stopped. */
  #stoppedAt;

  /**
   * `budget`: the most messages to check, and as many again for a total. A whole number of at least 0
   * (attachmentScanBudget), or scanMatches would never end.
   */
  constructor(want, budget, hideAutomated = false) {
    this.#want = want;
    this.#hideAutomated = hideAutomated;
    this.#tally = { remaining: budget, scanned: 0, automated: 0 };
    this.#exact = want === undefined;
    this.#forTotal = budget;
  }

  /**
   * One folder's matches (`uids`), checked in the order given, SCAN_BATCH at a time, until `limit` are to be listed or
   * the call's budget is spent, which the result then says. Returns at most `limit` UIDs, in that order.
   */
  scanMatches(client, uids, limit) {
    return this.#check(client, uids, limit, SCAN_BATCH, this.#tally);
  }

  /**
   * The folder's matches without automated mail, when every one of them can be checked: then the folder is listed and
   * counted as if the server had left that mail out. Checked for this are at most as many messages a call as the scan's
   * budget, but apart from it, so a total never costs a folder its turn. More matches, or has_attachment (which gives no
   * total): undefined, and the caller scans until `limit` are found. From the first folder with too many matches on, the
   * call has no total.
   */
  async checkEveryMatch(client, uids) {
    this.#exact &&= uids.length <= this.#forTotal;
    if (!this.#exact) return undefined;
    this.#forTotal -= uids.length;
    const all = { remaining: uids.length, scanned: 0, automated: 0 };
    const found = await this.#check(client, uids, Infinity, DATE_BATCH, all);
    this.#tally.scanned += all.scanned;
    this.#tally.automated += all.automated;
    return found;
  }

  /**
   * The last UID checked when the budget stopped a scan that hides automated mail, else undefined. Every message up to
   * there, in the order scanned, was listed, or left out and counted, so a mark may pass them: otherwise a folder with
   * more new automated mail than one call checks would never get past it.
   */
  passedTo() {
    return this.#stoppedAt;
  }

  /** Whether the budget has enough left to check so many messages. It takes nothing. */
  covers(count) {
    return count <= this.#tally.remaining;
  }

  /**
   * Take the dates of a folder's `count` matches off the budget, when they leave at least `limit` checks; false, and
   * nothing taken, when too little would be left. Call it before they are fetched.
   */
  takeDates(count, limit) {
    if (count + limit > this.#tally.remaining) return false;
    this.#tally.remaining -= count;
    return true;
  }

  /**
   * Whether the next folder can't be checked at all, so must be passed over: the budget is spent, and the total isn't
   * known any more. The result then says that the budget stopped the scan.
   */
  stopIfSpent() {
    if (this.#exact || this.#tally.remaining > 0) return false;
    this.#capped = true;
    return true;
  }

  /**
   * How many messages the listing found: total_matches (`total`) when every match was checked; else what the scan
   * checked, whether the cap stopped it, and how many had no structure. With either, automated_hidden when asked: how
   * many of the messages checked were left out as automated mail.
   */
  matchCounts(total) {
    const automated = this.#hideAutomated ? { automated_hidden: this.#tally.automated } : {};
    if (this.#exact) return { total_matches: total, ...automated };
    return {
      scanned: this.#tally.scanned,
      ...(this.#capped ? { scan_limit_reached: true } : {}),
      ...(this.#unknown ? { structure_unavailable: this.#unknown } : {}),
      ...automated,
    };
  }

  /**
   * Check matches in batches of `size`, until `limit` are to be listed or `tally`'s budget is spent. Automated mail is
   * left out and counted before anything else is asked of it, then a message whose structure doesn't give
   * has_attachment's wanted answer. One whose structure the server didn't give can't be judged either way: it is counted
   * as unknown, never as a match or a non-match. The loop is bounded by the budget and the matches.
   */
  async #check(client, uids, limit, size, tally) {
    const want = this.#want;
    const hideAutomated = this.#hideAutomated;
    const fields = {
      ...(want !== undefined ? { bodyStructure: true } : {}),
      ...(hideAutomated ? { headers: AUTOMATED_FIELDS } : {}),
    };
    const found = [];
    let start = 0;
    while (start < uids.length && found.length < limit) {
      if (tally.remaining <= 0) {
        this.#capped = true;
        if (hideAutomated) this.#stoppedAt = uids[start - 1];
        break;
      }
      const batch = uids.slice(start, start + Math.min(size, tally.remaining));
      start += batch.length;
      tally.remaining -= batch.length;
      const rows = await fetchByUid(client, batch, fields);
      // A UID expunged since the SEARCH has no row: it no longer exists, so it is neither scanned nor listed.
      tally.scanned += rows.length;
      const byUid = new Map(rows.map((row) => [row.uid, row]));
      for (const uid of batch) {
        const row = byUid.get(uid);
        if (!row) continue;
        if (hideAutomated && isAutomated(row)) {
          tally.automated++;
          continue;
        }
        if (want === undefined) found.push(uid);
        else if (!row.bodyStructure) this.#unknown++;
        else if (hasAttachments(messageParts(row.bodyStructure)) === want) found.push(uid);
      }
    }
    return found.slice(0, limit);
  }
}

/**
 * The budget for one call: config.attachmentScanLimit (set only by tests), else ATTACHMENT_SCAN_LIMIT. It must be a
 * whole number of at least 0: anything else would leave the budget NaN, and scanMatches would never end.
 */
function attachmentScanBudget(config) {
  const n = config.attachmentScanLimit ?? ATTACHMENT_SCAN_LIMIT;
  if (!Number.isInteger(n) || n < 0) throw new Error('attachmentScanLimit must be a whole number of at least 0');
  return n;
}

/**
 * What one account's listing must check here (`want`: has_attachment's answer looked for, undefined when not asked;
 * `hideAutomated`: whether automated mail is left out here), or undefined when there is nothing to check, so the listing
 * sends what it always sent.
 */
export function matchScan(config, { want, hideAutomated = false } = {}) {
  if (want === undefined && !hideAutomated) return undefined;
  return new MatchScan(want, attachmentScanBudget(config), hideAutomated);
}
