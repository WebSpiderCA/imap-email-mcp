/**
 * IMAP Email MCP Server: the read group's tools (B16): list_folders, list_emails, get_email, search_emails, get_thread.
 *
 * @license MIT
 */

import { findFolders, markChecked, readState, serverId } from '../checkState.js';
import { accountName } from '../config.js';
import { InputError } from '../errors.js';
import { hasFlag } from '../format.js';
import { withImap } from '../imapClient.js';
import { MAX_READ_MIB, publicMessage, readMessage } from '../message.js';
import { COMPACT_PREVIEW_CHARS } from '../compact.js';
import { ATTACHMENT_SCAN_LIMIT, SCAN_BATCH } from '../matchScan.js';
import {
  listingChecks,
  listMessages,
  listMessagesAfter,
  MAX_SEARCH_FOLDERS,
  searchAllFolders,
  unansweredQuery,
} from '../search.js';
import {
  MAX_LINK_IDS,
  MAX_SUBJECT_SCAN,
  MAX_THREAD,
  MAX_THREAD_IDS,
  MAX_THREAD_SCAN,
  MAX_THREAD_SEARCHES,
  MAX_THREAD_TEXT_BYTES,
  readThread,
} from '../thread.js';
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
} from '../validation.js';
import { MAX_TRIM_CHARS } from '../trim.js';
import { folderProp, limitProp, LISTED, previewsProp, uidProp, UNTRUSTED, windowProps } from './common.js';

/** list_emails' description with IMAP_STATE_DIR set (B23). */
const NEW_ONLY_HINT =
  ' new_only: true lists only the messages that arrived since this account\'s folder was last marked checked: those ' +
  'whose UID is above stored_uid, with the other filters applied. When more than limit are new, the oldest limit of ' +
  'them are listed (still newest first) with more_new: true: mark them checked and call again for the next page. With ' +
  'no stored entry (or one for another mailbox under this account name) the result is the newest limit, with ' +
  'first_check: true; when the folder\'s UIDVALIDITY changed (its UIDs were renumbered), the newest limit with ' +
  'uidvalidity_changed: true. mark_checked: true (only with new_only; not with unseen_only, the dates or unanswered, ' +
  'which would pass over the new mail they leave out) then stores the highest UID listed (with scan_limit_reached, the ' +
  'last one checked), or on a first check or a UIDVALIDITY change the folder\'s highest UID as the baseline, and gives it ' +
  'as marked_checked_uid: only mail the ignore list or hide_automated hid (counted) is passed over. Without mark_checked the next call lists the same ' +
  'messages again. The state is a local file (IMAP_STATE_DIR): nothing is changed on the mail server and nothing is ' +
  'marked read. state_warning means the file was corrupt and treated as empty; a write that fails is an error saying ' +
  'nothing was marked.';

/** list_emails' new_only and mark_checked, only with IMAP_STATE_DIR (B23). */
const NEW_ONLY_PROPS = {
  new_only: {
    type: 'boolean',
    description: 'Only the messages that arrived since this folder was last marked checked (default false)',
  },
  mark_checked: {
    type: 'boolean',
    description: 'With new_only: true, after listing, mark the folder checked up to the highest UID listed (default false)',
  },
};

/**
 * list_emails' and search_emails' word on hiding and the compact format (B24, D33). The ignore list's sentence only
 * when an account has IGNORE_SENDERS (2.3 audit, CO1: the README has the rest): the single account's own list, or with
 * several accounts toolView's anyIgnoreSenders.
 */
