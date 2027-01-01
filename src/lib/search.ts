/**
 * IMAP Email MCP Server (Enterprise Fork): listing and search: one folder's newest matches, the all-folder merge by
 * arrival. What the server's search can't check is checked by matchScan.ts.
 *
 * @license MIT
 */

import type {
	FetchMessageObject,
	FetchQueryObject,
	ImapFlow,
	ImapResponse,
	ListResponse,
	MailboxObject,
	SearchObject,
} from "imapflow";
import type { SearchAttribute } from "imapflow/lib/search-compiler.js";
// imapflow's SEARCH criteria and its SEARCH answer's limits (package export ./lib/*.js), for all_folders' UID SORT
// (B12, CO5)
import { EXPANDED_RANGE_LIMIT, isValidSequenceValue } from "imapflow/lib/tools.js";
import { searchCompiler } from "imapflow/lib/search-compiler.js";
import { specialUse } from "imapflow/lib/special-use.js";

import type { AccountConfig, ListingFormat } from "../types/index.ts";
import { AUTOMATED_FIELDS, AUTOMATED_SEARCH, bulkKind, headerFields, type BulkKind } from "./automated.ts";
import { compactList } from "./compact.ts";
import { ownSearchAddresses } from "./compose.ts";
import { MAX_UID } from "./constants.ts";
import { getErrorMessage } from "./errors.ts";
import { openFolder } from "./folderCommands.ts";
import {
	hasFlag,
	isoDate,
	LISTED_ADDRESSES,
	MAX_LISTED_SUBJECT,
	MAX_RAW_DATE,
	shortAddresses,
	shortText,
} from "./format.ts";
import { hasCap, listedFolder, searchUids } from "./imapClient.ts";
import { DATE_BATCH, type MatchCounts, matchScan, type MatchScan } from "./matchScan.ts";
import { copyShape, messageIdOf } from "./messageIds.ts";
import { isAskingToWait } from "./refusals.ts";
import { readListedPreviews } from "./listedPreviews.ts";
import { fetchByUid, fetchPreviews, hasAttachments, messageParts } from "./messageParts.ts";
import { messageTexts, type ShownText, type TextOptions } from "./messageTexts.ts";
import { listShared, ownerOf } from "./sharedFolders.ts";

/** The client fetchByUid and fetchPreviews FETCH with: imapflow's, of which only fetchAll is used. */
type FetchClient = Pick<ImapFlow, "fetchAll">;

/** The client a folder's messages are presented with: FetchClient, and what messageTexts uses. */
type PresentClient = Parameters<typeof messageTexts>[0];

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
type ListedMessage = Pick<FetchMessageObject, "uid" | "envelope" | "flags" | "bodyStructure"> & BulkMark;

/** What fetchListed keeps of a message's headers: what kind of bulk mail it is; undefined for other mail (B84). */
export type BulkMark = { bulk?: BulkKind | undefined };

/** summarize's options: the folder (an all-folder search) and the preview, each given only when it applies. */
type SummaryOptions = { folder?: string | undefined; preview?: string | undefined };

/**
 * One listed message as the JSON listing gives it (summarize). The envelope's text is the sender's: untrusted data.
 * `folder`, `has_attachments`, `bulk` and `preview` are present only when they apply.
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
	bulk?: BulkKind;
	preview?: string;
};

/** The fields a listed message gains from include_text (B81): none without it. */
type TextFields = ShownText | Record<never, never>;

/**
 * A message of the JSON listing's `messages`: its summary, duplicate_message_id (true) only when it is set, and
 * include_text's fields.
 */
type ListedSummary = Summary & { duplicate_message_id?: true } & TextFields;

/** An entry of a compact listing's `texts`: the message's UID, its folder (an all-folder search), and its text's fields. */
type ListedText = { uid: number; folder?: string } & TextFields;

/**
 * One row of a listing for present: the fetched message, its folder (an all-folder search), its preview (undefined
 * without previews), whether another listed copy has its Message-ID but differs (searchAllFolders), and include_text's
 * fields (undefined without it).
 */
type ListingRow = {
	msg: FetchMessageObject;
	folder?: string | undefined;
	preview: string | undefined;
	duplicate?: boolean | undefined;
	text?: ShownText | undefined;
};

/** present's options: the result's format (default json), the preview column, and the folder column. */
type PresentOptions = {
	format?: ListingFormat | undefined;
	previews?: boolean | undefined;
	folders?: boolean | undefined;
};

