/**
 * IMAP Email MCP Server (Enterprise Fork): the read group's tools (B16): list_folders, list_emails, get_email,
 * search_emails, get_thread, sender_stats, check_account.
 *
 * @license MIT
 */

import type { ImapFlow, SearchObject } from "imapflow";
import { z } from "zod";

import type {
	AccountConfig,
	AccountRead,
	ArgsOf,
	Config,
	Fits,
	ListingFormat,
	ToolConfig,
	ToolSpec,
} from "../../types/index.ts";
import { type AccountCheck, checkAccount } from "../accountCheck.ts";
import { findFolders, markChecked, readState, serverId } from "../checkState.ts";
import { COMPACT_PREVIEW_CHARS } from "../compact.ts";
import { accountName } from "../config.ts";
import { ImapError, InputError } from "../errors.ts";
import { type FolderEntry, listFolders, MAX_KEYWORD_FOLDERS } from "../folderList.ts";
import {
	MAX_LINK_IDS,
	MAX_SUBJECT_SCAN,
	MAX_THREAD_IDS,
	MAX_THREAD_SCAN,
	MAX_THREAD_SEARCHES,
} from "../headerThread.ts";
import { withImap } from "../imapClient.ts";
import { type KeywordFilter, type KeywordForm, keywordForm, parseKeywords, withKeywords } from "../keywords.ts";
import { ATTACHMENT_SCAN_LIMIT, SCAN_BATCH } from "../matchScan.ts";
import { MAX_READ_MIB, publicMessage, readMessage } from "../message.ts";
import { MAX_LISTED_TEXT_BYTES, type TextOptions } from "../messageTexts.ts";
import { findByMessageId, type LookupNotes, parseMessageId } from "../messageLookup.ts";
import {
	type hidingRules,
	listingChecks,
	listMessages,
	listMessagesAfter,
	MAX_SEARCH_FOLDERS,
	searchAllFolders,
	unansweredQuery,
} from "../search.ts";
import { bulkMail, type BulkMail, senderChecks, type SenderChecks } from "../senderChecks.ts";
import { countSenders, MAX_SENDERS, SENDER_SCAN_LIMIT, type SenderGroup, type SenderStats } from "../senderStats.ts";
import { MAX_THREAD, readThread } from "../thread.ts";
import { MAX_TRIM_CHARS } from "../trim.ts";
import {
	MAX_SEARCH_TEXT,
	optionalBool,
	optionalString,
	parseDate,
	parseFolder,
	parseLimit,
	parseUid,
	parseWindow,
	searchText,
	textArg,
} from "../validation.ts";
import {
	failedFolders,
	folderProp,
	keywordsProp,
	limitProp,
	LISTED,
	listedMessage,
	onlyTrue,
	previewsProp,
	switchProp,
	textProp,
	uidProp,
	UNTRUSTED,
	windowInput,
	windowProps,
} from "./common.ts";

/** What hidingHint reads of the config: an account's own IGNORE_SENDERS, or several accounts' anyIgnoreSenders. */
type HidingHintConfig = Pick<ToolConfig, "ignoreSenders" | "anyIgnoreSenders">;

/** What unansweredHint reads of the config: whether there is more than one account. */
type UnansweredHintConfig = Pick<ToolConfig, "severalAccounts">;

/** What the tool descriptions and schemas read of MAX_BODY_CHARS. */
type BodyCharsConfig = Pick<ToolConfig, "maxBodyChars">;

/**
 * What readTools reads of the config: IMAP_STATE_DIR (a path, or whether it is set with several accounts), the ignore
 * list's two forms (hidingHint), whether there are several accounts and MAX_BODY_CHARS.
 */
type ReadToolsConfig = Pick<ToolConfig, "stateDir"> & HidingHintConfig & UnansweredHintConfig & BodyCharsConfig;

/** What a listing hides for one call (hidingRules' options): include_ignored and hide_automated, both always given. */
type HidingOptions = Required<NonNullable<Parameters<typeof hidingRules>[1]>>;

/** The arguments list_emails and search_emails share (listingOptions): what is hidden, the format, and include_text's options. */
type ListingOptions = HidingOptions & { format: ListingFormat; text: TextOptions | undefined };

/** What unansweredQuery reads of an account's config: its own addresses. */
type OwnAddressConfig = Parameters<typeof unansweredQuery>[1];

/** listMessagesAfter's result: what a new_only listing found. */
type AfterListing = Awaited<ReturnType<typeof listMessagesAfter>>;

/** Why no stored UID could be compared with: no entry for this folder on this server, or a changed UIDVALIDITY. */
type NewestReason = "first_check" | "uidvalidity_changed";

/** listNew's options: list_emails' previews, mark_checked, unanswered, keywords, what is hidden, the format, and include_text's. */
type NewOptions = {
	previews: boolean;
	mark: boolean;
	unanswered: boolean;
	words: KeywordFilter;
	hiding: HidingOptions;
	format: ListingFormat;
	text: TextOptions | undefined;
};

/**
 * The opened folder as listNew checks it: imapflow types both as always there, but a server may give no UIDVALIDITY
 * (imapflow then leaves it out, or false), so both are read as unknown.
 */
type ReportedFolder = { uidValidity?: unknown; path?: unknown };

/**
 * What listNew learns once the folder is open: why the listing is the newest instead of the new (null: it is the new),
 * the UIDVALIDITY and folder key a mark is stored under, and what the server keeps for keywords.
 */
type FolderCheck = { form: KeywordForm; reason: NewestReason | null; uidvalidity: string; key: string };

/** What the server took the keywords of a search for, only when there were some. */
type KeywordsAs = { keywords_as?: KeywordForm };

/** One folder's listing with its name (list_emails without new_only, search_emails without all_folders). */
type FolderMessages = { folder: string } & KeywordsAs & Awaited<ReturnType<typeof listMessages>>;

/**
 * list_emails' result with new_only: the listing, and exactly one of `first_check` (true), `uidvalidity_changed` (true)
 * and `stored_uid` (the UID the mail was compared with). `more_new`, `marked_checked_uid` (the UID stored) and
 * `state_warning` are present only when they apply.
 */
type NewMessages = {
	folder: string;
	new_only: true;
	first_check?: true;
	uidvalidity_changed?: true;
	stored_uid?: number;
	more_new?: true;
	marked_checked_uid?: number;
	state_warning?: string;
} & KeywordsAs &
	AfterListing["counts"] &
	AfterListing["hidden"] &
	AfterListing["shown"];

/** list_emails' result: with new_only (`new_only: true`), or the folder's newest. */
type EmailsResult = Fits<NewMessages | (FolderMessages & { new_only?: never }), typeof LIST_EMAILS_OUTPUT>;

/** search_emails' result: one folder's, or with all_folders every folder's (`folders_searched`, no `folder`). */
type SearchResult = Fits<
	| (FolderMessages & { folders_searched?: never })
	| (Awaited<ReturnType<typeof searchAllFolders>> & KeywordsAs & { folder?: never }),
	typeof SEARCH_EMAILS_OUTPUT
>;

/** get_email's result: the message, without mailparser's own object. */
type EmailResult = ReturnType<typeof publicMessage> & SenderChecks & BulkMail & LookupNotes;

/** get_thread's result: the conversation. */
type ThreadResult = Fits<Awaited<ReturnType<typeof readThread>>, typeof GET_THREAD_OUTPUT>;

/** list_folders' arguments (untrusted). */
type ListFoldersArgs = ArgsOf<typeof LIST_FOLDERS_INPUT>;

/** list_emails' arguments (untrusted). */
type ListEmailsArgs = ArgsOf<typeof LIST_EMAILS_INPUT>;

/** search_emails' arguments (untrusted). */
type SearchEmailsArgs = ArgsOf<typeof SEARCH_EMAILS_INPUT>;

/** The arguments list_emails and search_emails share that parseFormat and listingOptions read (untrusted). */
type ListingArgs = Pick<
	ListEmailsArgs & SearchEmailsArgs,
	"include_ignored" | "hide_automated" | "format" | "include_text" | "trim"
>;

/** sender_stats' arguments (untrusted). */
type SenderStatsArgs = ArgsOf<typeof SENDER_STATS_INPUT>;

/** check_account's arguments: none. */
const CHECK_ACCOUNT_INPUT = z.object({});

