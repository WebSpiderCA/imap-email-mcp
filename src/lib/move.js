/**
 * IMAP Email MCP Server: moving and removing messages, one UID at a time: UID EXPUNGE under UIDPLUS, otherwise only the
 * \Deleted flag, so no other message is ever purged.
 *
 * @license MIT
 */

import { InputError } from './errors.js';
import { hasFlag } from './format.js';
import { hasCap, searchUids } from './imapClient.js';

/**
 * Remove one message by UID without touching any other message.
 * With UIDPLUS this is UID EXPUNGE; without it the message is only flagged \Deleted,
 * because a plain EXPUNGE would also purge every other \Deleted message in the folder.
 * Returns the message's state: 'removed', 'flagged-deleted', 'not-flagged', or 'unknown' when the connection was lost
 * meanwhile: imapflow gives that as a refusal, but the server may have done it before (2.3.2).
 */
export async function removeOne(client, uid) {
  const state = await tryRemove(client, uid);
  return state === 'not-flagged' && !client.usable ? 'unknown' : state;
}

/** removeOne's work, which takes a lost connection for a refusal. */
async function tryRemove(client, uid) {
  if (hasCap(client, 'UIDPLUS')) {
    // messageDelete flags \Deleted, then UID EXPUNGE of this one UID
    if (await client.messageDelete(String(uid), { uid: true })) return 'removed';
    // Refused part-way: report what is left rather than throw, so no caller (after a copy, say) invites a retry
    return originalState(client, uid);
  }
  const ok = await client.messageFlagsAdd(String(uid), ['\\Deleted'], { uid: true });
  return ok ? 'flagged-deleted' : 'not-flagged';
}

/** Where a refused delete or move left the message: gone, flagged \Deleted, or as it was. */
async function originalState(client, uid) {
  try {
    const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
    if (!msg) return 'removed';
    return hasFlag(msg.flags, '\\Deleted') ? 'flagged-deleted' : 'not-flagged';
  } catch {
    // Unknown: 'not-flagged' is the state whose advice (do not retry) is safe either way
    return 'not-flagged';
  }
}

/**
 * move_email's and delete_email's source_message for each state moveOne returns. SOURCE_FLAGGED quotes the
 * 'flagged-deleted' entry through quotedKey at module scope, so without that entry the server doesn't start.
 */
export const SOURCE_MESSAGES = {
  removed: 'removed',
  'flagged-deleted': 'flagged \\Deleted in the source folder, not removed (your mail client will purge it)',
  'not-flagged': 'still in the source folder: copied, but the server refused to flag the original as deleted (do not retry)',
  unknown:
    'may still be in the source folder: copied, but the connection was lost while the original was being removed (do not retry)',
};

/** Whether a message that was copied is still in its folder, or may be: the result is partial, and a retry would copy it again. */
export const mayBeLeft = (original) => original === 'not-flagged' || original === 'unknown';

/**
 * Move one message: MOVE where the session has it, else COPY and then removeOne (UID EXPUNGE under UIDPLUS,
 * otherwise only the \Deleted flag: a plain EXPUNGE would also purge every other \Deleted message in the folder).
 * A refused MOVE falls through to the copy: RFC 6851 §3.3 says each message SHOULD be moved or unaffected even
 * after a NO, and the original is checked first, so a move that did happen isn't copied again.
 * UID COPY and UID STORE are core IMAP4rev1: RFC 3501 §6.4.8, "UID Command", prefixes COPY, FETCH, STORE
 * or SEARCH. UIDPLUS (RFC 4315) adds only UID EXPUNGE and the APPENDUID/COPYUID response codes. hasCap counts
 * IMAP4rev2's folded MOVE and UIDPLUS, so removeOne's flag-only path is for sessions without UIDPLUS, whether MOVE
 * is listed, folded or absent.
 * Returns the new UID (null without COPYUID) and the original's state, as removeOne names it. A connection lost before
 * the copy is known to exist is an error that says the state isn't known: a refusal read off a dropped connection may not
 * be one (2.3.2).
 */
export async function moveOne(client, uid, target) {
  try {
    return await moveOrCopy(client, uid, target);
  } catch (err) {
    throw client.usable ? err : lostWhileMoving(uid, target, err);
  }
}

/** The error for a connection lost while a message was moved. */
const lostWhileMoving = (uid, target, cause) =>
  new Error(
    `The connection was lost while moving UID ${uid} to "${target}" (its state is unknown: check both folders before retrying)`,
    { cause }
  );

/** moveOne's work, whose errors don't know of a lost connection. */
async function moveOrCopy(client, uid, target) {
  const triedMove = hasCap(client, 'MOVE');
  if (triedMove) {
    const res = await client.messageMove(String(uid), target, { uid: true });
    if (res) return { newUid: res.uidMap?.get?.(uid) || null, original: 'removed' };
    if ((await originalState(client, uid)) === 'removed') return { newUid: null, original: 'removed' };
  }
  const res = await client.messageCopy(String(uid), target, { uid: true });
  if (!res) {
    // unchanged: a bulk move reports this UID as failed and goes on with the next
    throw Object.assign(
      new Error(`Server refused to ${triedMove ? 'move or copy' : 'copy'} UID ${uid} to "${target}"; nothing changed`),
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

/** STORE and MOVE on a missing UID succeed silently, so every mutating tool checks first. */
export async function assertExists(client, uid, folder) {
  const found = await searchUids(client, { uid: String(uid) }, folder);
  if (!found.includes(uid)) throw new InputError(`No message with UID ${uid} in "${folder}"`);
}

/**
 * The bulk form's existence check: one UID SEARCH for the listed UIDs, each already through parseUid, so the set is
 * only those integers joined by commas. Only listed UIDs are taken from the answer. Returns the listed UIDs that are
 * in the folder and those that aren't, each in the order given; none found is an error.
 */
export async function partitionExisting(client, uids, folder) {
  const found = new Set(await searchUids(client, { uid: uids.join(',') }, folder));
  const present = uids.filter((uid) => found.has(uid));
  if (!present.length) throw new InputError(`None of the listed UIDs is in "${folder}" (${uids.join(', ')})`);
  return { present, notFound: uids.filter((uid) => !found.has(uid)) };
}

/**
 * move_email and delete_email with uids: one existence check, then moveOne for each UID found, so every MOVE, COPY,
 * STORE and EXPUNGE names one validated UID and each message's outcome is its own. A UID whose original is, or may be, still in
 * the source folder after the copy is partial (do not retry it); one the server refused (moveOne's "nothing changed") is
 * failed and the rest go on. Any other error, or a connection lost, stops the run: that UID is failed with its state
 * unknown, and the UIDs after it are not_attempted.
 */
export async function moveMany(client, uids, source, target) {
  await client.mailboxOpen(source);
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
      res = await moveOne(client, uid, target);
    } catch (err) {
      if (err.unchanged) {
        failed[uid] = err.message;
        continue;
      }
      // A lost connection's error says it already (moveOne)
      failed[uid] = client.usable ? `${err.message} (its state is unknown: check both folders before retrying)` : err.message;
      notAttempted = present.slice(i + 1);
      break;
    }
    (mayBeLeft(res.original) ? partialUids : moved).push(uid);
    if (res.newUid) newUids[uid] = res.newUid;
    sourceMessage[uid] = SOURCE_MESSAGES[res.original];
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