/**
 * A listing's messages as the result gives them: `messages`, one summary each, or compactList's lines with, for
 * include_text, `texts` beside them. text_budget_reached only when it was.
 */
type Presented = { text_budget_reached?: true } & (
	(ReturnType<typeof compactList> & { texts?: ListedText[] }) | { messages: ListedSummary[] }
);

/** A hiding rule's count key in the result (B24): how many IGNORE_SENDERS or hide_automated hid. */
type HiddenCount = "ignored_hidden" | "automated_hidden";

/** One hiding rule (hidingRules): its count key, and the criteria any one of which hides a message. */
type HidingRule = { count: HiddenCount; any: SearchObject[] };

/** How many messages each rule hid, by its count key: present only for the rules given. */
type HiddenCounts = Partial<Record<HiddenCount, number>>;

/** hidingRules' options: the call's include_ignored (default false) and hide_automated (unset: the account's). */
type HidingOptions = { includeIgnored?: boolean | undefined; hideAutomated?: boolean | undefined };

/**
 * A folder's matches in the order they are listed, whether they are newest by UID instead of by arrival, and how many more were
 * found gone when their dates were asked for.
 */
type ArrivalOrder = { newest: number[]; byUid: boolean; gone: number };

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

/** listMessages' and searchAllFolders' options: previews (default true), the call's scan, rules, format and include_text's options. */
type ListOptions = {
	previews?: boolean | undefined;
	scan?: MatchScan | undefined;
	rules?: readonly HidingRule[] | undefined;
	format?: ListingFormat | undefined;
	text?: TextOptions | undefined;
};

/** searchAllFolders' options: listMessages', and whether folders outside the account's own tree are searched too (default false). */
type AllFoldersOptions = ListOptions & { shared?: boolean | undefined };

/** The folders an all-folder search covers, whether there were more, and how many shared ones it leaves out. */
type SearchedFolders = { folders: string[]; more: boolean; sharedSkipped: number };

/** One folder's listing (listMessages): total_matches or the scan's counts, the hidden counts, the messages. */
type FolderListing = MatchCounts & HiddenCounts & Presented;

/**
 * listMessagesAfter's options: previews (default true); `after`, given the folder as opened, returns the stored UID
 * to compare with or null; `baseline` (default false) also gives the folder's highest UID; the call's scan, rules,
 * format and include_text's options.
 */
type AfterOptions = {
	previews?: boolean | undefined;
	scan?: MatchScan | undefined;
	after: (box: MailboxObject) => number | null;
	baseline?: boolean | undefined;
	rules?: readonly HidingRule[] | undefined;
	format?: ListingFormat | undefined;
	text?: TextOptions | undefined;
};

/** listMessagesAfter's result, for tools/read.ts's listNew (see listMessagesAfter). */
type AfterListing = {
	box: MailboxObject;
	stored: number | null;
	counts: MatchCounts;
	moreNew: boolean;
	passedTo: number | undefined;
	highest: number | undefined;
	hidden: HiddenCounts;
	listed: number[];
	shown: Presented;
};

/** A folder an all-folder search couldn't open or search, and its error's message (imapflow's errors carry text). */
type FolderFailure = { folder: string; error: unknown };

/**
 * One folder's fetched message in an all-folder search, with the folder's place in the order, as it is merged. `others` are its
 * copies in other folders, which aren't listed.
 */
type Candidate = {
	folder: string;
	order: number;
	msg: FetchMessageObject;
	duplicate?: boolean;
	others?: Candidate[];
	preview?: string;
	newest?: number;
};