const hidingHint = (config) =>
  (config.ignoreSenders?.length || config.anyIgnoreSenders
    ? " The account's IGNORE_SENDERS (From substrings the user set) leaves those senders' mail out before limit, " +
      'counted in ignored_hidden; include_ignored: true shows it.'
    : '') +
  ' hide_automated: true (or the account\'s HIDE_AUTOMATED) leaves out mailing-list, bulk and auto-submitted mail, ' +
  'counted in automated_hidden; false shows it. On Gmail this is checked here: when more than ' +
  `${ATTACHMENT_SCAN_LIMIT.toLocaleString('en-US')} messages would need checking, not all of them may be, folder by folder, ` +
  'and the result can give scanned instead of total_matches (scan_limit_reached: true when the check stopped before ' +
  'limit were found), with automated_hidden counting only those scanned. ' +
  'format: "compact" replaces messages with columns (their names) and ' +
  'lines, one tab-separated line per message (date in UTC; flags S seen, F flagged, A answered, D draft, @ ' +
  `attachments; preview cut at ${COMPACT_PREVIEW_CHARS} characters), each field made one line.`;

/** list_emails' and search_emails' word on unanswered (B25, D33). */
const UNANSWERED_HINT =
  ' unanswered: true lists only mail without \\Answered, not a draft and not from your own addresses (matched as ' +
  "SEARCH FROM matches, a substring), in the server's search before limit. A reply sent from a client that doesn't set " +
  '\\Answered still shows as unanswered.';

/** What trim cuts and never cuts (B26, D33), for get_email's description; get_thread's refers to it. */
const TRIM_RULES =
  'the quoted history at the end (> lines and the "On … wrote:" above them; quoted lines with the sender\'s own text ' +
  'below them stay, kept_inline_quotes: true), Outlook header blocks ("From: … Sent: … Subject: …", "-----Original ' +
  'Message-----") and all below them, a signature ("-- ", or a short block after a sign-off such as "Thanks,") and ' +
  "mobile footers (\"Sent from my …\"). A forward's text is never cut. trimmed counts the characters cut by kind, " +
  'text_untrimmed_chars is the whole text\'s length, and trim_skipped says why nothing was cut ("nothing would be ' +
  `left", "a forwarded message", "too long to trim": over ${MAX_TRIM_CHARS.toLocaleString('en-US')} characters). The HTML is never trimmed`;

/** The caveat every trimmed text carries: the rules read the sender's text, so it can hide some of its own. */
const TRIM_CAVEAT = 'A message can make its own text look like quoted history, so a trimmed text may hide some of what its sender wrote, never anything else.';

/** get_email's word on trim (B26). */
const GET_EMAIL_TRIM_HINT =
  `trim: true cuts what replies repeat from the text: ${TRIM_RULES}; trim: false (the default) shows it all. ${TRIM_CAVEAT} ` +
  'With trim, offset and the text_* window fields count in the trimmed text. ';

const MAX_THREAD_TEXT_MIB = `${MAX_THREAD_TEXT_BYTES / (1024 * 1024)} MiB`;

/** get_thread's word on include_text (B26). */
const includeTextHint = (config) =>
  " include_text: true adds each listed message's text, read and trimmed as get_email's trim: true does (trim: false " +
  `for the whole texts). ${TRIM_CAVEAT} The texts share one budget of MAX_BODY_CHARS (${config.maxBodyChars} ` +
  'characters), filled newest first: the message that overflows it is cut to fit (text_truncated: true), each older ' +
  `one gets text_omitted: "result limit", and the result text_budget_reached: true. A message over ${MAX_THREAD_TEXT_MIB} ` +
  'gets text_omitted: "too large", and one that can\'t be read text_omitted: "failed: <why>" (a lost connection fails ' +
  'the call): read those with get_email. html_skipped says why HTML that belongs in a text is missing from it, and has_html ' +
  'marks an email without text that has HTML: get_email with include_html gives it.';

/** get_thread's include_text and trim (B26). */
const THREAD_TEXT_PROPS = {
  include_text: { type: 'boolean', description: "Also return each message's text (default false); the texts are trimmed unless trim: false" },
  trim: { type: 'boolean', description: 'With include_text: trim each text (default true); false gives the whole texts' },
};

