/**
 * IMAP Email MCP Server (Enterprise Fork): listing and search: one folder's newest matches, the all-folder merge by
 * arrival, has_attachment's scan.
 *
 * @license MIT
 */

import type {
	FetchMessageObject,
	FetchQueryObject,
	ImapFlow,
	ImapResponse,
	MailboxObject,
	SearchObject,
} from "imapflow";
import type { SearchAttribute } from "imapflow/lib/search-compiler.js";
// imapflow's SEARCH criteria and its SEARCH answer's limits (package export ./lib/*.js), for all_folders' UID SORT
// (B12, CO5)
import { EXPANDED_RANGE_LIMIT, isValidSequenceValue } from "imapflow/lib/tools.js";
import { searchCompiler } from "imapflow/lib/search-compiler.js";

import type { AccountConfig, ListingFormat } from "../types/index.ts";
import { compactList } from "./compact.ts";
import { fromOwner, ownAddresses, ownSearchAddresses } from "./compose.ts";
import { MAX_UID } from "./constants.ts";
import { ConfigError, getErrorMessage } from "./errors.ts";
import { formatAddresses, hasFlag, isoDate } from "./format.ts";
import { hasCap, searchUids } from "./imapClient.ts";
import { copyShape, messageIdOf } from "./messageIds.ts";
import { fetchByUid, fetchPreviews, hasAttachments, messageParts } from "./messageParts.ts";

/** The client fetchByUid and fetchPreviews FETCH with: imapflow's, of which only fetchAll is used. */
type FetchClient = Pick<ImapFlow, "fetchAll">;

/**
 * imapflow's exec, which runs one command; imapflow marks it internal, so its published types leave it out. It takes
 * the command, its attributes and a handler per untagged response name, and resolves once the command completes with
 * `next`, which lets imapflow send the next command.
 */
type ExecClient = {
	exec(
		command: string,
		attributes: SearchAttribute[],
		options: { untagged: Record<string, (untagged: ImapResponse | undefined) => Promise<void>> },
	): Promise<{ next: () => void }>;
};

/** A message as summarize reads it: imapflow's fetched row (LIST_FETCH's fields; thread.ts's rows carry more). */
type ListedMessage = Pick<FetchMessageObject, "uid" | "envelope" | "flags" | "bodyStructure">;

/** summarize's options: the folder (an all-folder search) and the preview, each given only when it applies. */
type SummaryOptions = { folder?: string | undefined; preview?: string | undefined };

/**
 * One listed message as the JSON listing gives it (summarize). The envelope's text is the sender's: untrusted data.
 * `folder`, `has_attachments` and `preview` are present only when they apply.
 */
type Summary = {
	uid: number;
	folder?: string;
	date: string | undefined;
	from: string | undefined;
	to: string | undefined;
	subject: string | undefined;
	flags: string[];
	seen: boolean;
	flagged: boolean;
	has_attachments?: boolean;
	preview?: string;
};

/** A message of the JSON listing's `messages`: its summary, and duplicate_message_id (true) only when it is set. */
type ListedSummary = Summary & { duplicate_message_id?: true };

/**
 * One row of a listing for present: the fetched message, its folder (an all-folder search), its preview (undefined
 * without previews), and whether another listed copy has its Message-ID but differs (searchAllFolders).
 */
type ListingRow = {
	msg: FetchMessageObject;
	folder?: string | undefined;
	preview: string | undefined;
	duplicate?: boolean | undefined;
};

/** present's options: the result's format (default json), the preview column, and the folder column. */
type PresentOptions = {
	format?: ListingFormat | undefined;
	previews?: boolean | undefined;
	folders?: boolean | undefined;
};

/** A listing's messages as the result gives them: compactList's lines, or `messages`, one summary each. */
type Presented = ReturnType<typeof compactList> | { messages: ListedSummary[] };

/** A hiding rule's count key in the result (B24): how many IGNORE_SENDERS or hide_automated hid. */
type HiddenCount = "ignored_hidden" | "automated_hidden";

/** One hiding rule (hidingRules): its count key, and the criteria any one of which hides a message. */
type HidingRule = { count: HiddenCount; any: SearchObject[] };

/** How many messages each rule hid, by its count key: present only for the rules given. */
type HiddenCounts = Partial<Record<HiddenCount, number>>;

/** hidingRules' options: the call's include_ignored (default false) and hide_automated (unset: the account's). */
type HidingOptions = { includeIgnored?: boolean | undefined; hideAutomated?: boolean | undefined };

/**
 * One account's state in one call for what is checked here, not by the server's search (matchScan), shared by every
 * folder of the call. `want` is has_attachment's answer looked for (undefined: not asked); `others` the owner's
 * addresses in the other accounts, whose mail unanswered leaves out (B67; empty: nothing to leave out). `remaining`
 * is the messages (and, without SORT, dates) the budget has left, `scanned` the messages checked, `capped` whether the
 * budget stopped the scan, `unknown` the messages whose structure the server didn't give. `exact`: every match of every
 * folder so far was checked, so the total is known, and `forTotal` how many more may be checked for that.
 */
type MatchScan = {
	readonly want: boolean | undefined;
	readonly others: ReadonlySet<string>;
	remaining: number;
	scanned: number;
	capped: boolean;
	unknown: number;
	exact: boolean;
	forTotal: number;
};

/** A scan's part of a result (matchCounts): `scan_limit_reached` and `structure_unavailable` only when set. */
type ScanResult = { scanned: number; scan_limit_reached?: true; structure_unavailable?: number };

/** How many messages a listing found: all the matches, or what a scan that didn't check them all checked. */
type MatchCounts = ScanResult | { total_matches: number };

/** A folder's matches in the order they are listed, and whether they are newest by UID instead of by arrival. */
type ArrivalOrder = { newest: number[]; byUid: boolean };

/**
 * folderMatches' options: `byDate` (all_folders' arrival order), the most dates one folder may fetch, the largest
 * folder UID SORT is asked of, and the hiding rules.
 */