/** searchAllFolders' result (see searchAllFolders): each key with `?` present only when it applies. */
type AllFoldersListing = {
	folders_searched: string[];
	folder_limit_reached?: true;
	shared_folders_skipped?: number;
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
 * The envelope's fields are the sender's text, passed on as data, each cut to a length no ordinary message has, so that
 * one message can't make a listing too long to use.
 *
 * @param msg The fetched message (its uid, envelope, flags, bodyStructure and bulk are read).
 * @param options `folder` and `preview`, each added only when not undefined.
 * @return The summary: uid, folder, date (isoDate's), from and to (shortAddresses'), subject, flags (a copy, `[]`
 *   without flags), seen, flagged, has_attachments, bulk and preview. Throws TypeError when `msg` is null or undefined, or
 *   `options` is null; imapflow's rows and this module's calls never are.
 */
export function summarize(msg: ListedMessage, { folder, preview }: SummaryOptions = {}): Summary {
	const e = msg.envelope || {};
	return {
		uid: msg.uid,
		...(folder !== undefined ? { folder } : {}),
		date: shortText(isoDate(e.date), MAX_RAW_DATE),
		from: shortAddresses(e.from, LISTED_ADDRESSES),
		to: shortAddresses(e.to, LISTED_ADDRESSES),
		subject: shortText(e.subject, MAX_LISTED_SUBJECT),
		flags: msg.flags ? [...msg.flags] : [],
		seen: hasFlag(msg.flags, "\\Seen"),
		flagged: hasFlag(msg.flags, "\\Flagged"),
		...(msg.bodyStructure ? { has_attachments: hasAttachments(messageParts(msg.bodyStructure)) } : {}),
		...(msg.bulk ? { bulk: msg.bulk } : {}),
		...(preview !== undefined ? { preview } : {}),
	};
}

/**
 * A listing's messages as the result gives them (B24): `rows` newest first, each `{ msg, folder, preview, duplicate }`
 * (preview undefined without previews), as `messages` (each summarized, with duplicate_message_id where set) or, with
 * format "compact", as compactList's `format`, `columns` and `lines`. `folders`: an all-folder search. The texts of
 * include_text (B81) are in each message, or with "compact" in `texts`, in the lines' order: never in a line.
 *
 * @param rows The listed messages, newest first.
 * @param options `format` (default "json"), `previews` (default true) and `folders` (default false).
 * @return `{ messages }`, or compactList's result (and `texts`, when there are any) for format "compact"; any other
 *   format gives `messages`.
 */
function present(
	rows: readonly ListingRow[],
	{ format = "json", previews = true, folders = false }: PresentOptions = {},
): Presented {
	const listed = rows.map((r) => ({ ...r, summary: summarize(r.msg, { folder: r.folder, preview: r.preview }) }));
	if (format === "compact") {
		const texts = listed
			.filter((r) => r.text)
			.map((r) => ({ uid: r.msg.uid, ...(folders ? { folder: r.folder } : {}), ...r.text }) as ListedText);
		return { ...compactList(listed, { previews, folders }), ...(texts.length ? { texts } : {}) };
	}
	return {
		messages: listed.map((r) => ({
			...r.summary,
			...(r.duplicate ? { duplicate_message_id: true } : {}),
			...r.text,
		})),
	};
}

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
	if (hideAutomated ?? config.hideAutomated) rules.push({ count: "automated_hidden", any: AUTOMATED_SEARCH });
	return rules;
}

/**
 * What one account's listing hides and checks, for the server it is connected to: hidingRules' part goes into the
 * server's search, matchScan's is checked here. Automated mail is hidden by the search, except on Gmail (X-GM-EXT-1):
 * it refuses HEADER List-Id "", and takes over 45 seconds for the other headers in a mailbox of 60,000 emails, so there
 * the scan reads the headers of the matches (B98).
 *
 * @param client The connected client: its capabilities are read.
 * @param config The account's config, as hidingRules and matchScan read it.
 * @param options hidingRules' options, and matchScan's `want` and `unanswered`.
 * @return The listing's `scan` (new, for one call; undefined with nothing to check here) and `rules`. Throws as
 *   matchScan throws.
 */
export function listingChecks(
	client: ImapFlow,
	config: Parameters<typeof hidingRules>[0] & Parameters<typeof matchScan>[0],
	{ want, unanswered, includeIgnored, hideAutomated }: HidingOptions & Parameters<typeof matchScan>[1],
): { scan: MatchScan | undefined; rules: HidingRule[] } {
	const hide = hideAutomated ?? config.hideAutomated;
	const here = hide && hasCap(client, "X-GM-EXT-1");
	return {
		scan: matchScan(config, { want, unanswered, hideAutomated: here }),
		rules: hidingRules(config, { includeIgnored, hideAutomated: hide && !here }),
	};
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
	const { or, ...rest } = query;
	// A search has one `or`, which the rule takes. The query's own (keywords) stays in it as "not none of these".
	const all: SearchObject = or ? { ...rest, not: { or: [...(rest.not ? [rest.not] : []), { not: { or } }] } } : rest;
	for (const rule of rules)
		counts[rule.count] = (await searchUids(client, { ...all, or: rule.any }, folder)).filter(keep).length;
	return counts;
}