/** An AccountRead's result (types/index.ts) whose `read` resolves to a known type. */
type CheckedRead<T> = Omit<ReturnType<AccountRead>, "read"> & { read: (config: AccountConfig) => Promise<T> };

/**
 * accountReads' type: each an AccountRead whose result is known. Of the server's config, list_emails and search_emails read
 * MAX_BODY_CHARS, and list_emails also IMAP_STATE_DIR.
 */
type AccountReads = {
	list_folders: (args: ListFoldersArgs) => CheckedRead<FolderEntry[]>;
	list_emails: (args: ListEmailsArgs, server: Pick<Config, "stateDir" | "maxBodyChars">) => CheckedRead<EmailsResult>;
	search_emails: (args: SearchEmailsArgs, server: Pick<Config, "maxBodyChars">) => CheckedRead<SearchResult>;
	sender_stats: (args: SenderStatsArgs) => CheckedRead<SenderStats>;
	check_account: () => CheckedRead<AccountCheck>;
};

/** list_emails' description with IMAP_STATE_DIR set (B23). */
const NEW_ONLY_HINT =
	" new_only: true lists only the messages that arrived since this account's folder was last marked checked: those " +
	"whose UID is above stored_uid, with the other filters applied. When more than limit are new, the oldest limit of " +
	"them are listed (still newest first) with more_new: true: mark them checked and call again for the next page. With " +
	"no stored entry (or one for another mailbox under this account name) the result is the newest limit, with " +
	"first_check: true; when the folder's UIDVALIDITY changed (its UIDs were renumbered), the newest limit with " +
	"uidvalidity_changed: true. mark_checked: true (only with new_only; not with unseen_only, the dates, unanswered, keywords or without_keywords, " +
	"which would pass over the new mail they leave out) then stores the highest UID listed (with scan_limit_reached, the " +
	"last one checked), or on a first check or a UIDVALIDITY change the folder's highest UID as the baseline, and gives it " +
	"as marked_checked_uid: only mail the ignore list or hide_automated hid (counted) is passed over. Without mark_checked the next call lists the same " +
	"messages again. The state is a local file (IMAP_STATE_DIR): nothing is changed on the mail server and nothing is " +
	"marked read. state_warning means the file was corrupt and treated as empty; a write that fails is an error saying " +
	"nothing was marked.";

/** list_emails' new_only and mark_checked, only with IMAP_STATE_DIR (B23). */
const NEW_ONLY_PROPS = {
	new_only: switchProp("Only the messages that arrived since this folder was last marked checked (default false)"),
	mark_checked: switchProp(
		"With new_only: true, after listing, mark the folder checked up to the highest UID listed (default false)",
	),
};

/**
 * list_emails' and search_emails' word on hiding and the compact format (B24, D33). The ignore list's sentence only
 * when an account has IGNORE_SENDERS (2.3 audit, CO1: docs/reference/configuration.md has the rest): the single account's own list, or with
 * several accounts toolView's anyIgnoreSenders.
 *
 * @param config The tool list's config.
 * @return The sentences, with a leading space: IGNORE_SENDERS' only when the list isn't empty or anyIgnoreSenders is
 *   set, then hide_automated's and format's.
 */
const hidingHint = (config: HidingHintConfig): string =>
	(config.ignoreSenders?.length || config.anyIgnoreSenders
		? " The account's IGNORE_SENDERS (From substrings the user set) leaves those senders' mail out before limit, " +
			"counted in ignored_hidden; include_ignored: true shows it."
		: "") +
	" hide_automated: true (or the account's HIDE_AUTOMATED) leaves out mailing-list, bulk and auto-submitted mail, " +
	"counted in automated_hidden; false shows it. On Gmail this is checked here: when more than " +
	`${ATTACHMENT_SCAN_LIMIT.toLocaleString("en-US")} messages would need checking, not all of them may be, folder by folder, ` +
	"and the result can give scanned instead of total_matches (scan_limit_reached: true when the check stopped before " +
	"limit were found), with automated_hidden counting only those scanned. " +
	'format: "compact" replaces messages with columns (their names) and lines, one tab-separated line per ' +
	"message (date in UTC; flags S seen, F flagged, A answered, D draft, @ " +
	`attachments, N newsletter, M automated; preview cut at ${COMPACT_PREVIEW_CHARS} characters), each field made one line.`;

/**
 * list_emails' and search_emails' word on unanswered (B25, D33), with several accounts also on the other accounts' mail
 * (B67), which is checked here.
 *
 * @param config The tool list's config.
 * @return The sentences, with a leading space.
 */
const unansweredHint = (config: UnansweredHintConfig): string =>
	" unanswered: true lists only mail without \\Answered, not a draft and not from your own addresses (matched as " +
	"SEARCH FROM matches, a substring), in the server's search before limit. A reply sent from a client that doesn't set " +
	"\\Answered still shows as unanswered." +
	(config.severalAccounts
		? " Mail from your other accounts' addresses is left out too, checked here by From: when more than " +
			`${ATTACHMENT_SCAN_LIMIT.toLocaleString("en-US")} messages would need checking, only the newest are, until limit ` +
			"are found, and the result gives scanned instead of total_matches (scan_limit_reached: true when the check " +
			"stopped before limit were found)."
		: "");

/** list_emails' and search_emails' word on keywords (B79). */
const KEYWORDS_HINT =
	" keywords and without_keywords look for the marks that mark_email's add_keywords sets, also in each message's flags; on Gmail " +
	"for its labels, which are its folders. keywords_as says which: imap_keywords or gmail_labels.";

/** What trim cuts and never cuts (B26, D33), for get_email's description; get_thread's refers to it. */
const TRIM_RULES =
	'the quoted history at the end (> lines and the "On … wrote:" above them; quoted lines with the sender\'s own text ' +
	'below them stay, kept_inline_quotes: true), Outlook header blocks ("From: … Sent: … Subject: …", "-----Original ' +
	'Message-----") and all below them, a signature ("-- ", or a short block after a sign-off such as "Thanks,") and ' +
	'mobile footers ("Sent from my …"). A forward\'s text is never cut. trimmed counts the characters cut by kind, ' +
	"text_untrimmed_chars is the whole text's length, and trim_skipped says why nothing was cut (\"nothing would be " +
	`left", "a forwarded message", "too long to trim": over ${MAX_TRIM_CHARS.toLocaleString("en-US")} characters). The HTML is never trimmed`;

/** The caveat every trimmed text carries: the rules read the sender's text, so it can hide some of its own. */
const TRIM_CAVEAT =
	"A message can make its own text look like quoted history, so a trimmed text may hide some of what its sender wrote, never anything else.";

/** What get_email and get_thread say about senderChecks' fields (B76). */
const SENDER_CHECKS_HINT =
	"authentication has the receiving mail server's own SPF, DKIM and DMARC results, or says why there are none; a result other " +
	"than pass is a reason for care, not proof, and a pass only shows which domain sent the email, not that it is honest. " +
	"reply_to_domain_differs and unsubscribe_domain_differs mean that answers or unsubscribing go to another domain than " +
	"From's, which is common in newsletters. spam is what the mail server's filter said (is_spam, its score, the threshold from " +
	"which it is spam; scl is Microsoft's level): a low score proves nothing. ";

/** get_email's word on mail whose text alone doesn't say what it is (B85). */
const KINDS_HINT =
	'encrypted ("smime" or "pgp"): this server decrypts nothing, so the text is missing or unreadable. no_text says why there is none. ' +
	"body_from_attached_message: true means that the email has no text of its own, and this is the text of the email attached to it. " +
	"delivery_status is a bounce's report: recipient, action (failed, delayed, ...), status and diagnostic; anyone can write one. ";

/** get_email's word on bulk mail (B84). */
const BULK_HINT =
	'bulk: "newsletter" or "automated" is there when the headers say so. unsubscribe has the addresses the sender gives for it (https, ' +
	"mailto; one_click: true when a POST of List-Unsubscribe=One-Click to the https one is enough). They come from the sender and are untrusted, and this server never uses them. ";

