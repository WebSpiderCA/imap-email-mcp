/**
 * IMAP Email MCP Server: listing and search: one folder's newest matches and the all-folder merge by arrival. What the
 * server's search can't be asked is checked by matchScan.js.
 *
 * @license MIT
 */

// imapflow's SEARCH criteria and its SEARCH answer's limits (package export ./lib/*.js), for all_folders' UID SORT
// (B12, CO5)
import { EXPANDED_RANGE_LIMIT, isValidSequenceValue } from 'imapflow/lib/tools.js';
import { searchCompiler } from 'imapflow/lib/search-compiler.js';
import { AUTOMATED_SEARCH } from './automated.js';
import { compactList } from './compact.js';
import { ownSearchAddresses } from './compose.js';
import { openFolder } from './folderCommands.js';
import { hasFlag, isoDate, LISTED_ADDRESSES, MAX_LISTED_SUBJECT, MAX_RAW_DATE, shortAddresses, shortText } from './format.js';
import { hasCap, listedFolder, searchUids } from './imapClient.js';
import { DATE_BATCH, matchScan } from './matchScan.js';
import { copyShape, messageIdOf } from './messageIds.js';
import { fetchByUid, fetchPreviews, hasAttachments, messageParts } from './messageParts.js';

/**
 * One listed message. seen and flagged come from the flags; has_attachments from the attachment rule (messageParts),
 * when the body structure was fetched; preview only when previews were fetched; folder only for an all-folder search.
 */
export function summarize(msg, { folder, preview } = {}) {
  const e = msg.envelope || {};
  return {
    uid: msg.uid,
    ...(folder !== undefined ? { folder } : {}),
    date: shortText(isoDate(e.date), MAX_RAW_DATE),
    from: shortAddresses(e.from, LISTED_ADDRESSES),
    to: shortAddresses(e.to, LISTED_ADDRESSES),
    subject: shortText(e.subject, MAX_LISTED_SUBJECT),
    flags: msg.flags ? [...msg.flags] : [],
    seen: hasFlag(msg.flags, '\\Seen'),
    flagged: hasFlag(msg.flags, '\\Flagged'),
    ...(msg.bodyStructure ? { has_attachments: hasAttachments(messageParts(msg.bodyStructure)) } : {}),
    ...(preview !== undefined ? { preview } : {}),
  };
}

/**
 * A listing's messages as the result gives them (B24): `rows` newest first, each `{ msg, folder, preview, duplicate }`
 * (preview undefined without previews), as `messages` (each summarized, with duplicate_message_id where set) or, with
 * format "compact", as compactList's `format`, `columns` and `lines`. `folders`: an all-folder search.
 */
function present(rows, { format = 'json', previews = true, folders = false } = {}) {
  const listed = rows.map((r) => ({ ...r, summary: summarize(r.msg, { folder: r.folder, preview: r.preview }) }));
  if (format === 'compact') return compactList(listed, { previews, folders });
  return { messages: listed.map((r) => ({ ...r.summary, ...(r.duplicate ? { duplicate_message_id: true } : {}) })) };
}

/**
 * What one account's listing hides (B24, D33), as rules: `count`, the result's key for how many it hid, and `any`, the
 * criteria any one of which hides a message. The account's IGNORE_SENDERS as FROM keys (matched as the server's SEARCH
 * FROM matches), unless include_ignored; the automated headers with hide_automated, the call's or else the account's
 * HIDE_AUTOMATED. No rule: nothing is hidden and no count is given.
 */
export function hidingRules(config, { includeIgnored = false, hideAutomated } = {}) {
  const rules = [];
  if (config.ignoreSenders?.length && !includeIgnored) {
    rules.push({ count: 'ignored_hidden', any: config.ignoreSenders.map((from) => ({ from })) });
  }
  if (hideAutomated ?? config.hideAutomated) rules.push({ count: 'automated_hidden', any: AUTOMATED_SEARCH });
  return rules;
}

/**
 * What one account's listing hides and checks, for the server it is connected to, as `{ scan, rules }`: hidingRules' part
 * goes into the server's search, matchScan's is checked here (`want`: has_attachment's answer; scan is undefined with
 * nothing to check). Automated mail is hidden by the search, except on Gmail (X-GM-EXT-1): it refuses HEADER List-Id "",
 * and takes over 45 seconds for the other headers in a mailbox of 60,000 emails, so there the scan reads the headers of
 * the matches (2.3.2).
 */
