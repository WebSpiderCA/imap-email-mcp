/**
 * IMAP Email MCP Server (Enterprise Fork): what a listing must check here, message by message, because the server's
 * search can't be asked: has_attachment, and unanswered's mail from the owner's other accounts (D55). search.ts lists
 * what is left.
 *
 * @license MIT
 */

import type { FetchQueryObject, ImapFlow } from "imapflow";

import type { AccountConfig } from "../types/index.ts";
import { fromOwner, ownAddresses } from "./compose.ts";
import { ConfigError } from "./errors.ts";
import { fetchByUid, hasAttachments, messageParts } from "./messageParts.ts";

/** The client fetchByUid FETCHes with: imapflow's, of which only fetchAll is used. */
type FetchClient = Pick<ImapFlow, "fetchAll">;

/** What a scan may still take off its budget (messages and, without SORT, dates), and the messages it has checked. */
type Tally = { remaining: number; scanned: number };

/** A scan's part of a result (matchCounts): `scan_limit_reached` and `structure_unavailable` only when set. */
type ScanResult = { scanned: number; scan_limit_reached?: true; structure_unavailable?: number };

/** How many messages a listing found: all the matches, or what a scan that didn't check them all checked. */
export type MatchCounts = ScanResult | { total_matches: number };

/**
 * The most messages one call checks here, by their structure (has_attachment) or their From (unanswered with several
 * accounts); config.attachmentScanLimit lowers it in tests.
 */
export const ATTACHMENT_SCAN_LIMIT = 2000;

/** Messages fetched in one batch of a scan that stops at `limit`. */
export const SCAN_BATCH = 100;

/** How many UIDs one FETCH of INTERNALDATE, or of every match's envelope, asks for (a packed set, so a short command). */
export const DATE_BATCH = 1000;

/**
 * MatchScan: what one account's listing checks here in one call, and the budget that every folder of the call shares.
 * Make one with matchScan, for each account and call.
 *
 * Each folder's matches go to checkEveryMatch first, which checks them all while a total can still be known, then, when
 * it doesn't take them, to scanMatches, which stops at `limit` or when the budget is spent. The two pay from budgets of
 * their own, so a total never costs a folder its turn. What is asked for is paid before it is fetched, so a FETCH that
 * fails is paid for too.
 */
export class MatchScan {
	/** has_attachment's answer looked for; undefined: not asked. */
	private readonly want: boolean | undefined;
	/** The owner's addresses in the other accounts, whose mail unanswered leaves out (B67); empty: nothing to leave out. */
	private readonly others: ReadonlySet<string>;
	/** The call's budget, and every message checked, those checked for a total too. */
	private readonly tally: Tally;
	/** Whether the budget stopped the scan. */
	private capped: boolean;
	/** The messages whose structure the server didn't give. */
	private unknown: number;
	/** Every match of every folder so far was checked, so the total is known. Never true again once it is false. */
	private exact: boolean;
	/** How many more messages the call may check for a total. */
	private forTotal: number;

	/**
	 * Create it, with nothing checked.
	 *
	 * @param want has_attachment's answer looked for; undefined when it isn't asked.
	 * @param others The owner's addresses in the other accounts, lower-case; empty when their mail isn't left out.
	 * @param budget The most messages to check, and as many again for a total: a whole number of at least 0
	 *   (attachmentScanBudget), or scanMatches would never end.
	 */
	public constructor(want: boolean | undefined, others: ReadonlySet<string>, budget: number) {
		this.want = want;
		this.others = others;
		this.tally = { remaining: budget, scanned: 0 };
		this.capped = false;
		this.unknown = 0;
		this.exact = want === undefined;
		this.forTotal = budget;
	}

	/**
	 * The scan of one folder's matches (`uids`), in the order given, SCAN_BATCH at a time, until `limit` are to be listed
	 * or the call's budget is spent, which the result then says.
	 *
	 * @param client The connected client, with the folder open.
	 * @param uids The folder's matching UIDs, in the order to scan.
	 * @param limit The most matches wanted.
	 * @return A promise of at most `limit` UIDs to list, in the order given. It rejects as fetchByUid rejects.
	 */
	public scanMatches(client: FetchClient, uids: readonly number[], limit: number): Promise<number[]> {
		return this.check(client, uids, limit, SCAN_BATCH, this.tally);
	}

	/**
	 * The folder's matches without the mail from the owner's other accounts, when every one of them can be checked: then
	 * the folder is listed and counted as if the server had left that mail out. Checked for this are at most as many
	 * messages a call as the scan's budget, but apart from it, so a total never costs a folder its turn. More matches, or
	 * has_attachment (which gives no total): undefined, and the caller scans until `limit` are found. From the first
	 * folder with too many matches on, the call has no total.
	 *
	 * @param client The connected client, with the folder open.
	 * @param uids The folder's matching UIDs.
	 * @return A promise of the UIDs to list, in the order given; undefined when they weren't all checked. It rejects as
	 *   fetchByUid rejects; none of the folder's messages is then counted as scanned.
	 */
	public async checkEveryMatch(client: FetchClient, uids: readonly number[]): Promise<number[] | undefined> {
		this.exact &&= uids.length <= this.forTotal;
		if (!this.exact) return undefined;
		this.forTotal -= uids.length;
		const all: Tally = { remaining: uids.length, scanned: 0 };
		const found = await this.check(client, uids, Infinity, DATE_BATCH, all);
		this.tally.scanned += all.scanned;
		return found;
	}