/** get_email's word on message_id (B77). */
const MESSAGE_ID_HINT =
	"message_id finds the email in any folder that search_emails searches with all_folders, also after it was moved; its " +
	"folder and uid are in the result. When several have the ID, the one that arrived first is read and also_in lists the " +
	"others (also_in_not_listed counts more). duplicate_message_id: true means that one of them has a different From, Subject " +
	"or Date: anyone can send an email with an ID that another has. folders_failed, folder_limit_reached and matches_not_checked: " +
	"some folders or emails weren't checked, so an earlier one may be there. An ID with quotes, backslashes or letters outside " +
	"ASCII, or of over 900 characters, can't be looked for: use uid and folder. ";

/** get_email's word on trim (B26). */
const GET_EMAIL_TRIM_HINT =
	`trim: true cuts what replies repeat from the text: ${TRIM_RULES}; trim: false (the default) shows it all. ${TRIM_CAVEAT} ` +
	"With trim, offset and the text_* window fields count in the trimmed text. ";

/** MAX_LISTED_TEXT_BYTES as the descriptions write it. */
const MAX_LISTED_TEXT_MIB = `${MAX_LISTED_TEXT_BYTES / (1024 * 1024)} MiB`;

/**
 * get_thread's, list_emails' and search_emails' word on include_text (B26, B81).
 *
 * @param config The tool list's config: MAX_BODY_CHARS, the budget the texts share.
 * @return The sentences, with a leading space.
 */
const includeTextHint = (config: BodyCharsConfig): string =>
	" include_text: true adds each listed message's text, read and trimmed as get_email's trim: true does (trim: false " +
	`for the whole texts). ${TRIM_CAVEAT} The texts share one budget of MAX_BODY_CHARS (${config.maxBodyChars} ` +
	"characters), filled newest first: the message that overflows it is cut to fit (text_truncated: true), each older " +
	`one gets text_omitted: "result limit", and the result text_budget_reached: true. A message over ${MAX_LISTED_TEXT_MIB} ` +
	'gets text_omitted: "too large", and one that can\'t be read text_omitted: "failed: <why>" (a lost connection fails ' +
	"the call): read those with get_email. html_skipped says why HTML that belongs in a text is missing from it, and has_html " +
	"marks an email without text that has HTML: get_email with include_html gives it.";

/** list_emails' and search_emails' word on where the texts are with format: "compact", and on several accounts (B81). */
const LISTED_TEXTS_HINT =
	' With format: "compact" the texts are in texts (uid, folder with all_folders, and the same fields), in the order of lines. ' +
	"The accounts of one call share the budget, in the order they are read. previews: false saves the previews, which the texts repeat.";

/** include_text and trim (B26, B81). */
const TEXT_PROPS = {
	include_text: switchProp("Also return each message's text (default false); the texts are trimmed unless trim: false"),
	trim: switchProp("With include_text: trim each text (default true); false gives the whole texts"),
};

/** The values format takes. */
const LISTING_FORMATS = ["json", "compact"] as const satisfies readonly ListingFormat[];

/** list_emails' and search_emails' keywords, without_keywords, unanswered, include_ignored, hide_automated, format, include_text and trim (B24, B25, B81). */
const LISTING_PROPS = {
	keywords: keywordsProp("Only mail with any of these keywords (mark_email's add_keywords); on Gmail labels"),
	without_keywords: keywordsProp("Only mail with none of these keywords; on Gmail labels"),
	unanswered: switchProp(
		"Only mail nobody has answered: no \\Answered flag, not a draft, not from your own addresses (default false)",
	),
	include_ignored: switchProp("Also list mail from the account's IGNORE_SENDERS (default false)"),
	hide_automated: switchProp(
		"Leave out automated mail (mailing lists, newsletters, auto-replies); default the account's HIDE_AUTOMATED, else false",
	),
	format: z
		.enum(LISTING_FORMATS)
		.describe('"json" (default): an object per message; "compact": one tab-separated line per message, fewer tokens')
		.optional(),
	...TEXT_PROPS,
};

/** The values group_by takes. */
const SENDER_GROUPS = ["address", "domain"] as const satisfies readonly SenderGroup[];

/** list_folders' arguments. */
const LIST_FOLDERS_INPUT = z.object({
	counts: switchProp("Also count each folder's messages and unread messages (default false)"),
	keywords: switchProp("Also list the keywords that each folder's emails can have (default false)"),
});

/** list_emails' arguments; new_only and mark_checked are listed only with IMAP_STATE_DIR. */
const LIST_EMAILS_INPUT = z.object({
	folder: folderProp().optional(),
	limit: limitProp,
	unseen_only: switchProp("Only unread emails"),
	since_date: textProp("Only emails on or after this date (YYYY-MM-DD)"),
	before_date: textProp("Only emails before this date (YYYY-MM-DD)"),
	...previewsProp,
	...NEW_ONLY_PROPS,
	...LISTING_PROPS,
});

/** get_email's arguments (windowInput adds max_chars' description). */
const GET_EMAIL_INPUT = z.object({
	uid: uidProp().optional(),
	folder: folderProp().optional(),
	message_id: textProp("The email's Message-ID, such as <abc@example.com>, instead of uid and folder"),
	include_html: switchProp("Also return the HTML body (default false)"),
	trim: switchProp("Cut the quoted history, header blocks, signature and mobile footer from the text (default false)"),
	...windowProps,
});

/**
 * A search_emails text criterion's schema, as searchText takes it: at most MAX_SEARCH_TEXT characters.
 *
 * @param description The parameter's description.
 * @return A new schema each call.
 */
const criterionProp = (description: string): z.ZodOptional<z.ZodString> =>
	z.string().max(MAX_SEARCH_TEXT).describe(description).optional();

/** search_emails' arguments. */
const SEARCH_EMAILS_INPUT = z.object({
	folder: folderProp("Folder to search (default: INBOX; ignored with all_folders)").optional(),
	subject: criterionProp("Text in the subject"),
	from: criterionProp("Text in the sender"),
	to: criterionProp("Text in the recipients"),
	body: criterionProp("Text in the body"),
	text: criterionProp("Text anywhere in the headers or body"),
	since_date: textProp("On or after this date (YYYY-MM-DD)"),
	before_date: textProp("Before this date (YYYY-MM-DD)"),
	unseen_only: switchProp("Only unread emails"),
	flagged: switchProp("true = only flagged (starred) emails, false = only unflagged"),
	has_attachment: switchProp(
		"true = only emails with an attachment (embedded images don't count), false = only without",
	),
	all_folders: switchProp(
		`Search every selectable folder of the account except Trash and Junk, at most ${MAX_SEARCH_FOLDERS} (default false)`,
	),
	shared_folders: switchProp(
		"Only with all_folders: also search the folders that other users share and public ones, except their Trash and Junk (default false)",
	),
	limit: limitProp,
	...previewsProp,
	...LISTING_PROPS,
});

/** get_thread's arguments. */
const GET_THREAD_INPUT = z.object({
	uid: uidProp(),
	folder: folderProp().optional(),
	previews: switchProp("Include each message's preview (default true); false leaves it out and reads only the headers"),
	...TEXT_PROPS,
});

/** sender_stats' arguments. */
const SENDER_STATS_INPUT = z.object({
	folder: folderProp("Folder to count in (default: INBOX; ignored with all_folders)").optional(),
	all_folders: switchProp("Count in every folder that search_emails searches with all_folders (default false)"),
	since_date: textProp("Only emails on or after this date (YYYY-MM-DD)"),
	before_date: textProp("Only emails before this date (YYYY-MM-DD)"),
	group_by: z
		.enum(SENDER_GROUPS)
		.describe('"address" (default): a count for each From address; "domain": for each domain')
		.optional(),
});

/** What include_text adds to a message (messageTexts). */
const TEXT_OUTPUT = {
	text: z.string().optional(),
	text_truncated: onlyTrue,
	text_omitted: z.string().optional(),
	trimmed: z
		.object({
			quoted: z.int().optional(),
			header_block: z.int().optional(),
			signature: z.int().optional(),
			footer: z.int().optional(),
		})
		.optional(),
	text_untrimmed_chars: z.int().optional(),
	kept_inline_quotes: onlyTrue,
	trim_skipped: z.string().optional(),
	html_skipped: z.string().optional(),
	has_html: onlyTrue,
	encrypted: z.enum(["smime", "pgp"]).optional(),
	no_text: z.string().optional(),
	body_from_attached_message: onlyTrue,
};

/** An entry of a compact listing's `texts` (B81). */
const LISTED_TEXT = z.object({ uid: z.int(), folder: z.string().optional(), ...TEXT_OUTPUT });