export function listingChecks(client, config, { want, includeIgnored, hideAutomated } = {}) {
  const hide = hideAutomated ?? config.hideAutomated;
  const here = hide && hasCap(client, 'X-GM-EXT-1');
  return {
    scan: matchScan(config, { want, hideAutomated: here }),
    rules: hidingRules(config, { includeIgnored, hideAutomated: hide && !here }),
  };
}

/**
 * `query` without the messages the rules hide: NOT (OR ...), in imapflow's form, which nests the ORs two by two itself.
 * It is part of the server's search, so limit, total_matches, new_only and has_attachment's scan see only what is shown.
 * A query that already has a NOT (unanswered's own addresses, B25) keeps it as one more operand of the same OR: NOT (A
 * OR B) is NOT A and NOT B.
 */
const shownOnly = (query, rules) => {
  if (!rules.length) return query;
  const hide = rules.flatMap((r) => r.any);
  return { ...query, not: { or: query.not ? [query.not, ...hide] : hide } };
};

/**
 * `query` with unanswered: true (B25, D33) for one account: UNANSWERED, UNDRAFT and, when the account has any own
 * address a SEARCH FROM can take (ownSearchAddresses), NOT (OR FROM ...) of them, so the server leaves out the
 * account's own mail. Part of the search, as the hiding rules are: limit, the counts and paging see only these.
 */
export function unansweredQuery(query, config) {
  const { all, ...criteria } = query;
  const own = ownSearchAddresses(config);
  return { ...criteria, answered: false, draft: false, ...(own.length ? { not: { or: own.map((from) => ({ from })) } } : {}) };
}

/**
 * How many of `query`'s matches each rule hides, by its count key: one UID-only SEARCH per rule for the matches it
 * catches, which is the matches without the rule less those with it (and never below 0 when mail arrives between the
 * two). A message two rules catch counts in both. `keep` filters the UIDs (new_only: those above the stored UID).
 */
async function hiddenCounts(client, folder, query, rules, keep = () => true) {
  const counts = {};
  for (const rule of rules) counts[rule.count] = (await searchUids(client, { ...query, or: rule.any }, folder)).filter(keep).length;
  return counts;
}

/** The most folders an all_folders search searches. */
export const MAX_SEARCH_FOLDERS = 100;

