/**
 * IMAP Email MCP Server: get_thread (B15, D22): by X-GM-THRID in Gmail's All Mail, otherwise by message IDs and
 * subject.
 *
 * @license MIT
 */

import { fromOwner, ownAddresses } from './compose.js';
import { InputError } from './errors.js';
import { openFolder } from './folderCommands.js';
import { hasFlag } from './format.js';
import { messageWithoutAdvice } from './refusals.js';
import { hasCap, resolveSpecialFolder, searchUids } from './imapClient.js';
import { readMail } from './mailText.js';
import { htmlSkippedHint, messageText } from './message.js';
import { copyShape, extractMessageIds, firstId, messageIdOf } from './messageIds.js';
import { fetchByUid, fetchPreviews } from './messageParts.js';
import { SCAN_BATCH } from './matchScan.js';
import { arrival, LIST_FETCH, summarize } from './search.js';

/** The most messages get_thread returns. */
export const MAX_THREAD = 50;

/** Message IDs looked for in one UID SEARCH, each as one HEADER criterion per THREAD_HEADERS field, OR-ed. */
const THREAD_ID_GROUP = 10;

/**
 * The most message IDs the header path follows; the most messages it keeps, and the most its ID searches read; the
 * most same-subject candidates it reads per folder (the newest by UID); the most ID searches it runs per folder.
 */
export const MAX_THREAD_IDS = 500;

export const MAX_THREAD_SCAN = 1000;

export const MAX_SUBJECT_SCAN = 1000;

export const MAX_THREAD_SEARCHES = 100;

/** The most characters (code points) of a normalized subject a SUBJECT search sends. */
const MAX_SUBJECT_SEARCH = 200;

/** A reply's or forward's prefixes, any case and repeated: Re:, Fwd:, Fw:, AW:, SV:, Antw: (B17). */
const SUBJECT_PREFIX = /^(?:(?:re|fwd?|aw|sv|antw)\s*:\s*)+/i;

/** The fields whose message IDs link a conversation; X-Forwarded-Message-Id is a forward's (B14). */
const THREAD_HEADERS = ['message-id', 'in-reply-to', 'references', 'x-forwarded-message-id'];

/** What get_thread fetches per message: a listing's fields and the linking headers (BODY.PEEK, nothing marked read). */
const THREAD_FETCH = { ...LIST_FETCH, headers: THREAD_HEADERS };

/**
 * A message ID that may reach a search: one <id> of printable ASCII without quotes, backslashes or angle brackets, at
 * most 900 characters. extractMessageIds already drops an ID with whitespace (a CRLF) in it; this drops the rest.
 */
export const THREAD_ID = /^<[\x21\x23-\x3b\x3d\x3f-\x5b\x5d-\x7e]{1,898}>$/;

/** An X-GM-THRID as Gmail gives it: an unsigned 64-bit number. */
const GMAIL_THREAD_ID = /^\d{1,20}$/;

/**
 * The most of a message's header IDs the header path takes from a message other than the start (R2.2, SE3): its
 * References root and its newest MAX_LINK_IDS, as RFC 5322 §3.6.4 lets References be trimmed.
 */
export const MAX_LINK_IDS = 50;

/** The text of a header block's References field (folded lines included), or ''. */
const referencesField = (text) => text.match(/^references:(.*(?:\r?\n[ \t].*)*)/im)?.[1] ?? '';

/**
 * A fetched message's link IDs: its envelope's Message-ID and In-Reply-To and the IDs in its linking headers
 * (THREAD_HEADERS), each one that may reach a search (THREAD_ID). With `cap` (every message but the start), at most its
 * References root and the newest MAX_LINK_IDS of its header IDs, so a stranger's message with thousands of IDs holds a
 * bounded number (R2.2, SE3). `cut`: the cap left some out; `dropped`: some are IDs no search can take (a quote, a
 * backslash, a non-ASCII character, over 900 characters; R2.2, SE6). Either may leave links unfollowed.
 */
function linkIds(msg, { cap = false } = {}) {
  const text = msg.headers ? msg.headers.toString() : '';
  const all = extractMessageIds(text);
  const env = msg.envelope || {};
  const own = extractMessageIds([env.messageId, env.inReplyTo].filter(Boolean).join(' '));
  const cut = cap && all.length > MAX_LINK_IDS + 1;
  const picked = [...own, ...(cut ? [...extractMessageIds(referencesField(text)).slice(0, 1), ...all.slice(-MAX_LINK_IDS)] : all)];
  return {
    ids: [...new Set(picked.filter((id) => THREAD_ID.test(id)))],
    cut,
    dropped: own.some((id) => !THREAD_ID.test(id)) || all.some((id) => !THREAD_ID.test(id)),
  };
}