type MatchOptions = {
	byDate?: boolean | undefined;
	dateLimit?: number | undefined;
	sortLimit?: number | undefined;
	rules?: readonly HidingRule[] | undefined;
};

/** folderMatches' result: the number of matches, the messages fetched (newest UID first), byUid, the hidden counts. */
type FolderMatches = { total: number; msgs: FetchMessageObject[]; byUid: boolean; hidden: HiddenCounts };

/** listMessages' and searchAllFolders' options: previews (default true), the call's scan, rules and format. */
type ListOptions = {
	previews?: boolean | undefined;
	scan?: MatchScan | undefined;
	rules?: readonly HidingRule[] | undefined;
	format?: ListingFormat | undefined;
};

/** One folder's listing (listMessages): total_matches or the scan's counts, the hidden counts, the messages. */
type FolderListing = MatchCounts & HiddenCounts & Presented;

/**
 * listMessagesAfter's options: previews (default true); `after`, given the folder as opened, returns the stored UID
 * to compare with or null; `baseline` (default false) also gives the folder's highest UID; the call's scan, rules and
 * format.
 */
type AfterOptions = {
	previews?: boolean | undefined;
	scan?: MatchScan | undefined;
	after: (box: MailboxObject) => number | null;
	baseline?: boolean | undefined;
	rules?: readonly HidingRule[] | undefined;
	format?: ListingFormat | undefined;
};

/** listMessagesAfter's result, for tools/read.ts's listNew (see listMessagesAfter). */
type AfterListing = {
	box: MailboxObject;
	stored: number | null;
	counts: MatchCounts;
	moreNew: boolean;
	highest: number | undefined;
	hidden: HiddenCounts;
	listed: number[];
	shown: Presented;
};

/** A folder an all-folder search couldn't open or search, and its error's message (imapflow's errors carry text). */
type FolderFailure = { folder: string; error: unknown };

/** One folder's fetched message in an all-folder search, with the folder's place in the order, as it is merged. */
type Candidate = {
	folder: string;
	order: number;
	msg: FetchMessageObject;
	duplicate?: boolean;
	copies?: number;
};

/** searchAllFolders' result (see searchAllFolders): each key with `?` present only when it applies. */
type AllFoldersListing = {
	folders_searched: string[];
	folder_limit_reached?: true;
	folders_failed?: FolderFailure[];
	folders_not_scanned?: string[];
	folders_by_uid?: string[];
	duplicates_skipped?: number;
} & MatchCounts &
	HiddenCounts &
	Presented;

/**
 * One listed message. seen and flagged come from the flags; has_attachments from the attachment rule (messageParts),
 * when the body structure was fetched; preview only when previews were fetched; folder only for an all-folder search.
 * The envelope's fields are the sender's text, passed on as data.
 *
 * @param msg The fetched message (its uid, envelope, flags and bodyStructure are read).
 * @param options `folder` and `preview`, each added only when not undefined.
 * @return The summary: uid, folder, date (isoDate's), from and to (formatAddresses'), subject, flags (a copy, `[]`
 *   without flags), seen, flagged, has_attachments and preview. Throws TypeError when `msg` is null or undefined, or
 *   `options` is null; imapflow's rows and this module's calls never are.
 */
export function summarize(msg: ListedMessage, { folder, preview }: SummaryOptions = {}): Summary {
	const e = msg.envelope || {};
	return {
		uid: msg.uid,
		...(folder !== undefined ? { folder } : {}),
		date: isoDate(e.date),
		from: formatAddresses(e.from),
		to: formatAddresses(e.to),
		subject: e.subject,
		flags: msg.flags ? [...msg.flags] : [],
		seen: hasFlag(msg.flags, "\\Seen"),
		flagged: hasFlag(msg.flags, "\\Flagged"),
		...(msg.bodyStructure ? { has_attachments: hasAttachments(messageParts(msg.bodyStructure)) } : {}),
		...(preview !== undefined ? { preview } : {}),
	};
}

/**
 * A listing's messages as the result gives them (B24): `rows` newest first, each `{ msg, folder, preview, duplicate }`
 * (preview undefined without previews), as `messages` (each summarized, with duplicate_message_id where set) or, with
 * format "compact", as compactList's `format`, `columns` and `lines`. `folders`: an all-folder search.
 *
 * @param rows The listed messages, newest first.
 * @param options `format` (default "json"), `previews` (default true) and `folders` (default false).
 * @return `{ messages }`, or compactList's result for format "compact" (any other format gives `messages`).
 */
function present(
	rows: readonly ListingRow[],
	{ format = "json", previews = true, folders = false }: PresentOptions = {},
): Presented {
	const listed = rows.map((r) => ({ ...r, summary: summarize(r.msg, { folder: r.folder, preview: r.preview }) }));
	if (format === "compact") return compactList(listed, { previews, folders });
	return { messages: listed.map((r) => ({ ...r.summary, ...(r.duplicate ? { duplicate_message_id: true } : {}) })) };
}

/**
 * hide_automated's headers (B24, D33): a message with any of them is mail a machine sent. HEADER <name> "" asks only
 * that the header is there (any value, so a rare Auto-Submitted: no is hidden too); Precedence by its value.
 */
const AUTOMATED_HEADERS: SearchObject[] = [
	{ header: { "auto-submitted": "" } },
	{ header: { "list-unsubscribe": "" } },
	{ header: { "list-id": "" } },
	{ header: { precedence: "bulk" } },
	{ header: { precedence: "list" } },
	{ header: { precedence: "junk" } },
];

/**
 * What one account's listing hides (B24, D33), as rules: `count`, the result's key for how many it hid, and `any`, the
 * criteria any one of which hides a message. The account's IGNORE_SENDERS as FROM keys (matched as the server's SEARCH
 * FROM matches), unless include_ignored; the automated headers with hide_automated, the call's or else the account's
 * HIDE_AUTOMATED. No rule: nothing is hidden and no count is given. The senders are the account's settings, sent as
 * search criteria through imapflow's compiler, never spliced into a command.
 *
 * @param config The account's config (its ignoreSenders and hideAutomated are read).
 * @param options `includeIgnored` (default false) and `hideAutomated` (undefined: the account's HIDE_AUTOMATED).
 * @return The rules, IGNORE_SENDERS' first; `[]` when nothing is hidden. Throws TypeError when `config` is null or
 *   undefined, or `options` is null.
 */