/** One message of a read of several folders: with all_folders, and get_thread's. */
const FOUND_MESSAGE = listedMessage.extend({ folder: z.string().optional(), duplicate_message_id: onlyTrue });

/** What list_emails and search_emails both return: what the keywords were taken for, how many messages were hidden, whether the texts reached their limit, and the compact format's fields. */
const LISTING_OUTPUT = {
	keywords_as: z.enum(["imap_keywords", "gmail_labels"]).optional(),
	ignored_hidden: z.int().optional(),
	automated_hidden: z.int().optional(),
	text_budget_reached: onlyTrue,
	format: z.literal("compact").optional(),
	columns: z.array(z.string()).optional(),
	lines: z.array(z.string()).optional(),
	texts: z.array(LISTED_TEXT).optional(),
};

/** What a scan that didn't check every match gives instead of total_matches. */
const SCAN_OUTPUT = { scanned: z.int().optional(), scan_limit_reached: onlyTrue };

/** list_emails' result for one account without new_only: all of it without IMAP_STATE_DIR. */
const FOLDER_OUTPUT = z.object({
	folder: z.string(),
	total_matches: z.int().optional(),
	...SCAN_OUTPUT,
	messages: z.array(listedMessage.extend(TEXT_OUTPUT)).optional(),
	...LISTING_OUTPUT,
});

/** list_emails' result for one account with IMAP_STATE_DIR: new_only's fields too. */
const LIST_EMAILS_OUTPUT = FOLDER_OUTPUT.extend({
	new_only: onlyTrue,
	first_check: onlyTrue,
	uidvalidity_changed: onlyTrue,
	stored_uid: z.int().optional(),
	more_new: onlyTrue,
	marked_checked_uid: z.int().optional(),
	state_warning: z.string().optional(),
});

/** search_emails' result for one account: `folder`, or with all_folders `folders_searched` and the other folder lists. */
const SEARCH_EMAILS_OUTPUT = z.object({
	folder: z.string().optional(),
	folders_searched: z.array(z.string()).optional(),
	folder_limit_reached: onlyTrue,
	shared_folders_skipped: z.int().optional(),
	folders_failed: failedFolders,
	folders_not_scanned: z.array(z.string()).optional(),
	folders_by_uid: z.array(z.string()).optional(),
	total_matches: z.int().optional(),
	...SCAN_OUTPUT,
	structure_unavailable: z.int().optional(),
	duplicates_skipped: z.int().optional(),
	messages: z.array(FOUND_MESSAGE.extend(TEXT_OUTPUT)).optional(),
	...LISTING_OUTPUT,
});

/** What senderChecks gives, in get_thread's messages. */
const SENDER_CHECKS_OUTPUT = {
	authentication: z.union([
		z.string(),
		z.object({
			server: z.string().optional(),
			spf: z.string().optional(),
			dkim: z.string().optional(),
			dmarc: z.string().optional(),
		}),
	]),
	reply_to_domain_differs: onlyTrue,
	unsubscribe_domain_differs: onlyTrue,
	spam: z
		.object({
			is_spam: z.boolean().optional(),
			score: z.number().optional(),
			threshold: z.number().optional(),
			scl: z.number().optional(),
		})
		.optional(),
};

/** get_thread's result; `text` and the fields after it only with include_text. */
const GET_THREAD_OUTPUT = z.object({
	folder: z.string(),
	uid: z.int(),
	method: z.enum(["headers", "gmail_thread_id"]),
	folders_searched: z.array(z.string()),
	folders_failed: failedFolders,
	total: z.int(),
	truncated: onlyTrue,
	links_not_followed: onlyTrue,
	text_budget_reached: onlyTrue,
	messages: z.array(
		FOUND_MESSAGE.extend({
			message_id: z.string().optional(),
			in_reply_to: z.string().optional(),
			...SENDER_CHECKS_OUTPUT,
			...TEXT_OUTPUT,
		}),
	),
});

/**
 * format: "json" (the default) or "compact" (B24).
 *
 * @param args The call's arguments (untrusted); `format` is read.
 * @return The format; "json" when it is absent or null. Throws InputError for any other value.
 */
function parseFormat(args: ListingArgs): ListingFormat {
	const format = optionalString(args, "format");
	if (format === undefined) return "json";
	if (format !== "json" && format !== "compact") throw new InputError('format must be "json" or "compact"');
	return format;
}

/**
 * include_text's options (B26, B81): the texts are trimmed unless trim: false.
 *
 * @param args The call's arguments (untrusted); `include_text` and `trim` are read.
 * @param tool The tool, for the refusal.
 * @param maxBodyChars MAX_BODY_CHARS, the budget the call's texts share.
 * @return The options, with a budget of their own; undefined without include_text. Throws InputError for either that isn't
 *   true or false, and for trim without include_text: true, since it would say nothing.
 */
function textOptions(
	args: Pick<ListingArgs, "include_text" | "trim">,
	tool: "list_emails" | "search_emails" | "get_thread",
	maxBodyChars: number,
): TextOptions | undefined {
	const includeText = optionalBool(args, "include_text") === true;
	const trim = optionalBool(args, "trim");
	if (trim !== undefined && !includeText) {
		throw new InputError(
			`trim needs include_text: true (${tool} returns no text without it; get_email takes trim for one message)`,
		);
	}
	return includeText ? { trim: trim !== false, budget: { left: maxBodyChars } } : undefined;
}

/**
 * One account's read, with the call's text budget as it was before when the read fails: its texts are then not in the
 * result, so they take nothing from the accounts after it.
 *
 * @param text include_text's options, or undefined without it.
 * @param read Reads the account.
 * @return A promise of what `read` gives. It rejects as `read` rejects.
 */
async function withinBudget<T>(text: TextOptions | undefined, read: () => Promise<T>): Promise<T> {
	const left = text?.budget.left;
	try {
		return await read();
	} catch (err) {
		if (text && left !== undefined) text.budget.left = left;
		throw err;
	}
}

/**
 * The B24 and B81 arguments list_emails and search_emails share, checked once before any connection.
 *
 * @param args The call's arguments (untrusted); `include_ignored`, `hide_automated`, `format`, `include_text` and `trim`
 *   are read.
 * @param tool The tool, as textOptions takes it.
 * @param server The server's config: its MAX_BODY_CHARS, which is server-wide.
 * @return `includeIgnored` (false unless true was given), `hideAutomated` (undefined when not given: the account's
 *   HIDE_AUTOMATED decides), `format` and `text` (textOptions). Throws InputError, in that order, for a switch that isn't
 *   true or false, a format parseFormat refuses, and as textOptions throws.
 */
function listingOptions(
	args: ListingArgs,
	tool: "list_emails" | "search_emails",
	server: BodyCharsConfig,
): ListingOptions {
	return {
		includeIgnored: optionalBool(args, "include_ignored") === true,
		hideAutomated: optionalBool(args, "hide_automated"),
		format: parseFormat(args),
		text: textOptions(args, tool, server.maxBodyChars),
	};
}

/**
 * The keywords that list_emails and search_emails look for.
 *
 * @param args The call's arguments (untrusted); `keywords` and `without_keywords` are read.
 * @return The words. Throws InputError as parseKeywords throws.
 */
const keywordFilter = (
	args: Pick<ListEmailsArgs & SearchEmailsArgs, "keywords" | "without_keywords">,
): KeywordFilter => ({
	any: parseKeywords(args, "keywords"),
	none: parseKeywords(args, "without_keywords"),
});

/** Whether a call looks for any keywords. */
const isGiven = (words: KeywordFilter): boolean => words.any.length + words.none.length > 0;

/** What a listing says of its keywords: what the server took them for. Nothing without any. */
const keywordsAs = (client: ImapFlow, words: KeywordFilter): KeywordsAs =>
	isGiven(words) ? { keywords_as: keywordForm(client) } : {};

/**
 * The query one account searches (B25): with unanswered, its own addresses are that account's (unansweredQuery), so a
 * call across accounts leaves out each account's own mail. The other accounts' is left out by matchScan.
 *
 * @param query The search the arguments ask for, the same for every account.
 * @param unanswered Whether unanswered: true was given.
 * @return A function that gives an account's query from its config: `query` itself without unanswered, else
 *   unansweredQuery's new one (which throws TypeError for a null or undefined config).
 */