	/**
	 * Whether the budget has enough left to check so many messages. It takes nothing.
	 *
	 * @param count The number of messages.
	 * @return True when it has.
	 */
	public covers(count: number): boolean {
		return count <= this.tally.remaining;
	}

	/**
	 * Take a folder's dates off the budget, when they leave at least `limit` checks. Call it before they are fetched.
	 *
	 * @param count The folder's matches, each one's date to be fetched.
	 * @param limit The most messages listed.
	 * @return True when they were taken; false, and nothing taken, when too little would be left.
	 */
	public takeDates(count: number, limit: number): boolean {
		if (count + limit > this.tally.remaining) return false;
		this.tally.remaining -= count;
		return true;
	}

	/**
	 * Whether the next folder can't be checked at all: the budget is spent, and the total isn't known any more. The result
	 * then says that the budget stopped the scan.
	 *
	 * @return True when the folder must be passed over.
	 */
	public stopIfSpent(): boolean {
		if (this.exact || this.tally.remaining > 0) return false;
		this.capped = true;
		return true;
	}

	/**
	 * How many messages the listing found: total_matches when it is known; else what the scan checked, and whether the cap
	 * stopped it.
	 *
	 * @param total The matches, which count only when every one was checked.
	 * @return `total_matches`; or `scanned`, with `scan_limit_reached: true` when capped and `structure_unavailable` when
	 *   any was unknown.
	 */
	public matchCounts(total: number): MatchCounts {
		return this.exact
			? { total_matches: total }
			: {
					scanned: this.tally.scanned,
					...(this.capped ? { scan_limit_reached: true } : {}),
					...(this.unknown ? { structure_unavailable: this.unknown } : {}),
				};
	}

	/**
	 * Check matches in batches, until `limit` are to be listed or `tally`'s budget is spent. Left out: a message from one
	 * of `others` (its envelope's From, as fromOwner judges it: one without a From is listed), then one whose body
	 * structure doesn't give has_attachment's wanted answer. The tally counts what was checked, and `capped` notes when
	 * the budget stopped it. A message whose structure the server didn't give can't be judged either way: it is counted in
	 * `unknown`, never as a match or a non-match. The loop is bounded by the budget and the matches; each FETCH names only
	 * UIDs the SEARCH returned, at most `size` of them, and only what is checked.
	 *
	 * @param client The connected client, with the folder open.
	 * @param uids The folder's matching UIDs, in the order to check.
	 * @param limit The most matches wanted.
	 * @param size The most messages in one batch.
	 * @param tally The budget to pay from and the count to add to: the call's, or a total's own.
	 * @return A promise of at most `limit` UIDs to list, in the order given. It rejects as fetchByUid rejects.
	 */
	private async check(
		client: FetchClient,
		uids: readonly number[],
		limit: number,
		size: number,
		tally: Tally,
	): Promise<number[]> {
		const { want, others } = this;
		const fields: FetchQueryObject = {
			...(others.size ? { envelope: true } : {}),
			...(want !== undefined ? { bodyStructure: true } : {}),
		};
		const found: number[] = [];
		let start = 0;
		while (start < uids.length && found.length < limit) {
			if (tally.remaining <= 0) {
				this.capped = true;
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
				if (!row || fromOwner(row, others)) continue;
				if (want === undefined) found.push(uid);
				else if (!row.bodyStructure) this.unknown++;
				else if (hasAttachments(messageParts(row.bodyStructure)) === want) found.push(uid);
			}
		}
		return found.slice(0, limit);
	}
}

/**
 * matchScan's budget for one call: config.attachmentScanLimit (set only by tests), else ATTACHMENT_SCAN_LIMIT. It must
 * be a whole number of at least 0: anything else would leave the budget NaN, and scanMatches would never end.
 *
 * @param config The account's config (its attachmentScanLimit is read).
 * @return The budget. Throws ConfigError ("attachmentScanLimit must be a whole number of at least 0") when
 *   attachmentScanLimit is set (not null or undefined) to anything but a whole number of at least 0; TypeError when
 *   `config` is null or undefined.
 */
function attachmentScanBudget(config: Pick<AccountConfig, "attachmentScanLimit">): number {
	const n = config.attachmentScanLimit ?? ATTACHMENT_SCAN_LIMIT;
	if (!Number.isInteger(n) || n < 0) throw new ConfigError("attachmentScanLimit must be a whole number of at least 0");
	return n;
}

/**
 * What one account's listing must check here, message by message, because the server can't be asked: has_attachment's
 * answer, and with unanswered whether a message is from the owner's other accounts, whose addresses no server is told
 * (D55). An address that is this account's own too is left to the server's search (unansweredQuery).
 *
 * @param config The account's config: its addresses, the other accounts' and attachmentScanLimit.
 * @param options `want`, has_attachment's answer looked for (undefined: not asked), and `unanswered`.
 * @return The call's scan, new; undefined when there is nothing to check, so the listing sends what it always sent.
 *   Throws as attachmentScanBudget throws, when there is something to check.
 */
export function matchScan(
	config: Parameters<typeof ownAddresses>[0] & Pick<AccountConfig, "otherOwnAddresses" | "attachmentScanLimit">,
	{ want, unanswered }: { want?: boolean | undefined; unanswered: boolean },
): MatchScan | undefined {
	const own = ownAddresses(config);
	const others = new Set(unanswered ? config.otherOwnAddresses?.filter((a) => !own.has(a)) : []);
	if (want === undefined && !others.size) return undefined;
	return new MatchScan(want, others, attachmentScanBudget(config));
}