export function hidingRules(
	config: Pick<AccountConfig, "ignoreSenders" | "hideAutomated">,
	{ includeIgnored = false, hideAutomated }: HidingOptions = {},
): HidingRule[] {
	const rules: HidingRule[] = [];
	if (config.ignoreSenders?.length && !includeIgnored) {
		rules.push({ count: "ignored_hidden", any: config.ignoreSenders.map((from) => ({ from })) });
	}
	if (hideAutomated ?? config.hideAutomated) rules.push({ count: "automated_hidden", any: AUTOMATED_HEADERS });
	return rules;
}

/**
 * `query` without the messages the rules hide: NOT (OR ...), in imapflow's form, which nests the ORs two by two itself.
 * It is part of the server's search, so limit, total_matches, new_only and has_attachment's scan see only what is shown.
 * A query that already has a NOT (unanswered's own addresses, B25) keeps it as one more operand of the same OR: NOT (A
 * OR B) is NOT A and NOT B.
 *
 * @param query The search, as imapflow takes it.
 * @param rules The hiding rules (hidingRules).
 * @return `query` itself without rules; else a copy with its `not` replaced by NOT (OR the query's own NOT and every
 *   rule's criteria).
 */
const shownOnly = (query: SearchObject, rules: readonly HidingRule[]): SearchObject => {
	if (!rules.length) return query;
	const hide = rules.flatMap((r) => r.any);
	return { ...query, not: { or: query.not ? [query.not, ...hide] : hide } };
};

/**
 * `query` with unanswered: true (B25, D33) for one account: UNANSWERED, UNDRAFT and, when the account has any own
 * address a SEARCH FROM can take (ownSearchAddresses), NOT (OR FROM ...) of them, so the server leaves out the
 * account's own mail. Part of the search, as the hiding rules are: limit, the counts and paging see only these. The
 * owner's other accounts' addresses are never sent to a server (D55): matchScan leaves their mail out here.
 *
 * @param query The search, as imapflow takes it (its `all` is dropped: the criteria added replace it).
 * @param config The account's config, as ownSearchAddresses reads it.
 * @return A new query: the criteria, `answered: false`, `draft: false` and, with own addresses, a `not` (replacing
 *   the query's own). Throws TypeError when `query` is null or undefined, and as ownSearchAddresses throws (`config`
 *   null or undefined).
 */
export function unansweredQuery(query: SearchObject, config: Parameters<typeof ownSearchAddresses>[0]): SearchObject {
	const { all, ...criteria } = query;
	const own = ownSearchAddresses(config);
	return {
		...criteria,
		answered: false,
		draft: false,
		...(own.length ? { not: { or: own.map((from) => ({ from })) } } : {}),
	};
}

/**
 * How many of `query`'s matches each rule hides, by its count key: one UID-only SEARCH per rule for the matches it
 * catches, which is the matches without the rule less those with it (and never below 0 when mail arrives between the
 * two). A message two rules catch counts in both. `keep` filters the UIDs (new_only: those above the stored UID).
 *
 * @param client The connected client, with `folder` open.
 * @param folder The open folder's name, for searchUids' error.
 * @param query The search, before the rules (shownOnly) are applied.
 * @param rules The hiding rules; none: no SEARCH is sent.
 * @param keep Which UIDs count (default: all).
 * @return A promise of the count for each rule's key (`{}` without rules). It rejects as searchUids rejects.
 */
async function hiddenCounts(
	client: Pick<ImapFlow, "search">,
	folder: string,
	query: SearchObject,
	rules: readonly HidingRule[],
	keep: (uid: number) => boolean = () => true,
): Promise<HiddenCounts> {
	const counts: HiddenCounts = {};
	for (const rule of rules)
		counts[rule.count] = (await searchUids(client, { ...query, or: rule.any }, folder)).filter(keep).length;
	return counts;
}

/**
 * The most messages one call checks here, by their structure (has_attachment) or their From (unanswered with several
 * accounts); config.attachmentScanLimit lowers it in tests.
 */
export const ATTACHMENT_SCAN_LIMIT = 2000;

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
	const budget = attachmentScanBudget(config);
	return {
		want,
		others,
		remaining: budget,
		scanned: 0,
		capped: false,
		unknown: 0,
		exact: want === undefined,
		forTotal: budget,
	};
}

/** Messages fetched in one batch of a scan that stops at `limit`. */
export const SCAN_BATCH = 100;

/** The most folders an all_folders search searches. */
export const MAX_SEARCH_FOLDERS = 100;

/** What a listing fetches per message: the summary's fields, the structure for has_attachments, the date for merging. */
export const LIST_FETCH: FetchQueryObject = {
	uid: true,
	envelope: true,
	flags: true,
	bodyStructure: true,
	internalDate: true,
};

/**
 * The scan of one folder's matches (`uids`), in the order given, in batches, until `limit` are to be listed or the
 * call's budget (`scan.remaining`, shared by every folder) is spent. Left out: a message from one of `scan.others`
 * (its envelope's From, as fromOwner judges it: one without a From is listed), then one whose body structure doesn't
 * give has_attachment's wanted answer. scan counts what it checked and notes when the budget stopped it. A message
 * whose structure the server didn't give can't be judged either way: it is counted in scan.unknown, never as a match
 * or a non-match. The loop is bounded by the budget and the matches; each FETCH names only UIDs the SEARCH returned, at
 * most `size` of them, and only what is checked.
 *
 * @param client The connected client, with the folder open.
 * @param uids The folder's matching UIDs, in the order to scan.
 * @param limit The most matches wanted.
 * @param scan The call's scan state, updated here.
 * @param size The most messages in one batch.
 * @return A promise of at most `limit` UIDs to list, in the order given. It rejects as fetchByUid rejects.
 */