/** list_emails' and search_emails' unanswered, include_ignored, hide_automated and format (B24, B25). */
const LISTING_PROPS = {
  unanswered: {
    type: 'boolean',
    description: 'Only mail nobody has answered: no \\Answered flag, not a draft, not from your own addresses (default false)',
  },
  include_ignored: { type: 'boolean', description: "Also list mail from the account's IGNORE_SENDERS (default false)" },
  hide_automated: {
    type: 'boolean',
    description: "Leave out automated mail (mailing lists, newsletters, auto-replies); default the account's HIDE_AUTOMATED, else false",
  },
  format: {
    type: 'string',
    enum: ['json', 'compact'],
    description: '"json" (default): an object per message; "compact": one tab-separated line per message, fewer tokens',
  },
};

/** format: "json" (the default) or "compact" (B24). */
function parseFormat(args) {
  const format = optionalString(args, 'format');
  if (format === undefined) return 'json';
  if (format !== 'json' && format !== 'compact') throw new InputError('format must be "json" or "compact"');
  return format;
}

/** The B24 arguments list_emails and search_emails share, checked once before any connection. */
function listingOptions(args) {
  return {
    includeIgnored: optionalBool(args, 'include_ignored') === true,
    hideAutomated: optionalBool(args, 'hide_automated'),
    format: parseFormat(args),
  };
}

/**
 * The query one account searches (B25): with unanswered, its own addresses are that account's (unansweredQuery), so a
 * call across accounts leaves out each account's own mail.
 */
const accountQuery = (query, unanswered) => (config) => (unanswered ? unansweredQuery(query, config) : query);

/**
 * Whether get_email's include_html asks for the HTML. It takes whatever it took before 2.3.2 but the text "false", which
 * gave the HTML too.
 */
const htmlAsked = (args) =>
  !!args.include_html && !(typeof args.include_html === 'string' && /^\s*false\s*$/i.test(args.include_html));