/** The most folders an all_folders search searches. */
export const MAX_SEARCH_FOLDERS = 100;

/** What a listing fetches per message: the summary's fields, the structure for has_attachments, the date for merging, the headers for bulk. */
export const LIST_FETCH: FetchQueryObject = {
	uid: true,
	envelope: true,
	flags: true,
	bodyStructure: true,
	internalDate: true,
	headers: AUTOMATED_FIELDS,
};

/**
 * Fetch messages for a listing (LIST_FETCH). Their headers are dropped once read: they can be long, and a call may hold the
 * messages of many folders.
 *
 * @param client The connected client, with the folder open.
 * @param uids The UIDs to fetch.
 * @return A promise of the messages with their `bulk`, as fetchByUid gives them: only the UIDs asked for, once each. It rejects as
 *   fetchByUid rejects.
 */
async function fetchListed(
	client: Parameters<typeof fetchByUid>[0],
	uids: readonly number[],
): Promise<(FetchMessageObject & BulkMark)[]> {
	const rows = await fetchByUid(client, uids, LIST_FETCH);
	return rows.map(({ headers, ...row }) => ({ ...row, bulk: bulkKind(headerFields({ headers })) }));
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
 *   connection is no longer usable or the server asks to wait, and as searchCompiler throws (a criterion that needs an extension the server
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
					/** Collects the UIDs of an untagged SORT response, up to EXPANDED_RANGE_LIMIT in all. */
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
		// A server that asks to wait isn't asked for the same in another way.
		if (!client.usable || isAskingToWait(err)) throw err;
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
 * @return A promise of `{ newest, byUid, gone }`. It rejects as fetchByUid and searchUids reject.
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
	/** Every match, the highest UID first: a function, so it is built only on the paths that use it. */
	const reversed = (byUid: boolean): ArrivalOrder => ({ newest: [...uids].reverse(), byUid, gone: 0 });
	if (scan) {
		if (uids.length <= limit) return reversed(!scan.covers(uids.length));
		// The dates must leave at least `limit` structure checks, or a folder whose matches just fit the budget would be
		// listed as searched with nothing checked (R2.2, SE2, CO1): it is taken by UID instead and checked as far as the
		// budget goes.
		if (!scan.takeDates(uids.length, limit)) return reversed(true);
		const newest = newestFirst(uids, await arrivalTimes(client, uids));
		return { newest, byUid: false, gone: uids.length - newest.length };
	}
	if (uids.length <= limit) return reversed(false);
	if (limit > dateLimit) return reversed(true);
	const times = await arrivalTimes(client, uids.slice(-limit));
	let candidates = uids;
	// Those of the newest that the second search no longer has: they were there when their dates were asked for.
	let left = 0;
	if (times.size === limit) {
		const since = new Date(Math.min(...times.values()) - 2 * DAY_MS);
		// An unset since compares false (undefined >= a date), so the SEARCH is sent, as it was.
		if (!(query.since !== undefined && query.since >= since)) {
			const { all, ...criteria } = query;
			const found = new Set(await searchUids(client, { ...criteria, since }, folder));
			candidates = uids.filter((u) => found.has(u));
			left = [...times.keys()].filter((u) => !found.has(u)).length;
		}
	}
	const missing = candidates.filter((u) => !times.has(u));
	if (times.size + missing.length > dateLimit) return reversed(true);
	for (const [uid, t] of await arrivalTimes(client, missing)) times.set(uid, t);
	const newest = newestFirst(candidates, times);
	return { newest, byUid: false, gone: left + candidates.length - newest.length };
}

/**
 * How many of the emails asked for are gone: another program took them after the search, so they aren't counted either.
 *
 * @param wanted The UIDs asked for.
 * @param msgs What the server gave.
 * @return Their number.
 */
const goneOf = (wanted: readonly number[], msgs: readonly unknown[]): number => wanted.length - msgs.length;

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
	const box = await openFolder(client, folder, { readOnly: true });
	const query = shownOnly(allMatches, rules);
	const hidden = await hiddenCounts(client, folder, allMatches, rules);
	const sortable = byDate && hasCap(client, "SORT") && !(box?.exists > sortLimit);
	const sorted = sortable ? await sortByArrival(client, query) : false;
	const matches = sorted || (await searchUids(client, query, folder)).sort((a, b) => a - b);
	const checked = scan && (await scan.checkEveryMatch(client, matches));
	const uids = checked ?? matches;
	const unchecked = checked ? undefined : scan;
	let newest = uids;
	let byUid = false;
	let gone = 0;
	if (!sorted) {
		if (byDate)
			({ newest, byUid, gone } = await newestByArrival(client, folder, query, uids, limit, unchecked, dateLimit));
		else newest = [...uids].reverse();
	}
	const wanted = unchecked ? await unchecked.scanMatches(client, newest, limit) : newest.slice(0, limit);
	// Only the UIDs asked for, once each (fetchByUid): an unsolicited FETCH is never listed (2.3 audit, ST1).
	const msgs = await fetchListed(client, wanted);
	msgs.sort((a, b) => b.uid - a.uid);
	return { total: uids.length - gone - goneOf(wanted, msgs), msgs, byUid, hidden };
}