/** A UID SEARCH for messages that are, reply to, refer to or forward any of `ids` (each already a THREAD_ID). */
const linkQuery = (ids) => ({ or: ids.flatMap((id) => THREAD_HEADERS.map((field) => ({ header: { [field]: id } }))) });

/**
 * Fetch `uids` (THREAD_FETCH) in the open folder, SCAN_BATCH at a time, into `into` (a map of UID to message). Each
 * row's link IDs are read (linkIds, capped) into row.links and its linking headers dropped, so what is kept of a
 * message is bounded however long its headers were (R2.2, SE3); at most one batch's headers are held at a time.
 */
async function fetchThreadRows(client, uids, into) {
  const rows = [];
  for (let i = 0; i < uids.length; i += SCAN_BATCH) {
    for (const row of await fetchByUid(client, uids.slice(i, i + SCAN_BATCH), THREAD_FETCH)) {
      row.links = linkIds(row, { cap: true });
      delete row.headers;
      into.set(row.uid, row);
      rows.push(row);
    }
  }
  return rows;
}

/**
 * Gmail's path (X-GM-EXT-1): one UID SEARCH X-GM-THRID in All Mail (`allMail`, the \All folder), opened read-only,
 * and the newest MAX_THREAD_SCAN of what it finds read. `{ msgs, incomplete }` (msgs a map of UID to message,
 * incomplete when more were found than read), or null when All Mail can't be searched (`failed` says why) or the
 * search finds nothing (the start message may be in Trash or Spam, which All Mail leaves out).
 */
async function threadByGmailId(client, allMail, threadId, failed) {
  const msgs = new Map();
  let incomplete = false;
  try {
    await openFolder(client, allMail, { readOnly: true });
    let uids = (await searchUids(client, { threadId }, allMail)).sort((a, b) => a - b);
    if (uids.length > MAX_THREAD_SCAN) {
      incomplete = true;
      uids = uids.slice(-MAX_THREAD_SCAN);
    }
    await fetchThreadRows(client, uids, msgs);
  } catch (err) {
    if (!client.usable) throw err;
    failed.push({ folder: allMail, error: err?.message || String(err) });
    return null;
  }
  return msgs.size ? { msgs, incomplete } : null;
}

/**
 * The start message's IDs to search for, at most MAX_THREAD_IDS: its own Message-ID, its In-Reply-To and the thread's
 * root (the first ID in its References) first, then the rest of its linking headers in order (not capped by
 * MAX_LINK_IDS: it is the one message asked about). `dropped` says whether some were left out: past MAX_THREAD_IDS, or
 * IDs no search can take (R2.2, SE6).
 */
function startIds(start) {
  const refs = start.headers ? referencesField(start.headers.toString()) : '';
  const own = [messageIdOf(start), String(start.envelope?.inReplyTo ?? '').trim(), extractMessageIds(refs)[0] ?? ''];
  const links = linkIds(start);
  const ids = [...new Set([...own, ...links.ids].filter((id) => THREAD_ID.test(id)))];
  return { ids: ids.slice(0, MAX_THREAD_IDS), dropped: ids.length > MAX_THREAD_IDS || links.dropped };
}

/**
 * A subject as the header path searches for it (B17): control characters (CR, LF and the rest) made spaces,
 * whitespace collapsed, the leading Re:/Fwd:/Fw:/AW:/SV:/Antw: prefixes removed. '' for none. Compared without case
 * (subjectKey).
 */