export function readTools(config) {
  return [
    {
      name: 'list_folders',
      description: 'List the folders in the mailbox, with their special use (Drafts, Sent, Trash, Junk...) where known.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'list_emails',
      description: 'List the most recently received emails in a folder. Filters combine.' +
        ' Newest first by arrival (server UID order), not by the Date header.' + LISTED +
        (config.stateDir ? NEW_ONLY_HINT : '') + UNANSWERED_HINT + hidingHint(config) + UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          folder: folderProp(),
          limit: limitProp,
          unseen_only: { type: 'boolean', description: 'Only unread emails' },
          since_date: { type: 'string', description: 'Only emails on or after this date (YYYY-MM-DD)' },
          before_date: { type: 'string', description: 'Only emails before this date (YYYY-MM-DD)' },
          ...previewsProp,
          ...(config.stateDir ? NEW_ONLY_PROPS : {}),
          ...LISTING_PROPS,
        },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'get_email',
      description:
        'Read one email by UID: headers, plain text and attachments (index, filename, type, size; embedded: true for an ' +
        'image shown inside the HTML rather than attached; body_part: true for a further text part shown as part of the ' +
        "text or HTML; signature: true for a signed message's signature; none of those three is an attachment, though " +
        'each can be saved by index; when the server gives no message structure the list is ' +
        'mailparser\'s, without index or embedded, so an embedded image then shows as an attachment). Long bodies come in windows of max_chars: ' +
        'when text_truncated is true, call again with offset = text_next_offset. With include_html the HTML is ' +
        'windowed separately (html_offset = html_next_offset), so a call returns up to max_chars of each. ' +
        'text_past_end (or html_past_end) means the offset was at or past the end: the body is text_total_chars long. ' +
        'A list of over 100 addresses or attachments is cut and says how many are left out. ' +
        'html_skipped says why HTML that belongs in the text is missing from it; include_html still gives that HTML. ' +
        `An email over ${MAX_READ_MIB} is refused (its attachments can still be saved with download_attachment). ` +
        GET_EMAIL_TRIM_HINT +
        'Does not mark it as read.' + UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp(),
          folder: folderProp(),
          include_html: { type: 'boolean', description: 'Also return the HTML body (default false)' },
          trim: {
            type: 'boolean',
            description: 'Cut the quoted history, header blocks, signature and mobile footer from the text (default false)',
          },
          ...windowProps(config),
        },
        required: ['uid'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'search_emails',
      description: 'Search a folder, or every folder. All given criteria must match.' +
        ' Newest first by arrival (server UID order), not by the Date header.' + LISTED +
        ` has_attachment can't be searched for on the server: the newest matches are checked ${SCAN_BATCH} at a time, ` +
        `at most ${ATTACHMENT_SCAN_LIMIT.toLocaleString('en-US')} per call; the result then gives scanned instead of ` +
        'total_matches, scan_limit_reached: true when the cap stopped the check before limit were found, and, only ' +
        'when there are any, structure_unavailable: <n>, the number of scanned messages the server gave no structure ' +
        'for (neither listed nor ruled out).' +
        ` all_folders searches every selectable folder except Trash and Junk (at most ${MAX_SEARCH_FOLDERS}): ` +
        'each message has its folder, the merged list is newest first by received date and limit applies to it ' +
        '(each folder gives its limit newest matches by received date, so older mail moved into a folder later does ' +
        'not crowd out newer mail), ' +
        'folders_searched lists the folders, folders_failed any that could not be searched, folder_limit_reached: ' +
        'true says there were more folders, and identical copies of a message in more than one folder (same ' +
        'Message-ID) are listed once, from the copy that arrived first among those read (each folder gives only its ' +
        'limit newest), so a later copy reusing the ID never replaces it (duplicates_skipped counts the copies left ' +
        'out of the messages listed; total_matches counts a match in each folder); a copy that differs in From, ' +
        'Subject or Date is listed as well, and every listed copy of that Message-ID carries ' +
        'duplicate_message_id: true. With ' +
        'has_attachment the scan cap is spent folder by folder, INBOX first: folders_not_scanned lists the folders ' +
        'it never reached. Where a folder isn\'t put in date order by SORT (a server without SORT or that refuses it, ' +
        'or a folder of over 500,000 messages), putting its matches in date order counts against the cap too; a ' +
        'folder with more than limit matches whose matches, plus limit checks, are more than the cap has left, or with ' +
        'more matches than the cap has left, gives its newest by UID instead, ' +
        'checked as far as the cap goes, and is listed in folders_by_uid: older mail in it may be missing, and older ' +
        'mail moved into it may stand in for newer. Without has_attachment, a folder whose dates are too many to fetch ' +
        'is listed there too.' +
        UNANSWERED_HINT +
        hidingHint(config) +
        UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          folder: folderProp('Folder to search (default: INBOX; ignored with all_folders)'),
          subject: { type: 'string', maxLength: MAX_SEARCH_TEXT, description: 'Text in the subject' },
          from: { type: 'string', maxLength: MAX_SEARCH_TEXT, description: 'Text in the sender' },
          to: { type: 'string', maxLength: MAX_SEARCH_TEXT, description: 'Text in the recipients' },
          body: { type: 'string', maxLength: MAX_SEARCH_TEXT, description: 'Text in the body' },
          text: { type: 'string', maxLength: MAX_SEARCH_TEXT, description: 'Text anywhere in the headers or body' },
          since_date: { type: 'string', description: 'On or after this date (YYYY-MM-DD)' },
          before_date: { type: 'string', description: 'Before this date (YYYY-MM-DD)' },
          unseen_only: { type: 'boolean', description: 'Only unread emails' },
          flagged: { type: 'boolean', description: 'true = only flagged (starred) emails, false = only unflagged' },
          has_attachment: {
            type: 'boolean',
            description: 'true = only emails with an attachment (embedded images don\'t count), false = only without',
          },
          all_folders: {
            type: 'boolean',
            description: `Search every selectable folder except Trash and Junk, at most ${MAX_SEARCH_FOLDERS} (default false)`,
          },
          limit: limitProp,
          ...previewsProp,
          ...LISTING_PROPS,
        },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'get_thread',
      description:
        `The conversation an email is in, in one call: its messages oldest first by received date, at most ${MAX_THREAD} ` +
        `(with more, the ${MAX_THREAD} newest, truncated: true; total counts them all). On Gmail (method ` +
        '"gmail_thread_id") the thread is found by its thread ID in All Mail, and each message has its All Mail uid and ' +
        'folder (the start message, when All Mail leaves it out (Spam, Trash), is listed from its own folder; other ' +
        'messages there are not). Elsewhere, or when ' +
        'All Mail is missing, can\'t be searched or finds nothing (method "headers"), only the message\'s folder, Sent ' +
        'and INBOX are searched: for the same subject (Re:, Fwd: and the like ignored) and by Message-ID, ' +
        'In-Reply-To, References and X-Forwarded-Message-Id (forwards), following every link found, so a long ' +
        'Outlook conversation (each reply citing only its parent) is found whole; only messages linked to this one ' +
        'by message IDs are listed, never another conversation with the same subject. links_not_followed: true ' +
        `means a bound left some out and messages may be missing: by thread ID, a thread of more than ${MAX_THREAD_SCAN} ` +
        `messages (the newest ${MAX_THREAD_SCAN} are read); by headers, ${MAX_THREAD_IDS} IDs, ${MAX_THREAD_SCAN} ` +
        `messages kept or read by ID, ${MAX_SUBJECT_SCAN} same-subject messages or ${MAX_THREAD_SEARCHES} searches ` +
        `per folder, or IDs not followed: a found message's References past its first and newest ${MAX_LINK_IDS}, and ` +
        'IDs no search can take (quotes, backslashes, non-ASCII, over 900 characters). ' +
        'Mail in other folders is not found. A message in two folders is listed once (matched by Message-ID, so one ' +
        'without a Message-ID may be listed twice), from the copy that arrived first, so a later message reusing an ' +
        'ID never replaces it; duplicate_message_id: true marks a listed message whose Message-ID another copy shares with ' +
        'a different From, Subject or Date (only the first copy is listed, and the start message too when it is a later ' +
        'one): one of them may be a stranger\'s, so read it with get_email before relying on it. folders_searched lists the folders searched, folders_failed any ' +
        'where a search failed. Each message is as list_emails shows it, with its folder, message_id and ' +
        'in_reply_to (the first ID of each header, of at most 900 bytes); read one in full with get_email. Does not mark anything read.' +
        LISTED +
        includeTextHint(config) +
        UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp(),
          folder: folderProp(),
          ...previewsProp,
          ...THREAD_TEXT_PROPS,
        },
        required: ['uid'],
      },
      annotations: { readOnlyHint: true },
    },
  ];
}