/**
 * How many messages a listing found: total_matches, or a scan's own answer (MatchScan's matchCounts).
 *
 * @param scan The call's scan, or undefined with nothing to check.
 * @param total The matches, which count only when every one was checked (or none had to be).
 * @return `total_matches`, or what the scan checked.
 */
const matchCounts = (scan: MatchScan | undefined, total: number): MatchCounts =>
	scan ? scan.matchCounts(total) : { total_matches: total };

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
 * @param options `previews` (default true), `scan` (matchScan's), `rules` (default none), `format` and `text`
 *   (include_text's options; undefined without).
 * @return A promise of the listing. It rejects as folderMatches, fetchPreviews and messageTexts reject, and with
 *   TypeError when `options` is null.
 */
export async function listMessages(
	client: ImapFlow,
	folder: string,
	query: SearchObject,
	limit: number,
	{ previews = true, scan, rules = [], format, text }: ListOptions = {},
): Promise<FolderListing> {
	const { total, msgs, hidden } = await folderMatches(client, folder, query, limit, scan, { rules });
	const { gone, shown } = await presentFolder(client, folder, msgs, { previews, format, text });
	return { ...matchCounts(scan, total - gone), ...hidden, ...shown };
}

/**
 * One folder's messages (open), newest first as given, presented with their previews unless previews is false, and
 * with include_text their texts. One that is gone before its preview is read is left out.
 *
 * @param client The connected client, with the messages' folder open.
 * @param folder That folder: messageTexts opens it again, read-only.
 * @param msgs The fetched messages, newest first.
 * @param options `previews` and `format`, as present takes them, and `text`, include_text's options.
 * @return A promise of `shown`, present's result, and `gone`, how many were left out. It rejects as fetchPreviews and
 *   messageTexts reject.
 */
async function presentFolder(
	client: PresentClient,
	folder: string,
	msgs: readonly FetchMessageObject[],
	{ previews, format, text }: Pick<ListOptions, "format" | "text"> & { previews: boolean },
): Promise<{ gone: number; shown: Presented }> {
	const shown = previews && msgs.length ? await fetchPreviews(client, msgs) : null;
	const entries = msgs.filter((msg) => !shown || shown.has(msg.uid)).map((msg) => ({ folder, msg }));
	const texts = text ? await messageTexts(client, entries, text) : null;
	return {
		gone: msgs.length - entries.length,
		shown: {
			...(texts?.reached ? { text_budget_reached: true } : {}),
			...present(
				entries.map((entry) => ({
					msg: entry.msg,
					preview: shown?.get(entry.msg.uid),
					text: texts?.shown.get(entry),
				})),
				{ format, previews },
			),
		},
	};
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
 *   `rules` (default none), `format` and `text` (include_text's options; undefined without).
 * @return A promise of `{ box, stored, counts, moreNew, passedTo, highest, hidden, listed, shown }`: imapflow's folder, the
 *   stored UID or null, the number of (new) matches or what the scan checked, whether more are new than were listed or
 *   hidden, with a stored UID the scan's passedTo (up to there every new message was listed, or hidden and counted), the baseline (undefined
 *   without `baseline` or with a stored UID), the hidden counts (0 each when the stored UID is MAX_UID or above, with
 *   no SEARCH sent), the UIDs listed and the presented messages. It rejects with TypeError when `options` is missing
 *   or `after` isn't a function, with what `after` throws, and as mailboxOpen, searchUids, fetchByUid,
 *   fetchPreviews and messageTexts reject.
 */
export async function listMessagesAfter(
	client: PresentClient & Pick<ImapFlow, "search">,
	folder: string,
	allMatches: SearchObject,
	limit: number,
	{ previews = true, after, baseline = false, scan, rules = [], format, text }: AfterOptions,
): Promise<AfterListing> {
	const box = await openFolder(client, folder, { readOnly: true });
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
			(await scan.checkEveryMatch(client, uids)) ??
			(await scan.scanMatches(client, uids, stored === null ? limit : limit + 1));
	}
	const wanted = uids.slice(0, limit).sort((a, b) => a - b);
	// Hiding automated mail here (Gmail), the budget may end before the new messages do: those after passedTo are new too.
	const passedTo = stored !== null ? scan?.passedTo() : undefined;
	const moreNew = stored !== null && (uids.length > limit || passedTo !== undefined);
	// Only the UIDs asked for, once each (fetchByUid): listed, highest and the mark come from these rows alone, so an
	// unsolicited FETCH during the command (another client flagging a newer message) never moves the mark past mail
	// not listed (2.3 audit, ST1).
	const msgs = await fetchListed(client, wanted);
	msgs.sort((a, b) => b.uid - a.uid);
	let highest: number | undefined;
	if (top !== undefined) {
		// A message listed that arrived after the baseline was taken is above it: the baseline is never below what the
		// client was shown.
		highest = msgs.reduce((m, msg) => Math.max(m, msg.uid), top);
	}
	const { gone, shown } = await presentFolder(client, folder, msgs, { previews, format, text });
	return {
		box,
		stored,
		counts: matchCounts(scan, uids.length - goneOf(wanted, msgs) - gone),
		moreNew,
		passedTo,
		highest,
		hidden,
		listed: msgs.map((m) => m.uid),
		shown,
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
 * imapflow also infers from common names, or IMAP_TRASH_FOLDER), INBOX first, at most MAX_SEARCH_FOLDERS. Folders outside
 * the account's own tree (sharedFolders.ts) come last, and only when they are asked for: there can be very many.
 *
 * @param client The connected client.
 * @param config The account's config (its Trash override is read).
 * @param shared Whether to search the folders outside the account's own tree too.
 * @return A promise of the folders' paths, `more` (true when more than MAX_SEARCH_FOLDERS were left out) and
 *   `sharedSkipped`, how many shared folders were left out, of those that the server lists with the account's own. It
 *   rejects as imapflow's list, listedFolder and listShared reject.
 */
export async function searchableFolders(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders">,
	shared: boolean,
): Promise<SearchedFolders> {
	const listed = await client.list();
	// A shared folder whose path also means one of the account's own can't be opened (listShared).
	const others = shared
		? (await listShared(client, listed)).filter(({ isClear }) => isClear).map(({ box }) => box)
		: listed.filter((b) => ownerOf(client, b.path) !== undefined);
	const { trash } = config.folders;
	// The setting may name Trash without the server's prefix, or in another case, as a delete also takes it.
	const trashPath = trash
		? await listedFolder(client, [...new Set([...listed, ...others].map((b) => b.path))], trash)
		: undefined;
	/** Whether a folder can be opened and isn't Trash or Junk, by the use given or by any of its flags: imapflow gives one use. */
	const isSearched = (b: ListResponse, use: string | null | undefined): boolean =>
		!hasFlag(b.flags, "\\Noselect") &&
		!hasFlag(b.flags, "\\NonExistent") &&
		use !== "\\Trash" &&
		use !== "\\Junk" &&
		!hasFlag(b.flags, "\\Trash") &&
		!hasFlag(b.flags, "\\Junk") &&
		b.path !== trashPath;
	const boxes = listed.filter((b) => ownerOf(client, b.path) === undefined && isSearched(b, b.specialUse));
	// Only the account's own have a special use in the list, so for the others each one's flags and name are asked.
	const chosen = others.filter((b) => isSearched(b, specialUse(true, b).flag));
	/** Whether a folder is INBOX, a name that counts in any case. */
	const isInbox = (b: { path: string }): boolean => String(b.path).toUpperCase() === "INBOX";
	const ordered = [...boxes.filter(isInbox), ...boxes.filter((b) => !isInbox(b)), ...(shared ? chosen : [])].map(
		(b) => b.path,
	);
	return {
		folders: ordered.slice(0, MAX_SEARCH_FOLDERS),
		more: ordered.length > MAX_SEARCH_FOLDERS,
		sharedSkipped: shared ? 0 : chosen.length,
	};
}

/**
 * search_emails with all_folders: each folder's newest `limit` matches by arrival date (folderMatches with byDate;
 * opened read-only), merged newest first by internal date (then folder order, then UID), `limit` of them returned
 * with their folder. A message that is in more
 * than one folder (Gmail's labels and All Mail) is shown once per From/Subject/Date, by Message-ID, from the copy that
 * arrived first among those read (B20); a copy that differs in From, Subject or Date is listed too, and each listed
 * copy of that ID carries duplicate_message_id.
 * A folder that can't be opened or searched is listed in folders_failed, never shown as "no matches"; a lost
 * connection still fails the call. Previews and texts are fetched only for the messages returned. total_matches adds up each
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
 * @param options `previews` (default true), `scan` (matchScan's), `rules` (default none), `format`, `text` (include_text's
 *   options; undefined without), and `shared` (default false): whether folders outside the account's own tree are searched too.
 * @return A promise of the listing. It rejects as searchableFolders rejects; with a folder's error when the
 *   connection is no longer usable after it; as readListedPreviews rejects; as messageTexts
 *   rejects; and with
 *   TypeError when `options` is null.
 */
export async function searchAllFolders(
	client: ImapFlow,
	config: Pick<AccountConfig, "folders" | "dateFetchLimit" | "sortMessageLimit">,
	query: SearchObject,
	limit: number,
	{ previews = true, scan, rules = [], format, text, shared = false }: AllFoldersOptions = {},
): Promise<AllFoldersListing> {
	const { folders, more, sharedSkipped } = await searchableFolders(client, config, shared);
	const candidates: Candidate[] = [];
	const searched: string[] = [];
	const failed: FolderFailure[] = [];
	const notScanned: string[] = [];
	const byUid: string[] = [];
	const hidden: Record<string, number> = Object.fromEntries(rules.map((r) => [r.count, 0]));
	let total = 0;
	for (const [order, folder] of folders.entries()) {
		if (scan?.stopIfSpent()) {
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
				// Every candidate put in shapes was given others below before the next is read.
				same.others!.push(c);
				same.newest = arrival(c.msg);
				continue;
			}
			shapes.set(shape, c);
			// The second shape flags both; each later one only itself (the earlier ones are flagged already)
			if (shapes.size === 2) for (const listed of shapes.values()) listed.duplicate = true;
			else if (shapes.size > 2) c.duplicate = true;
		}
		c.others = [];
		c.newest = arrival(c.msg);
		kept.push(c);
	}
	// By the newest of its copies, which is the last one read above: placed by the first one's age, an email that has just
	// arrived in a second folder would be past `limit`, and nothing would say so (B113).
	kept.sort((a, b) => b.newest! - a.newest! || a.order - b.order || b.msg.uid - a.msg.uid);
	let chosen = kept.slice(0, limit);
	if (previews) {
		// One that is gone since is left out, and not counted. Copies, like what is past `limit`, count as the search found them.
		const { listed, gone } = await readListedPreviews(client, chosen);
		total -= gone;
		chosen = listed;
	}
	// The copies left out of the messages listed (those of a message past `limit` are not counted, as before). Every
	// kept candidate was given others above.
	const duplicates = chosen.reduce((n, c) => n + c.others!.length, 0);
	const texts = text ? await messageTexts(client, chosen, text) : null;
	return {
		folders_searched: searched,
		...(more ? { folder_limit_reached: true } : {}),
		...(sharedSkipped ? { shared_folders_skipped: sharedSkipped } : {}),
		...(failed.length ? { folders_failed: failed } : {}),
		...(notScanned.length ? { folders_not_scanned: notScanned } : {}),
		...(byUid.length ? { folders_by_uid: byUid } : {}),
		...matchCounts(scan, total),
		...hidden,
		...(duplicates ? { duplicates_skipped: duplicates } : {}),
		...(texts?.reached ? { text_budget_reached: true } : {}),
		...present(
			chosen.map((c) => ({
				msg: c.msg,
				folder: c.folder,
				preview: c.preview,
				duplicate: c.duplicate,
				text: texts?.shown.get(c),
			})),
			{ format, previews, folders: true },
		),
	};
}
