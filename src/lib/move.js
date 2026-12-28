/**
 * IMAP Email MCP Server: moving and removing messages, one UID at a time: UID EXPUNGE under UIDPLUS,
 * otherwise only the \Deleted flag, so no other message is ever purged.
 *
 * @license MIT
 */

import { ImapError, InputError } from './errors.js';
import { openFolder } from './folderCommands.js';
import { hasFlag } from './format.js';
import { hasCap, searchUids } from './imapClient.js';
import { askedToWait, serverSaid, wasRefused, withWords } from './refusals.js';

/**
 * The reason for a message whose move a lost connection cut short: it may have been copied or moved.
 *
 * @param uid The message's UID.
 * @param target The folder it was to be moved to.
 * @return The text, for the error (moveOne) or the bulk result (moveMany).
 */
const lostWhileMoving = (uid, target) =>
  `The connection was lost while moving UID ${uid} to "${target}" (its state is unknown: check both folders before retrying)`;

/**
 * Remove one message by UID without touching any other message.
 * With UIDPLUS this is UID EXPUNGE; without it the message is only flagged \Deleted,
 * because a plain EXPUNGE would also purge every other \Deleted message in the folder.
 *
 * @param client The connected client, with the message's folder open read-write.
 * @param uid The message's UID, already through parseUid (a single positive integer): the only UID a command names.
 * @return A promise that resolves to the message's state. With UIDPLUS: `removed` when imapflow's messageDelete (the
 *   \Deleted flag, then UID EXPUNGE of this one UID) succeeds; when it is refused part-way, what originalState finds
 *   (reported rather than thrown, so no caller, after a copy say, invites a retry). Without UIDPLUS: `flagged-deleted`
 *   when the STORE succeeds, `not-flagged` when it is refused. In place of `not-flagged`, `unknown` when the connection was lost
 *   meanwhile: imapflow gives that as a refusal, but the server may have done it before. Rejects with imapflow's error
 *   when the STORE or EXPUNGE rejects.
 */
export async function removeOne(client, uid) {
  const state = await tryRemove(client, uid);
  return state === 'not-flagged' && !client.usable ? 'unknown' : state;
}

/**
 * removeOne's work, which takes a lost connection for a refusal.
 *
 * @param client As removeOne's.
 * @param uid As removeOne's.
 * @return As removeOne's, without `unknown`.
 */
async function tryRemove(client, uid) {
  if (hasCap(client, 'UIDPLUS')) {
    // messageDelete flags \Deleted, then UID EXPUNGE of this one UID
    if (await client.messageDelete(String(uid), { uid: true })) return 'removed';
    // Refused part-way: report what is left rather than throw, so no caller (after a copy, say) invites a retry
    // An EXPUNGE is only sent once the flag is set, so that much is known when the flags can't be read
    return originalState(client, uid, wasRefused(client, 'EXPUNGE') ? 'flagged-deleted' : 'not-flagged');
  }
  const ok = await client.messageFlagsAdd(String(uid), ['\\Deleted'], { uid: true });
  return ok ? 'flagged-deleted' : 'not-flagged';
}

/**
 * Where a refused delete or move left the message: gone, flagged \Deleted, or as it was.
 *
 * @param client The connected client, with the message's folder open.
 * @param uid The message's UID, already through parseUid.
 * @param unread The state when the fetch fails: `not-flagged` unless more is known, since its advice, do not retry, is
 *   safe either way.
 * @return A promise that resolves to `removed` when a UID FETCH of its flags finds no message, `flagged-deleted` when
 *   it has \Deleted, else `not-flagged`; and `unread` when the fetch fails. Never rejects.
 */
async function originalState(client, uid, unread = 'not-flagged') {
  try {
    const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
    if (!msg) return 'removed';
    return hasFlag(msg.flags, '\\Deleted') ? 'flagged-deleted' : 'not-flagged';
  } catch {
    return unread;
  }
}

/**
 * move_email's and delete_email's source_message for each state moveOne returns. SOURCE_FLAGGED quotes the
 * 'flagged-deleted' entry through quotedKey at module scope, so without that entry the server doesn't start. Its keys
 * are OriginalState.
 */
export const SOURCE_MESSAGES = {
  removed: 'removed',
  'flagged-deleted': 'flagged \\Deleted in the source folder, not removed (your mail client will purge it)',
  'not-flagged':
    'still in the source folder: copied, but the server refused to flag the original as deleted (do not retry)',
  unknown:
    'may still be in the source folder: copied, but the connection was lost while the original was being removed (do not retry)',
};

/**
 * Whether a message that was copied is still in its folder, or may be: the result is partial, and a retry would copy it again.
 *
 * @param original The original's state, as removeOne names it.
 * @return Whether it is, or may be, left there without the \Deleted flag.
 */
export const mayBeLeft = (original) => original === 'not-flagged' || original === 'unknown';

/**
 * What the mail server said when removeOne, just now, was refused: of the EXPUNGE, or of the \Deleted flag before it. Not by
 * the state: a message that had the flag already is `flagged-deleted` after a refused flag too.
 *
 * @param client The connection that the message was to be removed on.
 * @return serverSaid's text; "" where nothing was refused (only flagged, without UIDPLUS).
 */