const accountQuery =
	(query: SearchObject, unanswered: boolean): ((config: OwnAddressConfig) => SearchObject) =>
	(config: OwnAddressConfig): SearchObject =>
		unanswered ? unansweredQuery(query, config) : query;

/**
 * The read group's tool definitions, in this order: list_folders, list_emails, get_email, search_emails, get_thread,
 * sender_stats, check_account. All are read-only. The bounds the descriptions and schemas state are the constants the code applies.
 *
 * @param config The tool list's config. With `stateDir` set, list_emails has new_only and mark_checked and its
 *   description explains them; with an ignore list (hidingHint), list_emails' and search_emails' descriptions say so;
 *   `maxBodyChars` is stated as max_chars' default (get_email) and as include_text's budget (get_thread).
 * @return A new list each call, of the seven definitions. Throws TypeError when `config` is null or undefined.
 */
export function readTools(config: ReadToolsConfig): ToolSpec[] {
	const emailsOutput = config.stateDir ? LIST_EMAILS_OUTPUT : FOLDER_OUTPUT;
	return [
		{
			name: "list_folders",
			description:
				"List the folders in the mailbox, with their special use (Drafts, Sent, Trash, Junk...) where known." +
				" owner marks one outside the account's own folders: other_user (another user shares it) or shared (shared or " +
				"public); every tool that takes a folder takes its path." +
				" counts: true gives each selectable folder messages (all in it) and unseen (the unread ones), without opening " +
				"or changing it: the cheapest way to see where new mail is. A folder that couldn't be counted has counts_error " +
				"with the reason instead, which doesn't mean that it is empty." +
				" keywords: true gives each selectable folder keywords, the marks that mark_email's add_keywords sets, as the mail server lists " +
				`them (keywords_error: why not); it opens each folder read-only, at most ${MAX_KEYWORD_FOLDERS}. On Gmail there are none: labels are the folders.`,
			input: LIST_FOLDERS_INPUT,
			annotations: { readOnlyHint: true },
		},
		{
			name: "list_emails",
			description:
				"List the most recently received emails in a folder. Filters combine." +
				" Newest first by arrival (server UID order), not by the Date header." +
				LISTED +
				includeTextHint(config) +
				LISTED_TEXTS_HINT +
				(config.stateDir ? NEW_ONLY_HINT : "") +
				KEYWORDS_HINT +
				unansweredHint(config) +
				hidingHint(config) +
				UNTRUSTED,
			input: config.stateDir ? LIST_EMAILS_INPUT : LIST_EMAILS_INPUT.omit({ new_only: true, mark_checked: true }),
			output: emailsOutput,
			annotations: { readOnlyHint: true },
		},
		{
			name: "get_email",
			description:
				"Read one email by its uid and folder, or by its message_id: headers, plain text and attachments (index, filename, type, size; embedded: true for an " +
				"image shown inside the HTML rather than attached; body_part: true for a further text part shown as part of the " +
				"text or HTML; signature: true for a signed message's signature; delivery_status: true for a bounce's report; none of those is an attachment, though " +
				"each can be saved by index; when the server gives no message structure the list is " +
				"mailparser's, without index or embedded, so an embedded image then shows as an attachment). Long bodies come in windows of max_chars: " +
				"when text_truncated is true, call again with offset = text_next_offset. With include_html the HTML is " +
				"windowed separately (html_offset = html_next_offset), so a call returns up to max_chars of each. " +
				"text_past_end (or html_past_end) means the offset was at or past the end: the body is text_total_chars long. " +
				"A list of over 100 addresses or attachments is cut, and says how many more there are (+n, attachments_not_listed). " +
				"html_skipped says why HTML that belongs in the text is missing from it; include_html still gives that HTML. " +
				`An email over ${MAX_READ_MIB} is refused (its attachments can still be saved with download_attachment). ` +
				SENDER_CHECKS_HINT +
				KINDS_HINT +
				BULK_HINT +
				MESSAGE_ID_HINT +
				GET_EMAIL_TRIM_HINT +
				"Does not mark it as read." +
				UNTRUSTED,
			input: windowInput(GET_EMAIL_INPUT, config),
			annotations: { readOnlyHint: true },
		},
		{
			name: "search_emails",
			description:
				"Search a folder, or every folder. All given criteria must match." +
				" Newest first by arrival (server UID order), not by the Date header." +
				LISTED +
				` has_attachment can't be searched for on the server: the newest matches are checked ${SCAN_BATCH} at a time, ` +
				`at most ${ATTACHMENT_SCAN_LIMIT.toLocaleString("en-US")} per call; the result then gives scanned instead of ` +
				"total_matches, scan_limit_reached: true when the cap stopped the check before limit were found, and, only " +
				"when there are any, structure_unavailable: <n>, the number of scanned messages the server gave no structure " +
				"for (neither listed nor ruled out)." +
				` all_folders searches every selectable folder of the account except Trash and Junk (at most ${MAX_SEARCH_FOLDERS}), ` +
				"and with shared_folders: true then those outside it, except their Trash and Junk (list_folders' owner; shared_folders_skipped counts any the " +
				"server listed that were left out): " +
				"each message has its folder, the merged list is newest first by received date and limit applies to it " +
				"(each folder gives its limit newest matches by received date, so older mail moved into a folder later does " +
				"not crowd out newer mail), " +
				"folders_searched lists the folders, folders_failed any that could not be searched, folder_limit_reached: " +
				"true says there were more folders, and identical copies of a message in more than one folder (same " +
				"Message-ID) are listed once, from the copy that arrived first among those read (each folder gives only its " +
				"limit newest), so a later copy reusing the ID never replaces it (duplicates_skipped counts the copies left " +
				"out of the messages listed; total_matches counts a match in each folder); a copy that differs in From, " +
				"Subject or Date is listed as well, and every listed copy of that Message-ID carries " +
				"duplicate_message_id: true. With " +
				"has_attachment the scan cap is spent folder by folder, INBOX first: folders_not_scanned lists the folders " +
				"it never reached. Where a folder isn't put in date order by SORT (a server without SORT or that refuses it, " +
				"or a folder of over 500,000 messages), putting its matches in date order counts against the cap too; a " +
				"folder with more than limit matches whose matches, plus limit checks, are more than the cap has left, or with " +
				"more matches than the cap has left, gives its newest by UID instead, " +
				"checked as far as the cap goes, and is listed in folders_by_uid: older mail in it may be missing, and older " +
				"mail moved into it may stand in for newer. Without has_attachment, a folder whose dates are too many to fetch " +
				"is listed there too." +
				includeTextHint(config) +
				LISTED_TEXTS_HINT +
				KEYWORDS_HINT +
				unansweredHint(config) +
				hidingHint(config) +
				UNTRUSTED,
			input: SEARCH_EMAILS_INPUT,
			output: SEARCH_EMAILS_OUTPUT,
			annotations: { readOnlyHint: true },
		},
		{
			name: "get_thread",
			description:
				`The conversation an email is in, in one call: its messages oldest first by received date, at most ${MAX_THREAD} ` +
				`(with more, the ${MAX_THREAD} newest, truncated: true; total counts them all). On Gmail (method ` +
				'"gmail_thread_id") the thread is found by its thread ID in All Mail, and each message has its All Mail uid and ' +
				"folder (the start message, when All Mail leaves it out (Spam, Trash), is listed from its own folder; other " +
				"messages there are not). Elsewhere, or when " +
				"All Mail is missing, can't be searched or finds nothing (method \"headers\"), only the message's folder, Sent " +
				"and INBOX are searched: for the same subject (Re:, Fwd: and the like ignored) and by Message-ID, " +
				"In-Reply-To, References and X-Forwarded-Message-Id (forwards), following every link found, so a long " +
				"Outlook conversation (each reply citing only its parent) is found whole; only messages linked to this one " +
				"by message IDs are listed, never another conversation with the same subject. links_not_followed: true " +
				`means a bound left some out and messages may be missing: by thread ID, a thread of more than ${MAX_THREAD_SCAN} ` +
				`messages (the newest ${MAX_THREAD_SCAN} are read); by headers, ${MAX_THREAD_IDS} IDs, ${MAX_THREAD_SCAN} ` +
				`messages kept or read by ID, ${MAX_SUBJECT_SCAN} same-subject messages or ${MAX_THREAD_SEARCHES} searches ` +
				`per folder, or IDs not followed: a found message's References past its first and newest ${MAX_LINK_IDS}, and ` +
				"IDs no search can take (quotes, backslashes, non-ASCII, over 900 characters). " +
				"Mail in other folders is not found. A message in two folders is listed once (matched by Message-ID, so one " +
				"without a Message-ID may be listed twice), from the copy that arrived first, so a later message reusing an " +
				"ID never replaces it; duplicate_message_id: true marks a listed message whose Message-ID another copy shares with " +
				"a different From, Subject or Date (only the first copy is listed, and the start message too when it is a later " +
				"one): one of them may be a stranger's, so read it with get_email before relying on it. folders_searched lists the folders searched, folders_failed any " +
				"where a search failed. Each message is as list_emails shows it, with its folder, message_id and " +
				"in_reply_to (the first ID of each header, of at most 900 bytes); read one in full with get_email. Does not mark anything read. " +
				SENDER_CHECKS_HINT.trimEnd() +
				LISTED +
				includeTextHint(config) +
				UNTRUSTED,
			input: GET_THREAD_INPUT,
			output: GET_THREAD_OUTPUT,
			annotations: { readOnlyHint: true },
		},
		{
			name: "sender_stats",
			description:
				`Who sends the most mail: senders lists the ${MAX_SENDERS} addresses, or with group_by: "domain" domains, with the most ` +
				"emails in a folder, each with messages (how many) and newest (when the newest arrived). Gives no text or subject, and is far " +
				`cheaper than listing the emails. At most ${SENDER_SCAN_LIMIT.toLocaleString("en-US")} emails of each account are read, in each folder those that were added last first, with all_folders ` +
				"folder by folder, INBOX first: scan_limit_reached: true then says that there are more, scanned has how many were " +
				"counted in place of total_matches, and folders_not_scanned lists the folders not reached; narrow the dates for the rest. " +
				"With all_folders, copies of an email in several folders count once (duplicates_skipped), folders_failed lists folders " +
				"that couldn't be read, and folder_limit_reached: true says there were more. senders_not_listed counts further senders, and " +
				"no_sender the emails without a From address. Mail that IGNORE_SENDERS or HIDE_AUTOMATED hides elsewhere counts too. " +
				"From is what each sender wrote, so it isn't proof of who sent an email. Changes nothing and marks nothing read." +
				UNTRUSTED,
			input: SENDER_STATS_INPUT,
			annotations: { readOnlyHint: true },
		},
		{
			name: "check_account",
			description:
				"Check whether the account works, when a call failed or after a change of the settings. ok: false comes with problems, each in " +
				"words. Reports the IMAP login (login, ms, encryption, and those of the server's capabilities that matter here), which folders " +
				"are used as drafts, sent and trash (null: none found), and quota, how much space is used, when the server tells it (quota_unavailable: why it didn't). Where " +
				"sending is on, also the SMTP login, without sending anything, and sent_copy: what becomes of the copy of a sent email. " +
				"Reads no email and changes nothing. A failed login doesn't get better by trying again: tell the user what problems says, " +
				"since a mail server can lock an account after several.",
			input: CHECK_ACCOUNT_INPUT,
			annotations: { readOnlyHint: true },
		},
	];
}