async function scanMatches(
	client: FetchClient,
	uids: readonly number[],
	limit: number,
	scan: MatchScan,
	size = SCAN_BATCH,
): Promise<number[]> {
	const { want, others } = scan;
	const fields: FetchQueryObject = {
		...(others.size ? { envelope: true } : {}),
		...(want !== undefined ? { bodyStructure: true } : {}),
	};
	const found: number[] = [];
	let start = 0;
	while (start < uids.length && found.length < limit) {
		if (scan.remaining <= 0) {
			scan.capped = true;
			break;
		}
		const batch = uids.slice(start, start + Math.min(size, scan.remaining));
		start += batch.length;
		scan.remaining -= batch.length;
		const rows = await fetchByUid(client, batch, fields);
		// A UID expunged since the SEARCH has no row: it no longer exists, so it is neither scanned nor listed.
		scan.scanned += rows.length;
		const byUid = new Map(rows.map((row) => [row.uid, row]));
		for (const uid of batch) {
			const row = byUid.get(uid);
			if (!row || fromOwner(row, others)) continue;
			if (want === undefined) found.push(uid);
			else if (!row.bodyStructure) scan.unknown++;
			else if (hasAttachments(messageParts(row.bodyStructure)) === want) found.push(uid);
		}
	}
	return found.slice(0, limit);
}

/** How many UIDs one FETCH of INTERNALDATE, or of every match's envelope, asks for (a packed set, so a short command). */
const DATE_BATCH = 1000;

/**
 * The folder's matches without the mail from the owner's other accounts, when every one of them can be checked: then
 * the folder is listed and counted as if the server had left that mail out. Checked for this are at most `scan.forTotal`
 * messages a call, apart from the scan's own budget, so a total never costs a folder its turn. More matches, or
 * has_attachment (which gives no total): undefined, and the caller scans until `limit` are found.
 *
 * @param client The connected client, with the folder open.
 * @param uids The folder's matching UIDs.
 * @param scan The call's scan state, updated here: not `exact` from the first folder with too many matches on.
 * @return A promise of the UIDs to list, in the order given; undefined when they weren't all checked. It rejects as
 *   fetchByUid rejects.
 */
async function checkEveryMatch(
	client: FetchClient,
	uids: readonly number[],
	scan: MatchScan,
): Promise<number[] | undefined> {
	scan.exact &&= uids.length <= scan.forTotal;
	if (!scan.exact) return undefined;
	scan.forTotal -= uids.length;
	const all = { ...scan, remaining: uids.length };
	const found = await scanMatches(client, uids, Infinity, all, DATE_BATCH);
	scan.scanned = all.scanned;
	return found;
}

/** A day in milliseconds, for SINCE's margin. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The INTERNALDATE (arrival) of each of `uids`, as a map of UID to time; a UID gone since the SEARCH has none. One
 * FETCH per DATE_BATCH UIDs, each of them a UID the SEARCH returned.
 *
 * @param client The connected client, with the folder open.
 * @param uids The UIDs whose dates to fetch.
 * @return A promise of the map of UID to arrival time (arrival's milliseconds). It rejects as fetchByUid rejects.
 */
async function arrivalTimes(client: FetchClient, uids: readonly number[]): Promise<Map<number, number>> {
	const times = new Map<number, number>();
	for (let i = 0; i < uids.length; i += DATE_BATCH) {
		for (const row of await fetchByUid(client, uids.slice(i, i + DATE_BATCH), { internalDate: true }))
			times.set(row.uid, arrival(row));
	}
	return times;
}

/**
 * The most dates all_folders fetches for one folder without has_attachment (config.dateFetchLimit lowers it in tests).
 * A folder whose candidates need more (old mail moved in can make most of a large folder a candidate) is taken newest
 * by UID instead and listed in folders_by_uid (B12 review).
 */
const DATE_FETCH_LIMIT = 10000;

/**
 * The largest folder all_folders asks for UID SORT (config.sortMessageLimit lowers it in tests). imapflow reads a SORT
 * answer token by token, at most 1,000,000 tokens a response, and a longer one fails the connection; a larger folder
 * is put in date order from its dates instead, as on a server without SORT.
 */
const SORT_MESSAGE_LIMIT = 500000;

/**
 * `uids` that have a time, newest arrival first (then the higher UID).
 *
 * @param uids The UIDs to order.
 * @param times Each UID's arrival time.
 * @return A new array of the UIDs that have a time, newest first.
 */
const newestFirst = (uids: readonly number[], times: ReadonlyMap<number, number>): number[] =>
	// Each UID sorted has a time: the filter kept only those times has.
	uids.filter((u) => times.has(u)).sort((a, b) => times.get(b)! - times.get(a)! || b - a);

/**
 * The folder's matches for `query`, newest arrival first, from UID SORT (REVERSE ARRIVAL) (RFC 5256, B12 CO5), with
 * the criteria imapflow's SEARCH would send; false when the server refuses it or gives no SORT answer (the caller then
 * orders by INTERNALDATE). The answer is the server's: as imapflow does for SEARCH, only valid UIDs are kept, each
 * once, at most EXPANDED_RANGE_LIMIT of them. A lost connection still fails.
 *
 * @param client The connected client, with the folder open, on a server with SORT.
 * @param query The search, as imapflow takes it (compiled by imapflow's searchCompiler, never spliced as text).
 * @return A promise of the UIDs, newest arrival first; false when the command failed (the server refused it) while
 *   the connection stayed usable, or the server sent no SORT response. It rejects with the command's error when the
 *   connection is no longer usable, and as searchCompiler throws (a criterion that needs an extension the server
 *   lacks; the tools' criteria need none).
 */