export const removalWords = (client) => serverSaid(client, 'EXPUNGE') || serverSaid(client, 'STORE');

/**
 * What a result says of the original's state, with the mail server's words when it refused to remove it.
 *
 * @param client The connection that the original was to be removed on.
 * @param messages The text for each state: SOURCE_MESSAGES, or a tool's own for a draft.
 * @param state What became of the original: a key of `messages`.
 * @return The state's text, with removalWords before its advice.
 */
export const originalMessage = (client, messages, state) => {
  if (state === 'removed') return messages[state];
  const text = askedToWait(client, 'STORE')
    ? messages[state].replace('the server refused to flag', 'the server asked to wait and did not flag')
    : messages[state];
  return withWords(text, removalWords(client));
};

/**
 * Move one message: MOVE where the session has it, else COPY and then removeOne (UID EXPUNGE under UIDPLUS,
 * otherwise only the \Deleted flag: a plain EXPUNGE would also purge every other \Deleted message in the folder).
 * A refused MOVE falls through to the copy: RFC 6851 §3.3 says each message SHOULD be moved or unaffected even
 * after a NO, and the original is checked first, so a move that did happen isn't copied again.
 * UID COPY and UID STORE are core IMAP4rev1: RFC 3501 §6.4.8, "UID Command", prefixes COPY, FETCH, STORE
 * or SEARCH. UIDPLUS (RFC 4315) adds only UID EXPUNGE and the APPENDUID/COPYUID response codes. hasCap counts
 * IMAP4rev2's folded MOVE and UIDPLUS, so removeOne's flag-only path is for sessions without UIDPLUS, whether MOVE
 * is listed, folded or absent.
 *
 * @param client The connected client, with the source folder open read-write.
 * @param uid The message's UID, already through parseUid: every MOVE, COPY, STORE and EXPUNGE names it alone.
 * @param target The folder to move it to.
 * @return A promise that resolves to the new UID (null without COPYUID, or when its map has no entry for this UID)
 *   and the original's state, as removeOne names it: `removed` after a MOVE, and after a refused MOVE that
 *   originalState finds did happen (then nothing is copied). Rejects with an ImapError marked `unchanged: true` when
 *   the COPY is refused ("Server refused to move or copy UID …" after a refused MOVE, "to copy" without MOVE; "nothing
 *   changed"), or, with `stop: true` too, when the server asks to wait (askedToWait); with imapflow's error when the MOVE or COPY rejects; and as removeOne rejects. Once the copy exists, a
 *   refused removal is reported as the original's state, never thrown, so a retry can't duplicate the message. With the
 *   connection lost, "nothing changed" isn't sure: moveOne and moveMany say so.
 */
async function tryMove(client, uid, target) {
  const triedMove = hasCap(client, 'MOVE');
  if (triedMove) {
    const res = await client.messageMove(String(uid), target, { uid: true });
    if (res) return { newUid: res.uidMap?.get?.(uid) || null, original: 'removed' };
    // Read now, before the next command. A server that asks to wait would only do so again for the copy.
    const wait = askedToWait(client, 'MOVE', `UID ${uid} was not moved`);
    if ((await originalState(client, uid)) === 'removed') return { newUid: null, original: 'removed' };
    if (wait) throw Object.assign(wait, { unchanged: true, stop: true });
  }
  const res = await client.messageCopy(String(uid), target, { uid: true });
  if (!res) {
    const wait = askedToWait(client, 'COPY', `UID ${uid} was not moved`);
    if (wait) throw Object.assign(wait, { unchanged: true, stop: true });
    // unchanged: a bulk move reports this UID as failed and goes on with the next
    throw Object.assign(
      new ImapError(
        `Server refused to ${triedMove ? 'move or copy' : 'copy'} UID ${uid} to "${target}"${serverSaid(client, 'COPY')}; nothing changed`
      ),
      { unchanged: true }
    );
  }
  // The copy exists now: a refusal, or a connection lost from here on, is reported instead of thrown, so a retry can't
  // duplicate the message.
  const newUid = res.uidMap?.get?.(uid) || null;
  try {
    return { newUid, original: await removeOne(client, uid) };
  } catch (err) {
    if (client.usable) throw err;
    return { newUid, original: 'unknown' };
  }
}

/**
 * Move one message (tryMove), for move_email and delete_email with one uid. An error read off a lost connection never says
 * that nothing changed: the server may have copied or moved the message before it.
 *
 * @param client The connected client, with the source folder open read-write.
 * @param uid The message's UID, already through parseUid.
 * @param target The folder to move it to.
 * @return A promise that resolves as tryMove does. Rejects with an ImapError that names the unknown state
 *   (lostWhileMoving) when the connection is no longer usable, and as tryMove rejects otherwise.
 */
export async function moveOne(client, uid, target) {
  try {
    return await tryMove(client, uid, target);
  } catch (err) {
    if (client.usable) throw err;
    throw new ImapError(lostWhileMoving(uid, target), { cause: err });
  }
}