/**
 * The refusal of new_only or mark_checked passed without IMAP_STATE_DIR.
 *
 * @param key The argument passed.
 * @return The message: what it needs and how to set it.
 */
const newOnlyDisabled = (key: string): string =>
	`${key} needs IMAP_STATE_DIR: set it to an absolute path of a folder only your account can read, where the server keeps ` +
	"what each folder was last marked checked up to (nothing is stored on the mail server)";

/**
 * list_emails with new_only (B23, D33) for one account: the stored entry for this account and folder (state.json,
 * read now) decides what is new; with mark, the stored UID moves to the highest listed, or on a first check or after
 * a UIDVALIDITY change to the folder's highest UID (the baseline), written only once the listing is done. An entry
 * for another server (host, port, user) is a first check. A read that fails writes nothing, so another account's or a
 * failed account's entry is never touched. `hiding` (B24): the call's include_ignored and hide_automated, applied with
 * this account's own settings; a hidden message is never listed, so a mark can move past it. The folder is opened
 * read-only; the state is a local file, and nothing is changed on the mail server.
 *
 * @param config The account's config: its IMAP settings and name, IMAP_STATE_DIR and its hiding settings.
 * @param folder The folder to list (a parsed folder name).
 * @param query This account's search, before the hiding rules.
 * @param limit The most messages listed.
 * @param options `previews`, `mark` (mark_checked), `unanswered` (for listingChecks), `words` (keywords and without_keywords), `hiding`, `format` and `text`.
 * @return A promise of the listing, its keys in NewMessages' order. It rejects, before connecting, as readState throws
 *   (state.json can't be read; a corrupt one is not an error but `state_warning`); as withImap and listMessagesAfter
 *   reject; with ImapError when the server gives no UIDVALIDITY (undefined, null or false) for the folder; and, with
 *   `mark`, as markChecked throws, after the listing (the listing is then lost and nothing is marked).
 */
async function listNew(
	config: AccountConfig,
	folder: string,
	query: SearchObject,
	limit: number,
	{ previews, mark, unanswered, words, hiding, format, text }: NewOptions,
): Promise<NewMessages> {
	// Set: list_emails refuses new_only without IMAP_STATE_DIR, which is server-wide, so every account's config has it.
	const dir = config.stateDir as string;
	const account = accountName(config);
	const server = serverId(config);
	const state = readState(dir);
	const folders = findFolders(state.accounts, account, server);
	// Set by `after` below, which listMessagesAfter calls before it resolves.
	const opened: FolderCheck = { form: "imap_keywords", reason: null, uidvalidity: "", key: "" };
	const listing = await withImap(config, (client: ImapFlow): Promise<AfterListing> =>
		listMessagesAfter(client, folder, withKeywords(client, query, words), limit, {
			previews,
			...listingChecks(client, config, { ...hiding, unanswered }),
			format,
			text,
			baseline: mark,
			/**
			 * Tell where the new messages start, once the folder is open. Notes in `opened` its UIDVALIDITY, its name as the
			 * server was asked for it and, when there is no mark to go by, why.
			 *
			 * @param box The open folder, as imapflow describes it.
			 * @return The last UID marked checked, or null when there is none for this folder and UIDVALIDITY. Throws ImapError
			 *   when the server gave no UIDVALIDITY.
			 */
			after: (box: ReportedFolder | null | undefined): number | null => {
				if (box?.uidValidity === undefined || box?.uidValidity === null || box?.uidValidity === false) {
					throw new ImapError(
						`The server gave no UIDVALIDITY for "${folder}", so new_only can't tell which of its messages are new`,
					);
				}
				opened.form = keywordForm(client);
				opened.uidvalidity = String(box.uidValidity);
				// The folder as the server was asked for it (INBOX in any case is INBOX), so one folder has one entry.
				opened.key = typeof box.path === "string" && box.path ? box.path : folder;
				const stored = folders?.get(opened.key);
				if (!stored) opened.reason = "first_check";
				else if (stored.uidvalidity !== opened.uidvalidity) opened.reason = "uidvalidity_changed";
				else return stored.last_uid;
				return null;
			},
		}),
	);
	const { reason, uidvalidity, key } = opened;
	let marked: number | undefined;
	if (mark) {
		// `stored` is null exactly when `reason` is set; listMessagesAfter then gives `highest`, asked for by `baseline`.
		const uid =
			listing.stored === null
				? (listing.highest as number)
				: listing.listed.reduce((m, listed) => Math.max(m, listed), listing.passedTo ?? listing.stored);
		marked = await markChecked(dir, { account, server, folder: key, uidvalidity, uid });
	}
	return {
		folder,
		new_only: true,
		...(reason ? { [reason]: true } : {}),
		...(listing.stored !== null ? { stored_uid: listing.stored } : {}),
		...(listing.moreNew ? { more_new: true } : {}),
		...(marked !== undefined ? { marked_checked_uid: marked } : {}),
		...(state.warning ? { state_warning: state.warning } : {}),
		...(isGiven(words) ? { keywords_as: opened.form } : {}),
		...listing.counts,
		...listing.hidden,
		...listing.shown,
	};
}