async function sortByArrival(client: ImapFlow, query: SearchObject): Promise<number[] | false> {
	const everything = !Object.keys(query).length || (Object.keys(query).length === 1 && query.all);
	let criteria: SearchAttribute[] = everything ? [{ type: "ATOM", value: "ALL" }] : searchCompiler(client, query);
	// SORT always names a charset, without SEARCH's CHARSET keyword. A group (a list) has no type, so it isn't one.
	const first = criteria[0];
	if (!Array.isArray(first) && first?.type === "ATOM" && /^CHARSET$/i.test(String(first.value)))
		criteria = criteria.slice(2);
	const uids = new Set<number>();
	let answered = false;
	let response: { next: () => void };
	try {
		// exec is imapflow's own, left out of its published types (ExecClient).
		response = await (client as ImapFlow & ExecClient).exec(
			"UID SORT",
			[
				[
					{ type: "ATOM", value: "REVERSE" },
					{ type: "ATOM", value: "ARRIVAL" },
				],
				{ type: "ATOM", value: "UTF-8" },
				...criteria,
			],
			{
				untagged: {
					SORT: async (untagged) => {
						answered = true;
						for (const n of untagged?.numbers || (untagged?.attributes || []).map((a) => Number(a?.value))) {
							if (uids.size >= EXPANDED_RANGE_LIMIT) break;
							if (isValidSequenceValue(n)) uids.add(n);
						}
					},
				},
			},
		);
	} catch (err) {
		if (!client.usable) throw err;
		return false;
	}
	response.next();
	return answered ? [...uids] : false;
}

/**
 * Without SORT: the matches (`uids`, ascending) that can be among the folder's `limit` newest by arrival, newest first
 * (B12, CO5), as { newest, byUid }. byUid: the dates couldn't all be fetched, so the matches are newest by UID instead,
 * as in 2.1 (the caller lists the folder in folders_by_uid). With a scan (has_attachment, or unanswered with more
 * matches than checkEveryMatch takes) the scan goes on past
 * `limit`, so every match's INTERNALDATE is fetched and counts against the scan budget; a folder whose matches, plus
 * `limit` structure checks, are more than the budget has left is taken by UID, its newest scanned as far as the budget
 * goes (D25; R2.2, SE2). One with at most `limit` matches needs no dates: all are scanned, and it is taken by UID only
 * when they are more than the budget has left. Otherwise only the dates
 * that can matter are fetched: the `limit` highest UIDs' dates give the oldest of them, D, so the folder's `limit`
 * newest all arrived on or after D, and a second SEARCH with SINCE two days before D (SINCE ignores the time and zone)
 * finds every candidate; more than `dateLimit` dates in all: by UID. All fit: every match is a candidate, and with
 * has_attachment all are scanned, so no date is needed.
 *
 * @param client The connected client, with `folder` open.
 * @param folder The open folder's name, for searchUids' error.
 * @param query The search (with the hiding rules applied); a `since` it has already on or after SINCE's date is kept,
 *   and no second SEARCH is sent.
 * @param uids The folder's matches, ascending.
 * @param limit The most messages listed.
 * @param scan The call's scan state; undefined when the matches need no scan (or were all checked).
 * @param dateLimit The most dates fetched for the folder without a scan.
 * @return A promise of `{ newest, byUid }`. It rejects as fetchByUid and searchUids reject.
 */
async function newestByArrival(
	client: Pick<ImapFlow, "fetchAll" | "search">,
	folder: string,
	query: SearchObject,
	uids: readonly number[],
	limit: number,
	scan: MatchScan | undefined,
	dateLimit: number,
): Promise<ArrivalOrder> {
	// Newest by UID, built only on the paths that use it.
	const reversed = (byUid: boolean): ArrivalOrder => ({ newest: [...uids].reverse(), byUid });
	if (scan) {
		if (uids.length <= limit) return reversed(uids.length > scan.remaining);
		// The dates must leave at least `limit` structure checks, or a folder whose matches just fit the budget would be
		// listed as searched with nothing checked (R2.2, SE2, CO1): it is taken by UID instead and checked as far as the
		// budget goes.
		if (uids.length + limit > scan.remaining) return reversed(true);
		scan.remaining -= uids.length;
		return { newest: newestFirst(uids, await arrivalTimes(client, uids)), byUid: false };
	}
	if (uids.length <= limit) return reversed(false);
	if (limit > dateLimit) return reversed(true);
	const times = await arrivalTimes(client, uids.slice(-limit));
	let candidates = uids;
	if (times.size === limit) {
		const since = new Date(Math.min(...times.values()) - 2 * DAY_MS);
		// An unset since compares false (undefined >= a date), so the SEARCH is sent, as it was.
		if (!(query.since !== undefined && query.since >= since)) {
			const { all, ...criteria } = query;
			const found = new Set(await searchUids(client, { ...criteria, since }, folder));
			candidates = uids.filter((u) => found.has(u));
		}
	}
	const missing = candidates.filter((u) => !times.has(u));
	if (times.size + missing.length > dateLimit) return reversed(true);
	for (const [uid, t] of await arrivalTimes(client, missing)) times.set(uid, t);
	return { newest: newestFirst(candidates, times), byUid: false };
}

/**
 * The `limit` most recently received messages matching `query` in `folder`, newest first, fetched with LIST_FETCH:
 * by UID (which follows arrival order, B6) or, with `byDate` (all_folders: older mail moved in has new UIDs, B12
 * CO5), by arrival date (sortByArrival, else newestByArrival). The folder is opened read-only. With `scan`, the
 * matches are checked first: all of them when checkEveryMatch takes them, else in that order until `limit` are found.
 * total is the number of matches (those checked and kept, when all were);
 * byUid: with `byDate`, the folder's dates couldn't all be fetched (the scan budget, or `dateLimit`), so its matches
 * were taken newest by UID instead. SORT is asked only of a folder of at most `sortLimit` messages. `rules` (B24,
 * hidingRules): the messages they hide are left out of the search itself, and hidden counts how many each hid.
 *
 * @param client The connected client.
 * @param folder The folder to open (read-only) and search.
 * @param allMatches The search before the hiding rules.
 * @param limit The most messages listed.
 * @param scan The call's scan state, or undefined with nothing to check.
 * @param options `byDate` (default false), `dateLimit` (default DATE_FETCH_LIMIT), `sortLimit` (default
 *   SORT_MESSAGE_LIMIT) and `rules` (default none).
 * @return A promise of `{ total, msgs, byUid, hidden }`, msgs newest UID first. It rejects as mailboxOpen (a folder
 *   that can't be opened), searchUids (the refusal names the folder), fetchByUid and sortByArrival reject.
 */