const normalizeSubject = (subject) =>
  String(subject ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().replace(SUBJECT_PREFIX, '').trim();

const subjectKey = (subject) => normalizeSubject(subject).toLowerCase();

/** The text a SUBJECT search sends for a normalized subject: its first MAX_SUBJECT_SEARCH code points. */
const subjectSearchText = (normalized) => [...normalized].slice(0, MAX_SUBJECT_SEARCH).join('').trim();

/**
 * The other servers' path (D22, D30, B17): the start message's folder, Sent and INBOX (only those), each opened
 * read-only. Candidates: the messages whose normalized subject is the start message's (a SUBJECT search, the newest
 * MAX_SUBJECT_SCAN by UID read, then filtered to exact equality; best effort, as the ID searches find the same
 * messages), and the messages the ID searches find (linkQuery, for every ID a kept message carries, the thread's root
 * included). Kept: the start message, every message an ID search finds (it carries a kept ID as the server compares
 * them, which RFC 3501 makes without case), and every candidate whose linking headers share an ID with a message
 * already kept, repeated until nothing joins, so a same-subject message of another conversation never does. The ID
 * searches repeat while kept messages bring new IDs, bounded by MAX_THREAD_IDS, MAX_THREAD_SCAN and MAX_THREAD_SEARCHES.
 * `found` maps each folder to its kept messages (UID to message), the start message already in it; `searched` gets
 * each folder once a search in it has run. A folder that can't be opened or searched by ID goes to `failed` and is
 * left out after. `first` is startIds(start), when the caller already has it. Returns whether links were left
 * unfollowed (a cap was reached).
 */
async function threadByHeaders(client, folders, start, found, failed, searched, first = startIds(start)) {
  let incomplete = first.dropped;
  const keptIds = new Set();
  const searchedIds = new Set();
  /** Each folder's candidates read so far, kept or not: UID to { folder, row, ids, kept }. */
  const pool = new Map(folders.map((f) => [f, new Map()]));
  /** The candidates not yet kept, by each ID they carry. */
  const waiting = new Map();
  let keptCount = 0;
  const keep = (entry) => {
    const queue = [entry];
    while (queue.length) {
      const e = queue.pop();
      if (e.kept) continue;
      if (keptCount >= MAX_THREAD_SCAN) {
        incomplete = true;
        continue;
      }
      e.kept = true;
      keptCount++;
      // A kept message whose IDs were capped or couldn't all be searched may link to messages not found (SE3, SE6)
      if (e.partial) incomplete = true;
      found.get(e.folder).set(e.row.uid, e.row);
      for (const id of e.ids) {
        if (keptIds.has(id)) continue;
        if (keptIds.size >= MAX_THREAD_IDS) {
          incomplete = true;
          continue;
        }
        keptIds.add(id);
        for (const other of waiting.get(id) ?? []) if (!other.kept) queue.push(other);
        waiting.delete(id);
      }
    }
  };
  /** Pool a candidate (once), kept at once when it carries a kept ID; its entry. */
  const add = (folder, row) => {
    if (pool.get(folder).has(row.uid)) return pool.get(folder).get(row.uid);
    const { ids, cut, dropped } = row.links ?? linkIds(row, { cap: true });
    const entry = { folder, row, ids, kept: false, partial: cut || dropped };
    pool.get(folder).set(row.uid, entry);
    if (ids.some((id) => keptIds.has(id))) {
      keep(entry);
      return entry;
    }
    for (const id of ids) {
      if (!waiting.has(id)) waiting.set(id, []);
      waiting.get(id).push(entry);
    }
    return entry;
  };
  const startEntry = { folder: folders[0], row: start, ids: first.ids, kept: false };
  pool.get(folders[0]).set(start.uid, startEntry);
  found.get(folders[0]).delete(start.uid);
  keep(startEntry);
  if (!keptIds.size) return incomplete; // Nothing can link to a message with no IDs.
  // The folders this path couldn't search: its own list, so a folder the Gmail path failed in (All Mail, when its
  // X-GM-THRID search was refused) is still searched by ID here (R2.2, CO2). Every failure also goes to `failed`.
  const failedHere = new Set();
  const failure = (folder, err) => {
    failedHere.add(folder);
    failed.push({ folder, error: err?.message || String(err) });
  };
  const usable = (folder) => !failedHere.has(folder);

  // Same-subject candidates, once per folder.
  const subject = normalizeSubject(start.envelope?.subject);
  const key = subject.toLowerCase();
  if (subject) {
    for (const folder of folders) {
      try {
        await openFolder(client, folder, { readOnly: true });
      } catch (err) {
        if (!client.usable) throw err;
        failure(folder, err);
        continue;
      }
      try {
        let uids = (await searchUids(client, { subject: subjectSearchText(subject) }, folder)).sort((a, b) => b - a);
        searched.add(folder);
        if (uids.length > MAX_SUBJECT_SCAN) {
          incomplete = true;
          uids = uids.slice(0, MAX_SUBJECT_SCAN);
        }
        const fresh = uids.filter((uid) => !pool.get(folder).has(uid)).sort((a, b) => a - b);
        for (const row of await fetchThreadRows(client, fresh, new Map())) {
          if (subjectKey(row.envelope?.subject) === key) add(folder, row);
        }
      } catch (err) {
        if (!client.usable) throw err;
        // Best effort: a server that refuses this search still gets the ID searches, which find the same messages.
      }
    }
  }

  // The ID searches, while kept messages bring IDs not yet searched for.
  let scanned = 1;
  const searches = new Map(folders.map((f) => [f, 0]));
  for (;;) {
    const pending = [...keptIds].filter((id) => !searchedIds.has(id));
    if (!pending.length) break;
    for (const id of pending) searchedIds.add(id);
    for (const folder of folders) {
      if (!usable(folder)) continue;
      const have = pool.get(folder);
      try {
        await openFolder(client, folder, { readOnly: true });
        const uids = new Set();
        for (let i = 0; i < pending.length; i += THREAD_ID_GROUP) {
          if (searches.get(folder) >= MAX_THREAD_SEARCHES) {
            incomplete = true;
            break;
          }
          searches.set(folder, searches.get(folder) + 1);
          for (const uid of await searchUids(client, linkQuery(pending.slice(i, i + THREAD_ID_GROUP)), folder)) uids.add(uid);
          searched.add(folder);
        }
        // What an ID search finds is linked, even when its copy of the ID differs in case: kept, not left waiting.
        for (const uid of uids) if (have.has(uid)) keep(have.get(uid));
        let fresh = [...uids].filter((uid) => !have.has(uid)).sort((a, b) => a - b);
        if (scanned + fresh.length > MAX_THREAD_SCAN) {
          incomplete = true;
          fresh = fresh.slice(0, Math.max(0, MAX_THREAD_SCAN - scanned));
        }
        scanned += fresh.length;
        for (const row of await fetchThreadRows(client, fresh, new Map())) keep(add(folder, row));
      } catch (err) {
        if (!client.usable) throw err;
        failure(folder, err);
      }
    }
  }
  return incomplete;
}

/**
 * The conversation `uid` in `folder` is in (D22), as get_thread and B25's reply check find it. On Gmail (X-GM-EXT-1
 * and a \All folder) its X-GM-THRID searched in All Mail (the start message added from its own folder when All Mail
 * doesn't hold it); otherwise, or when that finds nothing, threadByHeaders. Every folder is opened read-only. Returns
 * the start message, the method, the folders searched and failed, whether links were left unfollowed (`incomplete`),
 * whether the start message had no ID to look for (`unlinked`, headers path only) and `all`: every message found, each
 * `{ folder, order, msg }`, oldest first by INTERNALDATE (then folder order, then UID), copies of one Message-ID
 * included.
 */
async function findThread(client, config, folder, uid) {
  await openFolder(client, folder, { readOnly: true });
  const gmail = hasCap(client, 'X-GM-EXT-1');
  const start = await client.fetchOne(String(uid), { ...THREAD_FETCH, ...(gmail ? { threadId: true } : {}) }, { uid: true });
  if (!start) throw new InputError(`No message with UID ${uid} in "${folder}"`);
  const failed = [];
  const searched = new Set();
  let found = null;
  let method = 'headers';
  let incomplete = false;
  let unlinked = false;
  if (gmail && GMAIL_THREAD_ID.test(String(start.threadId ?? ''))) {
    const allMail = (await client.list()).find((b) => b.specialUse === '\\All' && !hasFlag(b.flags, '\\Noselect'))?.path;
    const res = allMail ? await threadByGmailId(client, allMail, String(start.threadId), failed) : null;
    if (res) {
      // The start message is always listed: from All Mail when it is there (even past the newest MAX_THREAD_SCAN),
      // else from its own folder (All Mail leaves out Spam and Trash).
      const id = messageIdOf(start);
      const holdsStart =
        folder === allMail ? res.msgs.has(start.uid) : Boolean(id) && [...res.msgs.values()].some((m) => messageIdOf(m) === id);
      if (!holdsStart && folder === allMail) res.msgs.set(start.uid, start);
      const own = holdsStart || folder === allMail ? [] : [[folder, new Map([[start.uid, start]])]];
      found = new Map([...own, [allMail, res.msgs]]);
      searched.add(allMail);
      method = 'gmail_thread_id';
      incomplete = res.incomplete;
    }
  }
  if (!found) {
    // D30: the message's folder, Sent and INBOX, each once (INBOX in any case).
    const sent = await resolveSpecialFolder(client, config, 'sent');
    const key = (f) => (/^inbox$/i.test(f) ? 'INBOX' : f);
    const folders = [];
    for (const f of [folder, sent, 'INBOX']) if (f && !folders.some((x) => key(x) === key(f))) folders.push(f);
    found = new Map(folders.map((f) => [f, new Map()]));
    found.get(folder).set(start.uid, start);
    const first = startIds(start);
    unlinked = !first.ids.length;
    incomplete = await threadByHeaders(client, folders, start, found, failed, searched, first);
  }
  const all = [];
  for (const [order, [f, msgs]] of [...found].entries()) for (const msg of msgs.values()) all.push({ folder: f, order, msg });
  all.sort((a, b) => arrival(a.msg) - arrival(b.msg) || a.order - b.order || a.msg.uid - b.msg.uid);
  return { start, method, searched, failed, incomplete, unlinked, all };
}

/**
 * get_thread: the conversation `uid` in `folder` is in (findThread). A message in two folders (same Message-ID) is
 * listed once, the copy that arrived first (SE1); oldest first by INTERNALDATE (then folder, then UID), and with more
 * than MAX_THREAD the newest MAX_THREAD with truncated: true. Every folder is opened read-only and previews use
 * BODY.PEEK, so nothing is marked read.
 */
export async function readThread(client, config, folder, uid, { previews, text }) {
  const { method, searched, failed, incomplete, all } = await findThread(client, config, folder, uid);
  // One entry per Message-ID (R2.2, SE1): the copy that arrived first (then folder order, then UID). A stranger who
  // reuses an ID learns it only once the real message exists, so a later copy (in INBOX, say) never stands in for the
  // owner's in Sent. Copies that differ in From, Subject or Date are flagged duplicate_message_id, and the start message,
  // when it is such a later copy, is listed as well: it is the one asked about.
  const groups = new Map();
  const candidates = [];
  for (const c of all) {
    const id = messageIdOf(c.msg);
    const group = id ? groups.get(id) : undefined;
    if (!group) {
      if (id) groups.set(id, { shape: copyShape(c.msg), listed: [c] });
      candidates.push(c);
    } else if (copyShape(c.msg) !== group.shape) {
      for (const listed of group.listed) listed.duplicate = true;
      c.duplicate = true;
      if (c.folder === folder && c.msg.uid === uid) {
        group.listed.push(c);
        candidates.push(c);
      }
    }
  }
  const total = candidates.length;
  const chosen = candidates.slice(-MAX_THREAD);
  const shown = new Map();
  if (previews) {
    for (const f of new Set(chosen.map((c) => c.folder))) {
      await openFolder(client, f, { readOnly: true });
      shown.set(f, await fetchPreviews(client, chosen.filter((c) => c.folder === f).map((c) => c.msg)));
    }
  }
  const texts = text ? await threadTexts(client, chosen, text) : null;
  return {
    folder,
    uid,
    method,
    folders_searched: [...searched],
    ...(failed.length ? { folders_failed: failed } : {}),
    total,
    ...(total > chosen.length ? { truncated: true } : {}),
    ...(incomplete ? { links_not_followed: true } : {}),
    ...(texts?.reached ? { text_budget_reached: true } : {}),
    messages: chosen.map((c) => ({
      ...summarize(c.msg, { folder: c.folder, preview: previews ? (shown.get(c.folder)?.get(c.msg.uid) ?? '') : undefined }),
      // The first ID each header holds, at most 900 bytes, not the header as the sender wrote it (R2.2, SE7)
      message_id: firstId(c.msg.envelope?.messageId),
      in_reply_to: firstId(c.msg.envelope?.inReplyTo),
      ...(c.duplicate ? { duplicate_message_id: true } : {}),
      ...(texts ? texts.shown.get(c) : {}),
    })),
  };
}

/** The most of a message's source include_text reads (B26); a larger message is left to get_email. */
export const MAX_THREAD_TEXT_BYTES = 1024 * 1024;

/** How many sources include_text fetches at once: at most this many MAX_THREAD_TEXT_BYTES are held. */
const TEXT_BATCH = 10;

/**
 * include_text's read of `batch` (at most TEXT_BATCH entries of `chosen`): each message's text, read as get_email reads
 * it (messageText, trimmed with `trim`), one folder at a time, each opened read-only (BODY.PEEK, nothing marked read).
 * The sizes are fetched first, and a message over MAX_THREAD_TEXT_BYTES gets text_omitted: "too large" without its
 * source fetched; then at most MAX_THREAD_TEXT_BYTES + 1 bytes of each other source. One that can't be read gets
 * text_omitted: "failed: <why>" and the others still come back; a lost connection is an error. Each text is kept to
 * `budget` characters (no message gets more), with its length in `chars` to tell a cut. `html_skipped` says why HTML that
 * belongs in the text isn't in it (readMail), and `has_html` marks an email with HTML that has no text.
 */
async function batchTexts(client, batch, { trim, budget }) {
  const read = new Map();
  const failed = (c, err) => read.set(c, { text_omitted: `failed: ${err?.message || String(err)}` });
  for (const f of new Set(batch.map((c) => c.folder))) {
    const here = batch.filter((c) => c.folder === f);
    try {
      await openFolder(client, f, { readOnly: true });
      const sizes = new Map();
      for (const row of await fetchByUid(client, here.map((c) => c.msg.uid), { size: true })) {
        sizes.set(row.uid, row.size);
      }
      const wanted = [];
      for (const c of here) {
        if (sizes.get(c.msg.uid) > MAX_THREAD_TEXT_BYTES) read.set(c, { text_omitted: 'too large' });
        else wanted.push(c);
      }
      const rows = new Map();
      if (wanted.length) {
        const query = { size: true, source: { maxLength: MAX_THREAD_TEXT_BYTES + 1 } };
        for (const row of await fetchByUid(client, wanted.map((c) => c.msg.uid), query)) rows.set(row.uid, row);
      }
      for (const c of wanted) {
        const row = rows.get(c.msg.uid);
        if (!row?.source) {
          failed(c, 'the server gave no source for it');
        } else if (row.size > MAX_THREAD_TEXT_BYTES || row.source.length > MAX_THREAD_TEXT_BYTES) {
          read.set(c, { text_omitted: 'too large' });
        } else {
          try {
            const { mail, text: whole, htmlSkipped } = await readMail(row.source);
            const { text, fields } = messageText({ text: whole, subject: mail.subject }, { trim });
            if (htmlSkipped) fields.html_skipped = htmlSkippedHint(htmlSkipped);
            if (mail.html && !whole.trim()) fields.has_html = true;
            // A slice of a string keeps the whole string in memory, and a batch of texts made from HTML can be very long.
            const kept = Buffer.from(text.slice(0, budget), 'utf16le').toString('utf16le');
            read.set(c, { text: kept, chars: text.length, fields });
          } catch (err) {
            failed(c, err);
          }
        }
        rows.delete(c.msg.uid);
      }
    } catch (err) {
      if (!client.usable) throw err;
      for (const c of here) if (!read.has(c)) failed(c, err);
    }
  }
  return read;
}

/**
 * get_thread's include_text (B26): each listed message's text (`chosen`, oldest first; batchTexts) over the connection
 * get_thread holds. The texts share `budget` characters (MAX_BODY_CHARS), filled newest first: the message that
 * overflows it is cut to fit (text_truncated: true), every older one gets text_omitted: "result limit" (even one
 * batchTexts found too large or failed: the limit comes first), and `reached` says so. The messages are read newest
 * first, TEXT_BATCH at a time (at most TEXT_BATCH MAX_THREAD_TEXT_BYTES held), and no further batch once the budget is
 * spent (the batch that spends it was read whole). `shown` maps each entry of `chosen` to the fields its message gains.
 */
async function threadTexts(client, chosen, { trim, budget }) {
  const shown = new Map();
  let left = budget;
  let reached = false;
  const newest = [...chosen].reverse();
  for (let i = 0; i < newest.length; i += TEXT_BATCH) {
    const batch = newest.slice(i, i + TEXT_BATCH);
    const read = left > 0 ? await batchTexts(client, batch, { trim, budget }) : new Map();
    for (const c of batch) {
      if (left === 0) {
        shown.set(c, { text_omitted: 'result limit' });
        reached = true;
        continue;
      }
      // Defensive: batchTexts sets every entry of its batch, or throws.
      const r = read.get(c) ?? { text_omitted: 'failed: not read' };
      if (r.text_omitted) shown.set(c, r);
      else if (r.chars <= left) {
        shown.set(c, { text: r.text, ...r.fields });
        left -= r.chars;
      } else {
        shown.set(c, { text: r.text.slice(0, left), text_truncated: true, ...r.fields });
        left = 0;
        reached = true;
      }
    }
  }
  return { shown, reached };
}

/**
 * B25's check before a reply to `uid` in `folder` is sent or saved: whether a newer message in its conversation, from
 * anyone but the owner, is there to reply to instead. The conversation is found as get_thread finds it (findThread),
 * within its bounds, on the reply's own connection. Every message found counts except the original (and its copies,
 * by Message-ID), the owner's own (From one of ownAddresses: a follow-up after the owner's reply is the usual case) and
 * drafts; the newest of them by get_thread's order (INTERNALDATE, else the Date header) that arrived after the
 * original is `newer`, as a listing shows it (folder, uid, date, from, subject). A check that can't decide never
 * refuses: when the lookup fails, a folder can't be searched, a bound left links unfollowed or the original has no ID
 * to link by, `status` is "not checked: <why>"; with nothing newer, "checked".
 */
export async function newerInThread(client, config, folder, uid) {
  let found;
  try {
    found = await findThread(client, config, folder, uid);
  } catch (err) {
    return { status: `not checked: the conversation could not be read (${messageWithoutAdvice(err)})` };
  }
  if (found.unlinked) return { status: 'not checked: the message has no usable Message-ID, In-Reply-To or References to find its conversation by' };
  if (found.incomplete) {
    return { status: 'not checked: the conversation reached a bound get_thread follows (links_not_followed), so a newer message may be missing' };
  }
  if (found.failed.length) {
    return { status: `not checked: ${found.failed.map((f) => JSON.stringify(f.folder)).join(', ')} could not be searched` };
  }
  const own = ownAddresses(config);
  const id = messageIdOf(found.start);
  const after = arrival(found.start);
  // The original's UID in each folder it is in (its copies by Message-ID: Gmail's All Mail), to order a message that
  // arrived in the same second (2.3 audit, RS4).
  const startUid = new Map([[folder, uid]]);
  for (const c of found.all) if (id && messageIdOf(c.msg) === id && !startUid.has(c.folder)) startUid.set(c.folder, c.msg.uid);
  let newest = null;
  let tie = null;
  // Oldest first, so the last one that counts is the newest.
  for (const c of found.all) {
    if ((c.folder === folder && c.msg.uid === uid) || (id && messageIdOf(c.msg) === id)) continue;
    if (fromOwner(c.msg, own) || hasFlag(c.msg.flags, '\\Draft')) continue;
    const t = arrival(c.msg);
    if (t > after) newest = c;
    else if (t === after) {
      // INTERNALDATE counts whole seconds: in one folder a higher UID arrived later; across folders it can't be told.
      const mine = startUid.get(c.folder);
      if (mine === undefined) tie = c;
      else if (c.msg.uid > mine) newest = c;
    }
  }
  if (!newest) {
    if (tie) {
      return {
        status: `not checked: UID ${tie.msg.uid} in ${JSON.stringify(tie.folder)} arrived in the same second as this message, in another folder, so which is newer can't be told`,
      };
    }
    return { status: 'checked' };
  }
  const { folder: f, uid: u, date, from, subject } = summarize(newest.msg, { folder: newest.folder });
  const env = newest.msg.envelope || {};
  const addresses = (list) => (list || []).filter((a) => a?.address).map((a) => String(a.address));
  const fromAddresses = addresses(env.from);
  const replyTo = addresses(env.replyTo);
  // Where a reply to it would go (compose.js's rule: its Reply-To, else its From, less the owner's own addresses and
  // repeats, as replyRecipients takes them; 2.3 review), and whether that Reply-To isn't its From (as sets).
  const taken = new Set(own);
  const to = (replyTo.length ? replyTo : fromAddresses).filter((a) => !taken.has(a.toLowerCase()) && taken.add(a.toLowerCase()));
  const lower = (list) => new Set(list.map((a) => a.toLowerCase()));
  const [fromSet, replySet] = [lower(fromAddresses), lower(replyTo)];
  const differs = replySet.size > 0 && (replySet.size !== fromSet.size || [...replySet].some((a) => !fromSet.has(a)));
  const ownOnly = !to.length && (replyTo.length > 0 || fromAddresses.length > 0);
  return { newer: { folder: f, uid: u, date, from, subject, replyTo: to, replyToDiffers: differs, ownOnly } };
}