/**
 * STORE and MOVE on a missing UID succeed silently, so every mutating tool checks first.
 *
 * @param client The connected client, with `folder` open.
 * @param uid The message's UID, already through parseUid: the UID SEARCH names it alone.
 * @param folder The open folder's name, for the errors.
 * @return A promise that resolves when the search lists the message. Rejects with InputError ("No message with UID …")
 *   when it doesn't, and as searchUids rejects.
 */
export async function assertExists(client, uid, folder) {
  const found = await searchUids(client, { uid: String(uid) }, folder);
  if (!found.includes(uid)) throw new InputError(`No message with UID ${uid} in "${folder}"`);
}

/**
 * The bulk form's existence check: one UID SEARCH for the listed UIDs, each already through parseUid, so the set is
 * only those integers joined by commas. Only listed UIDs are taken from the answer. Returns the listed UIDs that are
 * in the folder and those that aren't, each in the order given; none found is an error.
 *
 * @param client The connected client, with `folder` open.
 * @param uids The listed UIDs, each already through parseUid (never a range or `*`).
 * @param folder The open folder's name, for the error.
 * @return A promise that resolves to `present` (the listed UIDs the search found) and `notFound` (the others), each in
 *   the order given. Rejects with InputError ("None of the listed UIDs is in …") when none is found, and as
 *   searchUids rejects.
 */
export async function partitionExisting(client, uids, folder) {
  const found = new Set(await searchUids(client, { uid: uids.join(',') }, folder));
  const present = uids.filter((uid) => found.has(uid));
  if (!present.length) throw new InputError(`None of the listed UIDs is in "${folder}" (${uids.join(', ')})`);
  return { present, notFound: uids.filter((uid) => !found.has(uid)) };
}

/**
 * move_email and delete_email with uids: one existence check, then tryMove for each UID found, so every MOVE, COPY,
 * STORE and EXPUNGE names one validated UID and each message's outcome is its own. A UID whose original is, or may be, still in
 * the source folder after the copy is partial (do not retry it); one the server refused (tryMove's "nothing changed") is
 * failed and the rest go on, unless it asks to wait. Any other error, or a connection lost, stops the run: that UID is failed with its state
 * unknown, and the UIDs after it are not_attempted.
 *
 * @param client The connected client.
 * @param uids The listed UIDs, each already through parseUid (parseUidTarget takes at most MAX_BULK and drops
 *   duplicates). The loop runs at most once per UID found, so the list bounds it.
 * @param source The folder to move them from, opened here.
 * @param target The folder to move them to.
 * @return A promise that resolves to move_email's bulk result: each UID found in `moved`, `partial_uids`, `failed` or
 *   `not_attempted`, the others in `not_found`, with `new_uids` and `source_message` for the moved and partial ones.
 *   Rejects, before anything is moved, as mailboxOpen and partitionExisting reject (InputError when none of the UIDs
 *   is in `source`); and with TypeError when tryMove rejects with null or undefined.
 */
export async function moveMany(client, uids, source, target) {
  await openFolder(client, source);
  const { present, notFound } = await partitionExisting(client, uids, source);
  const moved = [];
  const partialUids = [];
  const failed = {};
  const newUids = {};
  const sourceMessage = {};
  let notAttempted = [];
  for (const [i, uid] of present.entries()) {
    if (!client.usable) {
      notAttempted = present.slice(i);
      break;
    }
    let res;
    try {
      res = await tryMove(client, uid, target);
    } catch (err) {
      const failure = err;
      // "nothing changed" is only sure while the connection is up: a refusal read off a dropped one may not be one
      if (failure.unchanged && client.usable) {
        // Only tryMove's own refusal is marked unchanged, and its message is text
        failed[uid] = failure.message;
        if (!failure.stop) continue;
        notAttempted = present.slice(i + 1);
        break;
      }
      // The state-unknown reason stands alone: a refusal's "nothing changed" is not repeated next to it
      failed[uid] = client.usable
        ? `${failure.message} (its state is unknown: check both folders before retrying)`
        : lostWhileMoving(uid, target);
      notAttempted = present.slice(i + 1);
      break;
    }
    (mayBeLeft(res.original) ? partialUids : moved).push(uid);
    if (res.newUid) newUids[uid] = res.newUid;
    sourceMessage[uid] = originalMessage(client, SOURCE_MESSAGES, res.original);
    // The copy is made, but the server asks to wait: it would only do so again for the next one.
    if (res.original !== 'removed' && (askedToWait(client, 'STORE') || askedToWait(client, 'EXPUNGE'))) {
      notAttempted = present.slice(i + 1);
      break;
    }
  }
  return {
    moved,
    ...(partialUids.length ? { partial: true, partial_uids: partialUids } : {}),
    not_found: notFound,
    ...(Object.keys(failed).length ? { failed } : {}),
    ...(notAttempted.length ? { not_attempted: notAttempted } : {}),
    from: source,
    to: target,
    new_uids: Object.keys(newUids).length ? newUids : null,
    source_message: sourceMessage,
  };
}