async function folderMatches(
	client: ImapFlow,
	folder: string,
	allMatches: SearchObject,
	limit: number,
	scan: MatchScan | undefined,
	{ byDate = false, dateLimit = DATE_FETCH_LIMIT, sortLimit = SORT_MESSAGE_LIMIT, rules = [] }: MatchOptions = {},
): Promise<FolderMatches> {
	const box = await client.mailboxOpen(folder, { readOnly: true });
	const query = shownOnly(allMatches, rules);
	const hidden = await hiddenCounts(client, folder, allMatches, rules);
	const sortable = byDate && hasCap(client, "SORT") && !(box?.exists > sortLimit);
	const sorted = sortable ? await sortByArrival(client, query) : false;
	const matches = sorted || (await searchUids(client, query, folder)).sort((a, b) => a - b);
	const checked = scan && (await checkEveryMatch(client, matches, scan));
	const uids = checked ?? matches;
	const unchecked = checked ? undefined : scan;
	let newest = uids;
	let byUid = false;
	if (!sorted) {
		if (byDate) ({ newest, byUid } = await newestByArrival(client, folder, query, uids, limit, unchecked, dateLimit));
		else newest = [...uids].reverse();
	}
	const wanted = unchecked ? await scanMatches(client, newest, limit, unchecked) : newest.slice(0, limit);
	// Only the UIDs asked for, once each (fetchByUid): an unsolicited FETCH is never listed (2.3 audit, ST1).
	const msgs = await fetchByUid(client, wanted, LIST_FETCH);
	msgs.sort((a, b) => b.uid - a.uid);
	return { total: uids.length, msgs, byUid, hidden };
}

/**
 * How many messages a listing found: total_matches when it is known; else what the scan checked, and whether the cap
 * stopped it.
 *
 * @param scan The call's scan state, or undefined with nothing to check.
 * @param total The matches, which count only when every one was checked (or none had to be).
 * @return `total_matches`; or `scanned`, with `scan_limit_reached: true` when capped and `structure_unavailable` when
 *   any was unknown.
 */
const matchCounts = (scan: MatchScan | undefined, total: number): MatchCounts =>
	!scan || scan.exact
		? { total_matches: total }
		: {
				scanned: scan.scanned,
				...(scan.capped ? { scan_limit_reached: true } : {}),
				...(scan.unknown ? { structure_unavailable: scan.unknown } : {}),
			};

/**
 * One folder's listing, newest first: total_matches (or, with a scan that didn't check every match, scanned instead,
 * since only the scanned messages are known), and each message summarized, with its preview unless previews is false. With `rules` (B24)
 * the hidden messages are left out and counted (ignored_hidden, automated_hidden); `format` "compact" gives the
 * messages as lines (present). The folder is opened read-only and previews are fetched with BODY.PEEK, so nothing is
 * marked read.
 *
 * @param client The connected client.
 * @param folder The folder to list.
 * @param query The search, as imapflow takes it.
 * @param limit The most messages listed.
 * @param options `previews` (default true), `scan` (matchScan's), `rules` (default none) and `format`.
 * @return A promise of the listing. It rejects as folderMatches and fetchPreviews reject, and with TypeError when
 *   `options` is null.
 */
export async function listMessages(
	client: ImapFlow,
	folder: string,
	query: SearchObject,
	limit: number,
	{ previews = true, scan, rules = [], format }: ListOptions = {},
): Promise<FolderListing> {
	const { total, msgs, hidden } = await folderMatches(client, folder, query, limit, scan, { rules });
	return {
		...matchCounts(scan, total),
		...hidden,
		...(await presentFolder(client, msgs, { previews, format })),
	};
}

/**
 * One folder's messages (open), newest first as given, presented with their previews unless previews is false.
 *
 * @param client The connected client, with the messages' folder open.
 * @param msgs The fetched messages, newest first.
 * @param options `previews` and `format`, as present takes them.
 * @return A promise of present's result. It rejects as fetchPreviews rejects.
 */
async function presentFolder(
	client: FetchClient,
	msgs: readonly FetchMessageObject[],
	{ previews, format }: { previews: boolean; format: ListingFormat | undefined },
): Promise<Presented> {
	const shown = previews && msgs.length ? await fetchPreviews(client, msgs) : null;
	return present(
		msgs.map((msg) => ({ msg, preview: shown ? (shown.get(msg.uid) ?? "") : undefined })),
		{ format, previews },
	);
}

/**
 * list_emails with new_only (B23): one folder's listing, as listMessages gives it, but compared with a stored UID.
 * The folder is opened read-only and `after(box)` is given what imapflow reports of it (path, uidValidity, uidNext),
 * returning the stored UID to compare with, or null (no usable entry: the folder's newest `limit` matches by UID, as
 * listMessages lists them). With a stored UID only the matches above it are kept: the search asks for `<stored+1>:*`,
 * and since `N:*` also returns the folder's last message when its UID is below N, every UID is checked again here.
 * When more than `limit` are new, the oldest `limit` are listed (newest first, as always) with moreNew, so marking
 * them checked never passes over a message the client wasn't shown. `baseline`: also give the folder's highest UID
 * (UIDNEXT - 1, else from a search), for a first mark. `rules` and `format` as for listMessages (B24): the hidden
 * messages are left out of the new ones and counted among them; listed gives the UIDs listed, for the mark. With
 * `scan` the matches are checked first: all of them when checkEveryMatch takes them, else in the order listed until
 * `limit` are found (with a stored UID one more, which tells whether more are new). The range is sent only in the
 * SEARCH; every FETCH names the UIDs the SEARCH returned.
 *
 * @param client The connected client.
 * @param folder The folder to open (read-only) and list.
 * @param allMatches The search before the hiding rules.
 * @param limit The most messages listed.
 * @param options `previews` (default true), `after` (required), `baseline` (default false), `scan` (matchScan's),
 *   `rules` (default none) and `format`.
 * @return A promise of `{ box, stored, counts, moreNew, highest, hidden, listed, shown }`: imapflow's folder, the
 *   stored UID or null, the number of (new) matches or what the scan checked, whether more than `limit` were new, the baseline (undefined
 *   without `baseline` or with a stored UID), the hidden counts (0 each when the stored UID is MAX_UID or above, with
 *   no SEARCH sent), the UIDs listed and the presented messages. It rejects with TypeError when `options` is missing
 *   or `after` isn't a function, with what `after` throws, and as mailboxOpen, searchUids, fetchByUid and
 *   fetchPreviews reject.
 */