/** What a listing fetches per message: the summary's fields, the structure for has_attachments, the date for merging. */
export const LIST_FETCH = { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The INTERNALDATE (arrival) of each of `uids`, as a map of UID to time; a UID gone since the SEARCH has none. */
async function arrivalTimes(client, uids) {
  const times = new Map();
  for (let i = 0; i < uids.length; i += DATE_BATCH) {
    for (const row of await fetchByUid(client, uids.slice(i, i + DATE_BATCH), { internalDate: true })) times.set(row.uid, arrival(row));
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

/** `uids` that have a time, newest arrival first (then the higher UID). */
const newestFirst = (uids, times) => uids.filter((u) => times.has(u)).sort((a, b) => times.get(b) - times.get(a) || b - a);

/**
 * The folder's matches for `query`, newest arrival first, from UID SORT (REVERSE ARRIVAL) (RFC 5256, B12 CO5), with
 * the criteria imapflow's SEARCH would send; false when the server refuses it or gives no SORT answer (the caller then
 * orders by INTERNALDATE). The answer is the server's: as imapflow does for SEARCH, only valid UIDs are kept, each
 * once, at most EXPANDED_RANGE_LIMIT of them. A lost connection still fails.
 */
async function sortByArrival(client, query) {
  const everything = !Object.keys(query).length || (Object.keys(query).length === 1 && query.all);
  let criteria = everything ? [{ type: 'ATOM', value: 'ALL' }] : searchCompiler(client, query);
  // SORT always names a charset, without SEARCH's CHARSET keyword.
  if (criteria[0]?.type === 'ATOM' && /^CHARSET$/i.test(criteria[0].value)) criteria = criteria.slice(2);
  const uids = new Set();
  let answered = false;
  let response;
  try {
    response = await client.exec(
      'UID SORT',
      [[{ type: 'ATOM', value: 'REVERSE' }, { type: 'ATOM', value: 'ARRIVAL' }], { type: 'ATOM', value: 'UTF-8' }, ...criteria],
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
      }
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
 * as in 2.1 (the caller lists the folder in folders_by_uid). With has_attachment (`scan`) the scan goes on past
 * `limit`, so every match's INTERNALDATE is fetched and counts against the scan budget; a folder whose matches, plus
 * `limit` structure checks, are more than the budget has left is taken by UID, its newest scanned as far as the budget
 * goes (D25; R2.2, SE2). One with at most `limit` matches needs no dates: all are scanned, and it is taken by UID only
 * when they are more than the budget has left. Otherwise only the dates
 * that can matter are fetched: the `limit` highest UIDs' dates give the oldest of them, D, so the folder's `limit`
 * newest all arrived on or after D, and a second SEARCH with SINCE two days before D (SINCE ignores the time and zone)
 * finds every candidate; more than `dateLimit` dates in all: by UID. All fit: every match is a candidate, and with
 * has_attachment all are scanned, so no date is needed.
 */
async function newestByArrival(client, folder, query, uids, limit, scan, dateLimit) {
  // Newest by UID, built only on the paths that use it.
  const reversed = (byUid) => ({ newest: [...uids].reverse(), byUid });
  if (scan) {
    if (uids.length <= limit) return reversed(!scan.covers(uids.length));
    // The dates must leave at least `limit` structure checks, or a folder whose matches just fit the budget would be
    // listed as searched with nothing checked (R2.2, SE2, CO1): it is taken by UID instead and checked as far as the
    // budget goes.
    if (!scan.takeDates(uids.length, limit)) return reversed(true);
    return { newest: newestFirst(uids, await arrivalTimes(client, uids)), byUid: false };
  }
  if (uids.length <= limit) return reversed(false);
  if (limit > dateLimit) return reversed(true);
  const times = await arrivalTimes(client, uids.slice(-limit));
  let candidates = uids;
  if (times.size === limit) {
    const since = new Date(Math.min(...times.values()) - 2 * DAY_MS);
    if (!(query.since >= since)) {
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
 * CO5), by arrival date (sortByArrival, else newestByArrival). The folder is opened read-only. With `scan`
 * (has_attachment), the matches are checked by structure first, in that order. total is the number of matches;
 * byUid: with `byDate`, the folder's dates couldn't all be fetched (the scan budget, or `dateLimit`), so its matches
 * were taken newest by UID instead. SORT is asked only of a folder of at most `sortLimit` messages. `rules` (B24,
 * hidingRules): the messages they hide are left out of the search itself, and hidden counts how many each hid.
 */
async function folderMatches(
  client,
  folder,
  allMatches,
  limit,
  scan,
  { byDate = false, dateLimit = DATE_FETCH_LIMIT, sortLimit = SORT_MESSAGE_LIMIT, rules = [] } = {}
) {
  const box = await openFolder(client, folder, { readOnly: true });
  const query = shownOnly(allMatches, rules);
  const hidden = await hiddenCounts(client, folder, allMatches, rules);
  const sortable = byDate && hasCap(client, 'SORT') && !(box?.exists > sortLimit);
  const sorted = sortable ? await sortByArrival(client, query) : false;
  const matches = sorted || (await searchUids(client, query, folder)).sort((a, b) => a - b);
  // Every match checked, the folder is listed like any other; else the matches are scanned until `limit` are found.
  const checked = scan && (await scan.checkEveryMatch(client, matches));
  const uids = checked ?? matches;
  const unchecked = checked ? undefined : scan;
  let newest = uids;
  let byUid = false;
  if (!sorted) {
    if (byDate) ({ newest, byUid } = await newestByArrival(client, folder, query, uids, limit, unchecked, dateLimit));
    else newest = [...uids].reverse();
  }
  const wanted = unchecked ? await unchecked.scanMatches(client, newest, limit) : newest.slice(0, limit);
  // Only the UIDs asked for, once each (fetchByUid): an unsolicited FETCH is never listed (2.3 audit, ST1).
  const msgs = await fetchByUid(client, wanted, LIST_FETCH);
  msgs.sort((a, b) => b.uid - a.uid);
  return { total: uids.length, msgs, byUid, hidden };
}

/** A result's count: total_matches (`total`), or what a scan that didn't check every match checked (MatchScan.matchCounts). */
const matchCounts = (scan, total) => (scan ? scan.matchCounts(total) : { total_matches: total });

/**
 * One folder's listing, newest first: total_matches (or, with a scan that didn't check every match, scanned, since only the scanned
 * messages are known), and each message summarized, with its preview unless previews is false. With `rules` (B24)
 * the hidden messages are left out and counted (ignored_hidden, automated_hidden); `format` "compact" gives the
 * messages as lines (present).
 */
export async function listMessages(client, folder, query, limit, { previews = true, scan, rules = [], format } = {}) {
  const { total, msgs, hidden } = await folderMatches(client, folder, query, limit, scan, { rules });
  return {
    ...matchCounts(scan, total),
    ...hidden,
    ...(await presentFolder(client, msgs, { previews, format })),
  };
}

/** One folder's messages (open), newest first as given, presented with their previews unless previews is false. */
async function presentFolder(client, msgs, { previews, format }) {
  const shown = previews && msgs.length ? await fetchPreviews(client, msgs) : null;
  return present(
    msgs.map((msg) => ({ msg, preview: shown ? (shown.get(msg.uid) ?? '') : undefined })),
    { format, previews }
  );
}

/** The highest UID IMAP has. */
const MAX_UID = 4294967295;

/**
 * list_emails with new_only (B23): one folder's listing, as listMessages gives it, but compared with a stored UID.
 * The folder is opened read-only and `after(box)` is given what imapflow reports of it (path, uidValidity, uidNext),
 * returning the stored UID to compare with, or null (no usable entry: the folder's newest `limit` matches by UID, as
 * listMessages lists them). With a stored UID only the matches above it are kept: the search asks for `<stored+1>:*`,
 * and since `N:*` also returns the folder's last message when its UID is below N, every UID is checked again here.
 * When more than `limit` are new, the oldest `limit` are listed (newest first, as always) with moreNew, so marking
 * them checked never passes over a message the client wasn't shown. `baseline`: also give the folder's highest UID
 * (UIDNEXT - 1, else from a search), for a first mark. `rules` and `format` as for listMessages (B24): the hidden
 * messages are left out of the new ones and counted among them; listed gives the UIDs listed, for the mark. `scan`
 * (matchScan's): passedTo is then how far it got when its budget stopped it, which a mark may pass too.
 */
export async function listMessagesAfter(client, folder, allMatches, limit, { previews = true, after, baseline = false, scan, rules = [], format }) {
  const box = await openFolder(client, folder, { readOnly: true });
  // As the folder was opened: a message that arrives later has a UID at or above it.
  const next = box?.uidNext;
  const stored = after(box);
  // The first mark's baseline, taken before the listing: UIDNEXT - 1, else (no UIDNEXT, or one past what a UID can be,
  // from a broken server) the highest UID a search finds now. A message that arrives later is above it, so it is
  // either listed or left new, never marked unseen.
  let top;
  if (baseline && stored === null) {
    top =
      Number.isSafeInteger(next) && next >= 1 && next - 1 <= MAX_UID
        ? next - 1
        : (await searchUids(client, { all: true }, folder)).reduce((m, u) => Math.max(m, u), 0);
  }
  const query = shownOnly(allMatches, rules);
  // In the order they are listed up to `limit`: the newest first, or with a stored UID the oldest.
  let uids;
  let hidden;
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
  const msgs = await fetchByUid(client, wanted, LIST_FETCH);
  msgs.sort((a, b) => b.uid - a.uid);
  let highest;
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
    passedTo,
    highest,
    hidden,
    listed: msgs.map((m) => m.uid),
    shown: await presentFolder(client, msgs, { previews, format }),
  };
}

export const arrival = (msg) => {
  const t = new Date(msg.internalDate ?? msg.envelope?.date ?? 0).getTime();
  return Number.isNaN(t) ? 0 : t;
};

/**
 * The folders an all-folder search covers: every selectable folder except Trash and Junk (by special use, which
 * imapflow also infers from common names, or IMAP_TRASH_FOLDER), INBOX first, at most MAX_SEARCH_FOLDERS.
 */
async function searchableFolders(client, config) {
  const listed = await client.list();
  // As the server opens it, so a name without its prefix, or in other letters, leaves Trash out as a delete finds it.
  const { trash } = config.folders;
  const trashPath = trash ? listedFolder(client, listed.map((b) => b.path), trash) : undefined;
  const boxes = listed.filter(
    (b) =>
      !hasFlag(b.flags, '\\Noselect') &&
      !hasFlag(b.flags, '\\NonExistent') &&
      b.specialUse !== '\\Trash' &&
      b.specialUse !== '\\Junk' &&
      b.path !== trashPath
  );
  const isInbox = (b) => String(b.path).toUpperCase() === 'INBOX';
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
 * of the messages listed. With has_attachment the scan budget is spent folder by folder in that order (on a server
 * without SORT each folder's dates count against it too); the folders it never reached are listed in folders_not_scanned, not
 * folders_searched. A folder whose dates couldn't all be fetched (more matches than the budget has left, D25, or, without
 * has_attachment, more dates than DATE_FETCH_LIMIT) gives its newest by UID, as in 2.1, and is listed in folders_by_uid
 * as well as folders_searched. `rules` and `format` as for listMessages (B24): each count is the sum over the folders
 * searched; a folder whose hidden count can't be searched fails as any search does, never shown unfiltered.
 */
export async function searchAllFolders(client, config, query, limit, { previews = true, scan, rules = [], format } = {}) {
  const { folders, more } = await searchableFolders(client, config);
  const candidates = [];
  const searched = [];
  const failed = [];
  const notScanned = [];
  const byUid = [];
  const hidden = Object.fromEntries(rules.map((r) => [r.count, 0]));
  let total = 0;
  for (const [order, folder] of folders.entries()) {
    if (scan?.stopIfSpent()) {
      notScanned.push(folder);
      continue;
    }
    let found;
    try {
      found = await folderMatches(client, folder, query, limit, scan, {
        byDate: true,
        dateLimit: config.dateFetchLimit ?? DATE_FETCH_LIMIT,
        sortLimit: config.sortMessageLimit ?? SORT_MESSAGE_LIMIT,
        rules,
      });
    } catch (err) {
      if (!client.usable) throw err;
      failed.push({ folder, error: err?.message || String(err) });
      continue;
    }
    searched.push(folder);
    if (found.byUid) byUid.push(folder);
    total += found.total;
    for (const [key, n] of Object.entries(found.hidden)) hidden[key] += n;
    for (const msg of found.msgs) candidates.push({ folder, order, msg });
  }
  // One entry per Message-ID, from the copy that arrived first (then folder order, then UID), as get_thread does
  // (R2.2, SE1; B20): a stranger who reuses an ID learns it only once the real message exists, so a later copy never
  // stands in for the owner's. A copy with a listed copy's From, Subject and Date (copyShape: Gmail's labels) is left
  // out and counted; one that differs matched the search too, so it is listed, as is any later copy of the same shape
  // once, and every listed copy of that ID is flagged. "First" is among the copies read: each folder gave only its
  // `limit` newest matches.
  candidates.sort((a, b) => arrival(a.msg) - arrival(b.msg) || a.order - b.order || a.msg.uid - b.msg.uid);
  const groups = new Map();
  const kept = [];
  for (const c of candidates) {
    const id = messageIdOf(c.msg);
    if (id) {
      if (!groups.has(id)) groups.set(id, new Map());
      const shapes = groups.get(id);
      const shape = copyShape(c.msg);
      const same = shapes.get(shape);
      if (same) {
        same.copies++;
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
  // The copies left out of the messages listed (those of a message past `limit` are not counted, as before)
  const duplicates = chosen.reduce((n, c) => n + c.copies, 0);
  const shown = new Map();
  if (previews) {
    for (const folder of new Set(chosen.map((c) => c.folder))) {
      const msgs = chosen.filter((c) => c.folder === folder).map((c) => c.msg);
      await openFolder(client, folder, { readOnly: true });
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
        preview: previews ? (shown.get(c.folder)?.get(c.msg.uid) ?? '') : undefined,
        duplicate: c.duplicate,
      })),
      { format, previews, folders: true }
    ),
  };
}