/**
 * The read tools that take several accounts in one call (B22, D34 4): each checks its arguments once, before any
 * connection, and returns `{ limit, read }`: `read(config)` reads one account as the tool alone would (its own
 * connection, its own has_attachment budget, list_emails' new_only against its own entry), `limit` the most messages
 * that read lists (0 for list_folders). The second argument is the server's config, for its server-wide settings.
 */
export const accountReads: AccountReads = {
	/**
	 * list_folders: every folder the server lists, with counts: true also how many messages and unread ones each has.
	 *
	 * @param args The call's arguments (untrusted): counts and keywords (default false).
	 * @return `limit` 0, and `read`: a promise of the folders (listFolders), which rejects as withImap and listFolders reject.
	 *   Throws InputError, before any connection, when either isn't true or false.
	 */
	list_folders(args: ListFoldersArgs): CheckedRead<FolderEntry[]> {
		const counts = optionalBool(args, "counts") === true;
		const keywords = optionalBool(args, "keywords") === true;
		return {
			limit: 0,
			/** Lists one account's folders. */
			read: (config: AccountConfig): Promise<FolderEntry[]> =>
				withImap(config, (client: ImapFlow): Promise<FolderEntry[]> => listFolders(client, counts, keywords)),
		};
	},

	/**
	 * list_emails: a folder's newest messages, or with new_only those that arrived since it was last marked checked
	 * (listNew). The folder is opened read-only, so nothing is marked read.
	 *
	 * @param args The call's arguments (untrusted): folder (default INBOX), limit, unseen_only, since_date, before_date,
	 *   previews (default true), include_ignored, hide_automated, format, include_text, trim, unanswered, keywords, without_keywords, new_only and mark_checked.
	 * @param server The server's config (or the one account's); only its IMAP_STATE_DIR and MAX_BODY_CHARS, which are
	 *   server-wide, are read.
	 * @return `limit` (the parsed limit), and `read`: a promise of the listing, which rejects as withImap and
	 *   listMessages (or listNew) reject. Throws InputError, before any connection, in this order: new_only, then
	 *   mark_checked, given (any value but null) without IMAP_STATE_DIR; either not true or false; mark_checked: true
	 *   without new_only: true; a bad folder, limit, unseen_only, since_date, before_date, previews, include_ignored,
	 *   hide_automated, format, include_text, trim, unanswered, keywords or without_keywords; and mark_checked: true with a filter (the message names unseen_only, since_date,
	 *   before_date, unanswered, keywords and without_keywords, those given, in that order). A since_date after before_date is not refused.
	 */
	list_emails(args: ListEmailsArgs, server: Pick<Config, "stateDir" | "maxBodyChars">): CheckedRead<EmailsResult> {
		// new_only and mark_checked exist only with IMAP_STATE_DIR (B23); passed without it, they are refused.
		for (const key of ["new_only", "mark_checked"] as const) {
			if (!server.stateDir && optionalString(args, key) !== undefined) throw new InputError(newOnlyDisabled(key));
		}
		const newOnly = optionalBool(args, "new_only") === true;
		const mark = optionalBool(args, "mark_checked") === true;
		if (mark && !newOnly)
			throw new InputError("mark_checked: true needs new_only: true (it marks what a new_only listing showed)");
		const folder = parseFolder(args.folder, "INBOX");
		const limit = parseLimit(args.limit);
		const query: SearchObject = {};
		if (optionalBool(args, "unseen_only") === true) query.seen = false;
		const since = parseDate(args.since_date, "since_date");
		const before = parseDate(args.before_date, "before_date");
		if (since) query.since = since;
		if (before) query.before = before;
		if (!Object.keys(query).length) query.all = true;
		const previews = optionalBool(args, "previews") !== false;
		const { format, text, ...hiding } = listingOptions(args, "list_emails", server);
		const unanswered = optionalBool(args, "unanswered") === true;
		const words = keywordFilter(args);
		// A mark moves to the highest UID listed, so new mail a filter left out below it would be passed over for good
		// and counted nowhere (2.3 audit, ST4): marking is refused with a filter. The hiding rules count what they hide.
		const filters = [
			query.seen === false && "unseen_only",
			since && "since_date",
			before && "before_date",
			unanswered && "unanswered",
			words.any.length && "keywords",
			words.none.length && "without_keywords",
		].filter(Boolean);
		if (mark && filters.length) {
			throw new InputError(
				`mark_checked can't be used with ${filters.join(", ")}: the mark moves to the highest UID listed, so new mail ` +
					"that filter left out would be passed over. List with the filter without mark_checked, or mark with new_only alone",
			);
		}
		const forAccount = accountQuery(query, unanswered);
		if (newOnly) {
			return {
				limit,
				/** Lists what is new in one account's folder since its last mark. */
				read: (config: AccountConfig): Promise<NewMessages> =>
					withinBudget(text, () =>
						listNew(config, folder, forAccount(config), limit, {
							previews,
							mark,
							unanswered,
							words,
							hiding,
							format,
							text,
						}),
					),
			};
		}
		return {
			limit,
			/** Lists one account's newest matches in the folder. */
			read: (config: AccountConfig): Promise<FolderMessages> =>
				withinBudget(text, () =>
					withImap(config, async (client: ImapFlow): Promise<FolderMessages> => ({
						folder,
						...keywordsAs(client, words),
						...(await listMessages(client, folder, withKeywords(client, forAccount(config), words), limit, {
							previews,
							...listingChecks(client, config, { ...hiding, unanswered }),
							format,
							text,
						})),
					})),
				),
		};
	},

	/**
	 * search_emails: a folder's newest matches, or with all_folders every folder's (searchAllFolders). Folders are opened
	 * read-only, so nothing is marked read.
	 *
	 * @param args The call's arguments (untrusted): all_folders, shared_folders (only with all_folders), folder (default INBOX; not read with all_folders),
	 *   limit, subject, from, to, body, text, since_date, before_date, unseen_only, flagged, has_attachment, previews
	 *   (default true), include_ignored, hide_automated, format, include_text, trim, unanswered, keywords and without_keywords.
	 * @param server The server's config (or the one account's): its MAX_BODY_CHARS, which is server-wide.
	 * @return `limit` (the parsed limit), and `read`: a promise of the listing, which rejects as withImap and
	 *   listMessages or searchAllFolders reject, and as listingChecks throws, once connected. Throws InputError, before
	 *   any connection, for the first bad argument in the order above. A since_date after before_date is not refused.
	 */
	search_emails(args: SearchEmailsArgs, server: Pick<Config, "maxBodyChars">): CheckedRead<SearchResult> {
		const allFolders = optionalBool(args, "all_folders") === true;
		const shared = optionalBool(args, "shared_folders") === true;
		if (shared && !allFolders) {
			throw new InputError(
				"shared_folders: true needs all_folders: true (to search one shared folder, give its path as folder)",
			);
		}
		// With all_folders the folder argument is ignored, as the schema says.
		const folder = allFolders ? undefined : parseFolder(args.folder, "INBOX");
		const limit = parseLimit(args.limit);
		// Every criterion is a validated value in imapflow's search object; nothing is spliced into the command.
		const query: SearchObject = {};
		for (const key of ["subject", "from", "to", "body", "text"] as const) {
			const value = searchText(args, key);
			if (value !== undefined) query[key] = value;
		}
		const since = parseDate(args.since_date, "since_date");
		const before = parseDate(args.before_date, "before_date");
		if (since) query.since = since;
		if (before) query.before = before;
		if (optionalBool(args, "unseen_only") === true) query.seen = false;
		const flagged = optionalBool(args, "flagged");
		if (flagged !== undefined) query.flagged = flagged;
		if (!Object.keys(query).length) query.all = true;
		const hasAttachment = optionalBool(args, "has_attachment");
		const previews = optionalBool(args, "previews") !== false;
		const { format, text, ...hiding } = listingOptions(args, "search_emails", server);
		const unanswered = optionalBool(args, "unanswered") === true;
		const words = keywordFilter(args);
		const forAccount = accountQuery(query, unanswered);
		return {
			limit,
			/** Searches one account's folder, or with all_folders the folders searchAllFolders searches. */
			read: (config: AccountConfig): Promise<SearchResult> => {
				return withinBudget(text, () =>
					withImap(config, async (client: ImapFlow): Promise<SearchResult> => {
						const q = withKeywords(client, forAccount(config), words);
						const as = keywordsAs(client, words);
						// Each account's own scan budget, as a call for it alone would have, and its own ignore list and
						// HIDE_AUTOMATED (B24).
						const checks = listingChecks(client, config, { ...hiding, want: hasAttachment, unanswered });
						const options = { previews, ...checks, format, text };
						// folder is undefined exactly with all_folders.
						if (folder === undefined)
							return { ...as, ...(await searchAllFolders(client, config, q, limit, { ...options, shared })) };
						return { folder, ...as, ...(await listMessages(client, folder, q, limit, options)) };
					}),
				);
			},
		};
	},

	/**
	 * sender_stats: how many emails each sender sent (countSenders). Folders are opened read-only.
	 *
	 * @param args The call's arguments (untrusted): all_folders, folder (default INBOX; not read with all_folders), since_date,
	 *   before_date and group_by (default "address").
	 * @return `limit` 0, since no message is listed, and `read`: a promise of the counts, which rejects as withImap and
	 *   countSenders reject. Throws InputError, before any connection, for the first bad argument in the order above.
	 */
	sender_stats(args: SenderStatsArgs): CheckedRead<SenderStats> {
		const folder = optionalBool(args, "all_folders") === true ? undefined : parseFolder(args.folder, "INBOX");
		const since = parseDate(args.since_date, "since_date");
		const before = parseDate(args.before_date, "before_date");
		const query: SearchObject =
			since || before ? { ...(since ? { since } : {}), ...(before ? { before } : {}) } : { all: true };
		const group = optionalString(args, "group_by") ?? "address";
		if (group !== "address" && group !== "domain") throw new InputError('group_by must be "address" or "domain"');
		return {
			limit: 0,
			/** Counts one account's senders. */
			read: (config: AccountConfig): Promise<SenderStats> =>
				withImap(config, (client: ImapFlow): Promise<SenderStats> =>
					countSenders(client, config, query, { folder, group }),
				),
		};
	},

	/**
	 * check_account: whether the account works (checkAccount). No folder is opened.
	 *
	 * @return `limit` 0, since no message is listed, and `read`: a promise of the check, in which a failed login is a result.
	 */
	check_account(): CheckedRead<AccountCheck> {
		return { limit: 0, read: checkAccount };
	},
};