export async function listMessagesAfter(
	client: Pick<ImapFlow, "mailboxOpen" | "search" | "fetchAll">,
	folder: string,
	allMatches: SearchObject,
	limit: number,
	{ previews = true, after, baseline = false, scan, rules = [], format }: AfterOptions,
): Promise<AfterListing> {
	const box = await client.mailboxOpen(folder, { readOnly: true });
	// As the folder was opened: a message that arrives later has a UID at or above it.
	const next = box?.uidNext;
	const stored = after(box);
	// The first mark's baseline, taken before the listing: UIDNEXT - 1, else (no UIDNEXT, or one past what a UID can be,
	// from a broken server) the highest UID a search finds now. A message that arrives later is above it, so it is
	// either listed or left new, never marked unseen.
	let top: number | undefined;
	if (baseline && stored === null) {
		top =
			Number.isSafeInteger(next) && next >= 1 && next - 1 <= MAX_UID
				? next - 1
				: (await searchUids(client, { all: true }, folder)).reduce((m, u) => Math.max(m, u), 0);
	}
	const query = shownOnly(allMatches, rules);
	// In the order they are listed up to `limit`: the newest first, or with a stored UID the oldest.
	let uids: number[];
	let hidden: HiddenCounts;
	if (stored === null) {
		uids = (await searchUids(client, query, folder)).sort((a, b) => b - a);
		hidden = await hiddenCounts(client, folder, allMatches, rules);
	} else {
		const above = { uid: `${stored + 1}:*` };
		const found = stored >= MAX_UID ? [] : await searchUids(client, { ...query, ...above }, folder);
		uids = found.filter((u) => u > stored).sort((a, b) => a - b);
		hidden =
			stored >= MAX_UID
				? Object.fromEntries(rules.map((r) => [r.count, 0]))
				: await hiddenCounts(client, folder, { ...allMatches, ...above }, rules, (u) => u > stored);
	}
	if (scan) {
		uids =
			(await checkEveryMatch(client, uids, scan)) ??
			(await scanMatches(client, uids, stored === null ? limit : limit + 1, scan));
	}
	const wanted = uids.slice(0, limit).sort((a, b) => a - b);
	const moreNew = stored !== null && uids.length > limit;
	// Only the UIDs asked for, once each (fetchByUid): listed, highest and the mark come from these rows alone, so an
	// unsolicited FETCH during the command (another client flagging a newer message) never moves the mark past mail
	// not listed (2.3 audit, ST1).
	const msgs = await fetchByUid(client, wanted, LIST_FETCH);
	msgs.sort((a, b) => b.uid - a.uid);
	let highest: number | undefined;
	if (top !== undefined) {
		// A message listed that arrived after the baseline was taken is above it: the baseline is never below what the
		// client was shown.
		highest = msgs.reduce((m, msg) => Math.max(m, msg.uid), top);
	}
	return {
		box,
		stored,
		counts: matchCounts(scan, uids.length),
		moreNew,
		highest,
		hidden,
		listed: msgs.map((m) => m.uid),
		shown: await presentFolder(client, msgs, { previews, format }),
	};
}

/**
 * A message's arrival time: its INTERNALDATE, else its envelope's Date, else 0.
 *
 * @param msg The fetched message (its internalDate and envelope date are read).
 * @return The time in milliseconds; 0 without a date or for one that isn't valid. Throws TypeError when `msg` is null
 *   or undefined.
 */
export const arrival = (msg: Pick<FetchMessageObject, "internalDate" | "envelope">): number => {
	const t = new Date(msg.internalDate ?? msg.envelope?.date ?? 0).getTime();
	return Number.isNaN(t) ? 0 : t;
};

/**
 * The folders an all-folder search covers: every selectable folder except Trash and Junk (by special use, which
 * imapflow also infers from common names, or IMAP_TRASH_FOLDER), INBOX first, at most MAX_SEARCH_FOLDERS.
 *
 * @param client The connected client.
 * @param config The account's config (its Trash override is read).
 * @return A promise of the folders' paths and `more` (true when more than MAX_SEARCH_FOLDERS were left out). It
 *   rejects as imapflow's list rejects.
 */
async function searchableFolders(
	client: Pick<ImapFlow, "list">,
	config: Pick<AccountConfig, "folders">,
): Promise<{ folders: string[]; more: boolean }> {
	const boxes = (await client.list()).filter(
		(b) =>
			!hasFlag(b.flags, "\\Noselect") &&
			!hasFlag(b.flags, "\\NonExistent") &&
			b.specialUse !== "\\Trash" &&
			b.specialUse !== "\\Junk" &&
			b.path !== config.folders.trash,
	);
	const isInbox = (b: { path: string }): boolean => String(b.path).toUpperCase() === "INBOX";
	const ordered = [...boxes.filter(isInbox), ...boxes.filter((b) => !isInbox(b))].map((b) => b.path);
	return { folders: ordered.slice(0, MAX_SEARCH_FOLDERS), more: ordered.length > MAX_SEARCH_FOLDERS };
}