/** new_only or mark_checked passed without IMAP_STATE_DIR. */
const newOnlyDisabled = (key) =>
  `${key} needs IMAP_STATE_DIR: set it to an absolute path of a folder only your account can read, where the server keeps ` +
  'what each folder was last marked checked up to (nothing is stored on the mail server)';

/**
 * list_emails with new_only (B23, D33) for one account: the stored entry for this account and folder (state.json,
 * read now) decides what is new; with mark, the stored UID moves to the highest listed, or on a first check or after
 * a UIDVALIDITY change to the folder's highest UID (the baseline), written only once the listing is done. An entry
 * for another server (host, port, user) is a first check. A read that fails writes nothing, so another account's or a
 * failed account's entry is never touched. `hiding` (B24): the call's include_ignored and hide_automated, applied with
 * this account's own settings; a hidden message is never listed, so a mark can move past it.
 */
async function listNew(config, folder, query, limit, { previews, mark, hiding, format }) {
  const dir = config.stateDir;
  const account = accountName(config);
  const server = serverId(config);
  const state = readState(dir);
  const folders = findFolders(state.accounts, account, server);
  let reason = null;
  let uidvalidity;
  let key;
  const listing = await withImap(config, (client) =>
    listMessagesAfter(client, folder, query, limit, {
      previews,
      ...listingChecks(client, config, hiding),
      format,
      baseline: mark,
      after: (box) => {
        if (box?.uidValidity === undefined || box?.uidValidity === null || box?.uidValidity === false) {
          throw new Error(`The server gave no UIDVALIDITY for "${folder}", so new_only can't tell which of its messages are new`);
        }
        uidvalidity = String(box.uidValidity);
        // The folder as the server was asked for it (INBOX in any case is INBOX), so one folder has one entry.
        key = typeof box.path === 'string' && box.path ? box.path : folder;
        const stored = folders?.get(key);
        if (!stored) reason = 'first_check';
        else if (stored.uidvalidity !== uidvalidity) reason = 'uidvalidity_changed';
        return reason ? null : stored.last_uid;
      },
    })
  );
  let marked;
  if (mark) {
    const uid = reason ? listing.highest : listing.listed.reduce((m, listed) => Math.max(m, listed), listing.passedTo ?? listing.stored);
    marked = await markChecked(dir, { account, server, folder: key, uidvalidity, uid });
  }
  return {
    folder,
    new_only: true,
    ...(reason ? { [reason]: true } : { stored_uid: listing.stored }),
    ...(listing.moreNew ? { more_new: true } : {}),
    ...(mark ? { marked_checked_uid: marked } : {}),
    ...(state.warning ? { state_warning: state.warning } : {}),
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
export const accountReads = {
  list_folders() {
    return {
      limit: 0,
      read: (config) =>
        withImap(config, async (client) => {
          const boxes = await client.list();
          return boxes.map((b) => ({
            path: b.path,
            special_use: b.specialUse || undefined,
            selectable: !hasFlag(b.flags, '\\Noselect'),
          }));
        }),
    };
  },

  /** `server`: the server's config (or the one account's); only its IMAP_STATE_DIR, which is server-wide, is read. */
  list_emails(args, server) {
    // new_only and mark_checked exist only with IMAP_STATE_DIR (B23); passed without it, they are refused.
    for (const key of ['new_only', 'mark_checked']) {
      if (!server?.stateDir && optionalString(args, key) !== undefined) throw new InputError(newOnlyDisabled(key));
    }
    const newOnly = optionalBool(args, 'new_only') === true;
    const mark = optionalBool(args, 'mark_checked') === true;
    if (mark && !newOnly) throw new InputError('mark_checked: true needs new_only: true (it marks what a new_only listing showed)');
    const folder = parseFolder(args.folder, 'INBOX');
    const limit = parseLimit(args.limit);
    const query = {};
    if (optionalBool(args, 'unseen_only') === true) query.seen = false;
    const since = parseDate(args.since_date, 'since_date');
    const before = parseDate(args.before_date, 'before_date');
    if (since) query.since = since;
    if (before) query.before = before;
    if (!Object.keys(query).length) query.all = true;
    const previews = optionalBool(args, 'previews') !== false;
    const { format, ...hiding } = listingOptions(args);
    const unanswered = optionalBool(args, 'unanswered') === true;
    // A mark moves to the highest UID listed, so new mail a filter left out below it would be passed over for good
    // and counted nowhere (2.3 audit, ST4): marking is refused with a filter. The hiding rules count what they hide.
    const filters = [
      query.seen === false && 'unseen_only',
      since && 'since_date',
      before && 'before_date',
      unanswered && 'unanswered',
    ].filter(Boolean);
    if (mark && filters.length) {
      throw new InputError(
        `mark_checked can't be used with ${filters.join(', ')}: the mark moves to the highest UID listed, so new mail ` +
          'that filter left out would be passed over. List with the filter without mark_checked, or mark with new_only alone'
      );
    }
    const forAccount = accountQuery(query, unanswered);
    if (newOnly) {
      return { limit, read: (config) => listNew(config, folder, forAccount(config), limit, { previews, mark, hiding, format }) };
    }
    return {
      limit,
      read: (config) =>
        withImap(config, async (client) => ({
          folder,
          ...(await listMessages(client, folder, forAccount(config), limit, { previews, ...listingChecks(client, config, hiding), format })),
        })),
    };
  },

  search_emails(args) {
    const allFolders = optionalBool(args, 'all_folders') === true;
    // With all_folders the folder argument is ignored, as the schema says.
    const folder = allFolders ? undefined : parseFolder(args.folder, 'INBOX');
    const limit = parseLimit(args.limit);
    // Every criterion is a validated value in imapflow's search object; nothing is spliced into the command.
    const query = {};
    for (const key of ['subject', 'from', 'to', 'body', 'text']) {
      const value = searchText(args, key);
      if (value !== undefined) query[key] = value;
    }
    const since = parseDate(args.since_date, 'since_date');
    const before = parseDate(args.before_date, 'before_date');
    if (since) query.since = since;
    if (before) query.before = before;
    if (optionalBool(args, 'unseen_only') === true) query.seen = false;
    const flagged = optionalBool(args, 'flagged');
    if (flagged !== undefined) query.flagged = flagged;
    if (!Object.keys(query).length) query.all = true;
    const hasAttachment = optionalBool(args, 'has_attachment');
    const previews = optionalBool(args, 'previews') !== false;
    const { format, ...hiding } = listingOptions(args);
    const forAccount = accountQuery(query, optionalBool(args, 'unanswered') === true);
    return {
      limit,
      read: (config) => {
        const q = forAccount(config);
        return withImap(config, async (client) => {
          // Each account's own scan budget, as a call for it alone would have, and its own ignore list and
          // HIDE_AUTOMATED (B24).
          const options = { previews, ...listingChecks(client, config, { ...hiding, want: hasAttachment }), format };
          if (allFolders) return searchAllFolders(client, config, q, limit, options);
          return { folder, ...(await listMessages(client, folder, q, limit, options)) };
        });
      },
    };
  },
};

export const readHandlers = {
  async list_folders(config, args) {
    return accountReads.list_folders(args).read(config);
  },

  async list_emails(config, args) {
    return accountReads.list_emails(args, config).read(config);
  },

  async get_email(config, args) {
    const uid = parseUid(args.uid);
    const folder = parseFolder(args.folder, 'INBOX');
    const { maxChars, offset, htmlOffset } = parseWindow(config, args);
    const trim = optionalBool(args, 'trim') === true;
    return withImap(config, async (client) => {
      const msg = await readMessage(client, folder, uid, { maxChars, offset, htmlOffset, includeHtml: htmlAsked(args), trim });
      if (!msg) throw new InputError(`No message with UID ${uid} in "${folder}"`);
      return publicMessage(msg);
    });
  },

  async search_emails(config, args) {
    return accountReads.search_emails(args).read(config);
  },

  async get_thread(config, args) {
    const uid = parseUid(args.uid);
    const folder = parseFolder(args.folder, 'INBOX');
    const previews = optionalBool(args, 'previews') !== false;
    // include_text (B26): trimmed unless trim: false; trim alone would say nothing, so it is refused.
    const includeText = optionalBool(args, 'include_text') === true;
    const trim = optionalBool(args, 'trim');
    if (trim !== undefined && !includeText) {
      throw new InputError('trim needs include_text: true (get_thread returns no text without it; get_email takes trim for one message)');
    }
    const text = includeText ? { trim: trim !== false, budget: config.maxBodyChars } : undefined;
    return withImap(config, (client) => readThread(client, config, folder, uid, { previews, text }));
  },
};
