/**
 * IMAP Email MCP Server: the read group's tools (B16): list_folders, list_emails, get_email, search_emails, get_thread.
 *
 * @license MIT
 */

import { InputError } from '../errors.js';
import { withImap } from '../imapClient.js';
import { MAX_READ_MIB, publicMessage, readMessage } from '../message.js';
import {
  ATTACHMENT_SCAN_LIMIT,
  attachmentScanBudget,
  listMessages,
  MAX_SEARCH_FOLDERS,
  SCAN_BATCH,
  searchAllFolders,
} from '../search.js';
import {
  MAX_LINK_IDS,
  MAX_SUBJECT_SCAN,
  MAX_THREAD,
  MAX_THREAD_IDS,
  MAX_THREAD_SCAN,
  MAX_THREAD_SEARCHES,
  readThread,
} from '../thread.js';
import {
  MAX_SEARCH_TEXT,
  optionalBool,
  parseDate,
  parseFolder,
  parseLimit,
  parseUid,
  parseWindow,
  searchText,
} from '../validation.js';
import { folderProp, limitProp, LISTED, previewsProp, uidProp, UNTRUSTED, windowProps } from './common.js';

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
        ' Newest first by arrival (server UID order), not by the Date header.' + LISTED + UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          folder: folderProp(),
          limit: limitProp,
          unseen_only: { type: 'boolean', description: 'Only unread emails' },
          since_date: { type: 'string', description: 'Only emails on or after this date (YYYY-MM-DD)' },
          before_date: { type: 'string', description: 'Only emails before this date (YYYY-MM-DD)' },
          ...previewsProp,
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
        `An email over ${MAX_READ_MIB} is refused (its attachments can still be saved with download_attachment). ` +
        'Does not mark it as read.' + UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp(),
          folder: folderProp(),
          include_html: { type: 'boolean', description: 'Also return the HTML body (default false)' },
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
        UNTRUSTED,
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp(),
          folder: folderProp(),
          ...previewsProp,
        },
        required: ['uid'],
      },
      annotations: { readOnlyHint: true },
    },
  ];
}

/**
 * The read tools that take several accounts in one call (B22, D34 4): each checks its arguments once, before any
 * connection, and returns `{ limit, read }`: `read(config)` reads one account as the tool alone would (its own
 * connection, its own has_attachment budget), `limit` the most messages that read lists (0 for list_folders).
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
            selectable: !b.flags?.has('\\Noselect'),
          }));
        }),
    };
  },

  list_emails(args) {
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
    return {
      limit,
      read: (config) => withImap(config, async (client) => ({ folder, ...(await listMessages(client, folder, query, limit, { previews })) })),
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
    return {
      limit,
      read: (config) => {
        // Each account's own has_attachment budget, as a call for it alone would have.
        const scan =
          hasAttachment === undefined
            ? undefined
            : { want: hasAttachment, remaining: attachmentScanBudget(config), scanned: 0, capped: false, unknown: 0 };
        return withImap(config, (client) =>
          allFolders
            ? searchAllFolders(client, config, query, limit, { previews, scan })
            : listMessages(client, folder, query, limit, { previews, scan }).then((res) => ({ folder, ...res }))
        );
      },
    };
  },
};

export const readHandlers = {
  async list_folders(config, args) {
    return accountReads.list_folders(args).read(config);
  },

  async list_emails(config, args) {
    return accountReads.list_emails(args).read(config);
  },

  async get_email(config, args) {
    const uid = parseUid(args.uid);
    const folder = parseFolder(args.folder, 'INBOX');
    const { maxChars, offset, htmlOffset } = parseWindow(config, args);
    return withImap(config, async (client) => {
      const msg = await readMessage(client, folder, uid, { maxChars, offset, htmlOffset, includeHtml: !!args.include_html });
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
    return withImap(config, (client) => readThread(client, config, folder, uid, { previews }));
  },
};