/**
 * search_emails with all_folders: each folder's newest `limit` matches by arrival date (folderMatches with byDate;
 * opened read-only), merged newest first by internal date (then folder order, then UID), `limit` of them returned
 * with their folder. A message that is in more
 * than one folder (Gmail's labels and All Mail) is shown once per From/Subject/Date, by Message-ID, from the copy that
 * arrived first among those read (B20); a copy that differs in From, Subject or Date is listed too, and each listed
 * copy of that ID carries duplicate_message_id.
 * A folder that can't be opened or searched is listed in folders_failed, never shown as "no matches"; a lost
 * connection still fails the call. Previews are fetched only for the messages returned. total_matches adds up each
 * folder's matches, so a message in several folders counts once in each; duplicates_skipped counts the copies left out
 * of the messages listed. With has_attachment, or with unanswered from the first folder with more matches than
 * checkEveryMatch takes on, the scan budget is spent folder by folder in that order (on a server without SORT each
 * folder's dates count against it too); the folders it never reached are listed in folders_not_scanned, not
 * folders_searched. A folder whose dates couldn't all be fetched (more matches than the budget has left, D25, or, without
 * a scan, more dates than DATE_FETCH_LIMIT) gives its newest by UID, as in 2.1, and is listed in folders_by_uid
 * as well as folders_searched. `rules` and `format` as for listMessages (B24): each count is the sum over the folders
 * searched; a folder whose hidden count can't be searched fails as any search does, never shown unfiltered.
 *
 * @param client The connected client.
 * @param config The account's config (its Trash override, and the tests' dateFetchLimit and sortMessageLimit).
 * @param query The search, as imapflow takes it.
 * @param limit The most messages listed, over all folders.
 * @param options `previews` (default true), `scan` (matchScan's), `rules` (default none) and `format`.
 * @return A promise of the listing. It rejects as searchableFolders rejects; with a folder's error when the
 *   connection is no longer usable after it; as mailboxOpen and fetchPreviews reject for the previews; and with
 *   TypeError when `options` is null.
 */
export async function searchAllFolders(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders" | "dateFetchLimit" | "sortMessageLimit">,
	query: SearchObject,
	limit: number,
	{ previews = true, scan, rules = [], format }: ListOptions = {},
): Promise<AllFoldersListing> {
	const { folders, more } = await searchableFolders(client, config);
	const candidates: Candidate[] = [];
	const searched: string[] = [];
	const failed: FolderFailure[] = [];
	const notScanned: string[] = [];
	const byUid: string[] = [];
	const hidden: Record<string, number> = Object.fromEntries(rules.map((r) => [r.count, 0]));
	let total = 0;
	for (const [order, folder] of folders.entries()) {
		if (scan && !scan.exact && scan.remaining <= 0) {
			scan.capped = true;
			notScanned.push(folder);
			continue;
		}
		let found: FolderMatches;
		try {
			found = await folderMatches(client, folder, query, limit, scan, {
				byDate: true,
				dateLimit: config.dateFetchLimit ?? DATE_FETCH_LIMIT,
				sortLimit: config.sortMessageLimit ?? SORT_MESSAGE_LIMIT,
				rules,
			});
		} catch (err) {
			if (!client.usable) throw err;
			failed.push({ folder, error: getErrorMessage(err) });
			continue;
		}
		searched.push(folder);
		if (found.byUid) byUid.push(folder);
		total += found.total;
		// Each key is a rule's count, which `hidden` was given above.
		for (const [key, n] of Object.entries(found.hidden)) hidden[key]! += n;
		for (const msg of found.msgs) candidates.push({ folder, order, msg });
	}
	// One entry per Message-ID, from the copy that arrived first (then folder order, then UID), as get_thread does
	// (R2.2, SE1; B20): a stranger who reuses an ID learns it only once the real message exists, so a later copy never
	// stands in for the owner's. A copy with a listed copy's From, Subject and Date (copyShape: Gmail's labels) is left
	// out and counted; one that differs matched the search too, so it is listed, as is any later copy of the same shape
	// once, and every listed copy of that ID is flagged. "First" is among the copies read: each folder gave only its
	// `limit` newest matches.
	candidates.sort((a, b) => arrival(a.msg) - arrival(b.msg) || a.order - b.order || a.msg.uid - b.msg.uid);
	const groups = new Map<string, Map<string, Candidate>>();
	const kept: Candidate[] = [];
	for (const c of candidates) {
		const id = messageIdOf(c.msg);
		if (id) {
			if (!groups.has(id)) groups.set(id, new Map());
			const shapes = groups.get(id)!;
			const shape = copyShape(c.msg);
			const same = shapes.get(shape);
			if (same) {
				// Every candidate put in shapes was given copies (0) below before the next is read.
				same.copies!++;
				continue;
			}
			shapes.set(shape, c);
			// The second shape flags both; each later one only itself (the earlier ones are flagged already)
			if (shapes.size === 2) for (const listed of shapes.values()) listed.duplicate = true;
			else if (shapes.size > 2) c.duplicate = true;
		}
		c.copies = 0;
		kept.push(c);
	}
	kept.sort((a, b) => arrival(b.msg) - arrival(a.msg) || a.order - b.order || b.msg.uid - a.msg.uid);
	const chosen = kept.slice(0, limit);
	// The copies left out of the messages listed (those of a message past `limit` are not counted, as before). Every
	// kept candidate was given copies above.
	const duplicates = chosen.reduce((n, c) => n + c.copies!, 0);
	const shown = new Map<string, Map<number, string>>();
	if (previews) {
		for (const folder of new Set(chosen.map((c) => c.folder))) {
			const msgs = chosen.filter((c) => c.folder === folder).map((c) => c.msg);
			await client.mailboxOpen(folder, { readOnly: true });
			shown.set(folder, await fetchPreviews(client, msgs));
		}
	}
	return {
		folders_searched: searched,
		...(more ? { folder_limit_reached: true } : {}),
		...(failed.length ? { folders_failed: failed } : {}),
		...(notScanned.length ? { folders_not_scanned: notScanned } : {}),
		...(byUid.length ? { folders_by_uid: byUid } : {}),
		...matchCounts(scan, total),
		...hidden,
		...(duplicates ? { duplicates_skipped: duplicates } : {}),
		...present(
			chosen.map((c) => ({
				msg: c.msg,
				folder: c.folder,
				preview: previews ? (shown.get(c.folder)?.get(c.msg.uid) ?? "") : undefined,
				duplicate: c.duplicate,
			})),
			{ format, previews, folders: true },
		),
	};
}