/**
 * The read group's handlers, by tool name (server.ts calls each with the chosen account's config and the call's
 * arguments). Each checks its arguments before it connects, opens folders read-only and marks nothing read. What they
 * return of a message is its sender's text: untrusted data, never acted on.
 */
export const readHandlers = {
	/**
	 * list_folders: the account's folders (accountReads.list_folders).
	 *
	 * @param config The account's config: its IMAP settings.
	 * @param args The call's arguments (untrusted), as accountReads.list_folders reads them.
	 * @return A promise of the folders. It rejects with what accountReads.list_folders throws, before connecting, and as its
	 *   `read` rejects.
	 */
	async list_folders(config: AccountConfig, args: ListFoldersArgs): Promise<FolderEntry[]> {
		return accountReads.list_folders(args).read(config);
	},

	/**
	 * list_emails: a folder's newest messages, or its new ones (accountReads.list_emails).
	 *
	 * @param config The account's config; its IMAP_STATE_DIR allows new_only.
	 * @param args The call's arguments (untrusted), as accountReads.list_emails reads them.
	 * @return A promise of the listing. It rejects with what accountReads.list_emails throws, before connecting, and as
	 *   its `read` rejects.
	 */
	async list_emails(config: AccountConfig, args: ListEmailsArgs): Promise<EmailsResult> {
		return accountReads.list_emails(args, config).read(config);
	},

	/**
	 * get_email: one message, read whole and given in windows (readMessage). The UID is one validated UID, never a range
	 * or `*`; with message_id it is the one that findByMessageId finds.
	 *
	 * @param config The account's config: its IMAP settings and MAX_BODY_CHARS (max_chars' default).
	 * @param args The call's arguments (untrusted): uid and folder (default INBOX), or message_id; max_chars, offset, html_offset, trim
	 *   (default false) and include_html (default false).
	 * @return A promise of the message. It rejects, before connecting, with InputError for message_id with uid or folder, then
	 *   for the first bad one of message_id, uid, folder, max_chars, offset, html_offset, trim and include_html, in that order; then as withImap, findByMessageId and
	 *   readMessage reject (a message over MAX_READ_BYTES is an InputError); and with InputError when the folder has no
	 *   such message.
	 */
	async get_email(config: AccountConfig, args: ArgsOf<typeof GET_EMAIL_INPUT>): Promise<EmailResult> {
		const givenId = textArg(args, "message_id");
		if (
			givenId !== undefined &&
			[optionalString(args, "uid"), optionalString(args, "folder")].some((v) => v !== undefined)
		)
			throw new InputError("Give message_id alone, or uid with folder: message_id finds the email in any folder");
		const messageId = givenId === undefined ? undefined : parseMessageId(givenId);
		const place =
			messageId === undefined ? { uid: parseUid(args.uid), folder: parseFolder(args.folder, "INBOX") } : undefined;
		const { maxChars, offset, htmlOffset } = parseWindow(config, args);
		const trim = optionalBool(args, "trim") === true;
		const includeHtml = optionalBool(args, "include_html") === true;
		return withImap(config, async (client: ImapFlow): Promise<EmailResult> => {
			// One of the two is set.
			const { uid, folder, notes } = place
				? { ...place, notes: {} }
				: await findByMessageId(client, config, messageId as string);
			const msg = await readMessage(client, folder, uid, {
				maxChars,
				offset,
				htmlOffset,
				includeHtml,
				trim,
				notes: true,
			});
			if (!msg) throw new InputError(`No message with UID ${uid} in "${folder}"`);
			return {
				...publicMessage(msg),
				...notes,
				...(await senderChecks(client, config, msg._raw)),
				...bulkMail(msg._raw),
			};
		});
	},

	/**
	 * search_emails: a folder's or every folder's newest matches (accountReads.search_emails).
	 *
	 * @param config The account's config.
	 * @param args The call's arguments (untrusted), as accountReads.search_emails reads them.
	 * @return A promise of the listing. It rejects with what accountReads.search_emails and its `read` throw, before
	 *   connecting, and as that `read` rejects.
	 */
	async search_emails(config: AccountConfig, args: SearchEmailsArgs): Promise<SearchResult> {
		return accountReads.search_emails(args, config).read(config);
	},

	/**
	 * get_thread: the conversation a message is in (readThread). The UID is one validated UID, never a range or `*`.
	 *
	 * @param config The account's config: its IMAP settings, its Sent override and MAX_BODY_CHARS (the texts' budget).
	 * @param args The call's arguments (untrusted): uid, folder (default INBOX), previews (default true), include_text
	 *   (default false) and trim (only with include_text; default true).
	 * @return A promise of the conversation. It rejects, before connecting, with InputError for the first bad one of uid,
	 *   folder, previews, include_text and trim, in that order, or for trim (true or false) without include_text: true;
	 *   then as withImap and readThread reject.
	 */
	async get_thread(config: AccountConfig, args: ArgsOf<typeof GET_THREAD_INPUT>): Promise<ThreadResult> {
		const uid = parseUid(args.uid);
		const folder = parseFolder(args.folder, "INBOX");
		const previews = optionalBool(args, "previews") !== false;
		const text = textOptions(args, "get_thread", config.maxBodyChars);
		return withImap(config, (client: ImapFlow): Promise<ThreadResult> =>
			readThread(client, config, folder, uid, { previews, text }),
		);
	},

	/**
	 * sender_stats: how many emails each sender sent (accountReads.sender_stats).
	 *
	 * @param config The account's config.
	 * @param args The call's arguments (untrusted), as accountReads.sender_stats reads them.
	 * @return A promise of the counts. It rejects with what accountReads.sender_stats throws, before connecting, and as its
	 *   `read` rejects.
	 */
	async sender_stats(config: AccountConfig, args: SenderStatsArgs): Promise<SenderStats> {
		return accountReads.sender_stats(args).read(config);
	},

	/**
	 * check_account: whether the account works (accountReads.check_account).
	 *
	 * @param config The account's config.
	 * @return A promise of the check.
	 */
	async check_account(config: AccountConfig): Promise<AccountCheck> {
		return accountReads.check_account().read(config);
	},
};
