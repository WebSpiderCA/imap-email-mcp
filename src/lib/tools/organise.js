/**
 * IMAP Email MCP Server: the organise group's tools (B16): move_email, mark_email, delete_email.
 *
 * @license MIT
 */

import { ImapError, InputError } from '../errors.js';
import { openFolder } from '../folderCommands.js';
import { hasCap, requireSpecialFolder, sameFolder, withImap } from '../imapClient.js';
import { assertExists, mayBeLeft, moveMany, moveOne, originalMessage, partitionExisting, removalWords, removeOne, SOURCE_MESSAGES } from '../move.js';
import { askedToWait, refusalWords, serverSaid } from '../refusals.js';
import { MAX_BULK, optionalBool, parseFolder, parseUidTarget } from '../validation.js';
import { flaggedHint, folderProp, partialHint, quotedKey, uidProp } from './common.js';

const SOURCE_FLAGGED = ['a source_message of', quotedKey(SOURCE_MESSAGES['flagged-deleted']), 'the original'];

/** mark_email's, move_email's and delete_email's list of UIDs, the alternative to uid. */
const uidsProp = (verb) => ({
  type: 'array',
  items: { type: 'integer', minimum: 1 },
  minItems: 1,
  maxItems: MAX_BULK,
  description: `UIDs to ${verb}, each a single number (up to ${MAX_BULK}; duplicates count once); or give uid`,
});

export function organiseTools(config) {
  return [
    {
      name: 'move_email',
      description:
        'Move one email (uid), or many (uids), to another folder (archive, junk, a custom folder).' +
        flaggedHint('moved', ...SOURCE_FLAGGED) +
        partialHint('moved is false: the email was copied to the target, and is or may be still in the source folder (source_message)') +
        ` With uids (up to ${MAX_BULK}), each email is moved on its own and the result reports each UID: moved lists ` +
        'the moved ones, not_found those not in the source folder (skipped), and source_message and new_uids are ' +
        'keyed by UID. partial: true there means the UIDs in partial_uids were copied but are, or may be, still in the source ' +
        'folder: do not retry those; tell the user. failed gives a reason per UID: "nothing changed" where the server ' +
        'refused it, that it asks to wait (move it again in a few minutes), or "its state is unknown" where the connection was lost during it ("The connection was lost ' +
        'while moving UID <uid> to "<folder>" (its state is unknown: check both folders before retrying)": it may ' +
        'have been copied or moved). not_attempted lists the UIDs left untouched because the connection was lost, ' +
        'or because the server asked to wait (failed or source_message has that for the UID before them): move those again later.',
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp('Message UID (a single number from list_emails or search_emails); or give uids'),
          uids: uidsProp('move'),
          source_folder: folderProp('Folder the emails are in now (default: INBOX)'),
          target_folder: folderProp('Destination folder (see list_folders)'),
        },
        required: ['target_folder'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: 'mark_email',
      description:
        'Mark one email (uid), or many (uids), read/unread and/or flagged/unflagged.' +
        ` With uids (up to ${MAX_BULK}) the result lists updated, not_found (not in the folder, skipped) and, when ` +
        'any, not_updated (the server refused a change for those or asked to wait, or the connection was lost during it; the other ' +
        'change may have been made; marking them again is safe), reason (the server\'s words for the first refusal that had any, or that it asks to wait: then mark the rest again in a few minutes) and not_attempted (the connection was lost or the server asked to wait before ' +
        'those, or another error stopped the run there; marking them again is safe). flags_added and flags_removed are the changes asked for, made on the ' +
        'updated UIDs. With uid the result has the email\'s flags as they are now, and not_updated and reason as above when ' +
        'the server refused a change or asked to wait.',
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp('Message UID (a single number from list_emails or search_emails); or give uids'),
          uids: uidsProp('mark'),
          folder: folderProp(),
          seen: { type: 'boolean', description: 'true = read, false = unread' },
          flagged: { type: 'boolean', description: 'true = flagged/starred, false = not' },
        },
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: 'delete_email',
      description:
        (config.allowPermanentDelete
          ? 'Move one email (uid), or many (uids), to Trash. With permanent=true, remove it for good (cannot be undone): there is no copy in Trash. ' +
            'deleted: false means that it was not; partial: true then says it is flagged \\Deleted for the ' +
            "user's mail client to purge, or on Gmail is now in Trash (source_message says which): do not retry. permanent=true takes one uid only: with uids it is refused."
          : 'Move one email (uid), or many (uids), to Trash (recoverable). Permanent deletion is disabled on this server.') +
        ' For one uid:' +
        flaggedHint('deleted', ...SOURCE_FLAGGED) +
        partialHint('deleted (one uid) is false: the email isn\'t gone, or may not be (source_message says where it is)') +
        ` With uids (up to ${MAX_BULK}), each email is moved to Trash on its own and the result is move_email's for uids ` +
        '(moved, not_found, partial and partial_uids: copied to Trash but are, or may be, still in the folder, do not retry those; ' +
        'failed, not_attempted, new_uids, source_message) with deleted_to, the Trash folder, in place of to. uids in ' +
        'the Trash folder itself (by any spelling of its name) are refused: a delete with uids never deletes for good.',
      inputSchema: {
        type: 'object',
        properties: {
          uid: uidProp('Message UID (a single number from list_emails or search_emails); or give uids'),
          uids: uidsProp('move to Trash'),
          folder: folderProp(),
          ...(config.allowPermanentDelete
            ? {
                permanent: {
                  type: 'boolean',
                  description: 'Delete for good instead of moving to Trash (default false); one uid only, not with uids',
                },
              }
            : {}),
        },
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
  ];
}

/**
 * Gmail's own ID of a message (X-GM-MSGID, or EMAILID), which it keeps in every folder; imapflow asks for it in each
 * FETCH. null when there is no such message, or it came without one.
 */
async function getEmailId(client, uid) {
  const row = await client.fetchOne(String(uid), { uid: true }, { uid: true });
  return (row && row.emailId) || null;
}

/**
 * Delete one message for good on Gmail (2.3.2). There an EXPUNGE only takes the folder's label off, and the message stays
 * in All Mail; only one in Trash (or Spam) is really deleted. So it is moved to Trash first, which takes it out of every
 * other folder, and then UID EXPUNGE there names the UID that the move gave, once the message there is seen to have the
 * same ID: with a wrong UID, or one from before Trash was numbered anew, another message would be gone for good.
 * `folder` is open read-write and has the message. Without a Trash folder over IMAP, or an ID, it is refused before any
 * change; a connection lost during the move or after it is an error that says where the message may be.
 */
async function expungeGmail(client, uid, folder) {
  // Gmail's own Trash, not IMAP_TRASH_FOLDER's: nothing is deleted from a label that the user chose instead.
  // imapflow also gives the role to a folder that is only named so ("name"): a label called Trash isn't the real one.
  const trash = (await client.list()).find((box) => box.specialUse === '\\Trash' && box.specialUseSource === 'extension')?.path;
  if (!trash) {
    throw new InputError(
      "Gmail deletes for good only from its Trash, which it doesn't show here: turn on Show in IMAP for Trash in Gmail's settings, under Labels. Nothing was changed."
    );
  }
  if (await sameFolder(client, trash, folder)) return expunge(client, uid, folder);
  const emailId = await getEmailId(client, uid);
  if (emailId === null) {
    throw new ImapError(`Gmail didn't give the ID of UID ${uid}, without which another email could be deleted for good. Nothing was changed.`);
  }
  const { newUid, original } = await moveOne(client, uid, trash);
  // Read off a lost connection, a refusal may not be one (as in expunge).
  if (original !== 'removed' && !client.usable) {
    throw new ImapError(
      `The connection was lost while deleting UID ${uid} for good: it was copied to "${trash}", and may still be in "${folder}" too`
    );
  }
  /** The result when the message is still somewhere. */
  const left = (sourceMessage) => ({ deleted: false, partial: true, permanent: true, uid, folder, source_message: sourceMessage });
  if (original !== 'removed') return left(`copied to "${trash}", and still in "${folder}"${removalWords(client)} (do not retry)`);
  const uidNotKnown = `moved to "${trash}", but not removed there: its UID there isn't certain (do not retry)`;
  if (newUid === null) return left(uidNotKnown);
  let outcome;
  try {
    await openFolder(client, trash);
    if ((await getEmailId(client, newUid)) !== emailId) return left(uidNotKnown);
    outcome = await expunge(client, newUid, trash);
  } catch (err) {
    if (client.usable) return left(`moved to "${trash}" as UID ${newUid}, but not removed there${refusalWords(err)} (do not retry)`);
    throw new ImapError(
      `The connection was lost while deleting UID ${uid} for good: it was moved to "${trash}" as UID ${newUid}, and may still be there`,
      { cause: err }
    );
  }
  return outcome.deleted
    ? { deleted: true, permanent: true, uid, folder }
    : left(`moved to "${trash}" as UID ${newUid}, but not removed there${removalWords(client)} (do not retry)`);
}

/**
 * Add and remove flags on one message. Both are tried even when the first is refused (imapflow's false), so the other
 * isn't silently skipped, unless the server asks to wait.
 *
 * @param client The connected client, with the folder open read-write.
 * @param uid The message's UID, already through parseUid.
 * @param add The flags to add; none skips it.
 * @param remove The flags to remove; none skips it.
 * @return A promise of null when nothing was refused, else the refusal to report, the one that asks to wait or the first with
 *   words: `reason`, for the result ("" when the server gave none), and `stop` when it asks to wait. Rejects with imapflow's error, as on a lost connection.
 */
async function changeFlags(client, uid, add, remove) {
  /** What came of a change that imapflow gave as refused. */
  const refusal = () => {
    const wait = askedToWait(client, 'STORE');
    if (wait) return { reason: wait.message, stop: true };
    const words = serverSaid(client, 'STORE');
    return { reason: words && `the server refused${words}`, stop: false };
  };
  const added = !add.length || (await client.messageFlagsAdd(String(uid), add, { uid: true }));
  // Read now: the next change starts afresh.
  const first = added ? null : refusal();
  if (first?.stop) return first;
  const removed = !remove.length || (await client.messageFlagsRemove(String(uid), remove, { uid: true }));
  if (removed) return first;
  const second = refusal();
  // That the server asks to wait is what the caller must know, whatever it said to the first change.
  return first?.reason && !second.stop ? first : second;
}

/**
 * Delete one message for good from the open folder, on a server with UIDPLUS, by UID EXPUNGE of its UID alone (removeOne).
 * A connection lost meanwhile is an error that says the state isn't known.
 */
async function expunge(client, uid, folder) {
  // The caller's UIDPLUS check means removeOne expunges; its other outcomes are still reported, so a change to either
  // check can't turn into a "deleted" for a message that is still in the folder.
  /** The error for a lost connection. Read off one, a refusal may not be one: the server may have done it before that. */
  const lost = (cause) =>
    new ImapError(
      `The connection was lost while deleting UID ${uid} for good (its state is unknown: check "${folder}" before retrying)`,
      { cause }
    );
  let removed;
  try {
    removed = await removeOne(client, uid);
  } catch (err) {
    throw client.usable ? err : lost(err);
  }
  if (removed === 'removed') return { deleted: true, permanent: true, uid, folder };
  if (!client.usable) throw lost();
  const wait = removed === 'not-flagged' ? askedToWait(client, 'STORE') : null;
  // flagged but not purged is partial, like a copy whose original stayed; refused outright changed nothing
  return {
    deleted: false,
    ...(removed === 'flagged-deleted' ? { partial: true } : {}),
    permanent: true,
    uid,
    folder,
    source_message:
      removed === 'flagged-deleted'
        ? `flagged \\Deleted but not removed${removalWords(client)}: your mail client will purge it (do not retry)`
        : `unchanged: ${wait?.message ?? `the server refused to flag it as deleted${removalWords(client)}`}`,
  };
}

export const organiseHandlers = {
  async move_email(config, args) {
    const { uid, uids } = parseUidTarget(args);
    const source = parseFolder(args.source_folder, 'INBOX', 'source_folder');
    const target = parseFolder(args.target_folder, undefined, 'target_folder');
    const same = () => new InputError('source_folder and target_folder are the same');
    if (source === target) throw same();
    return withImap(config, async (client) => {
      // The same mailbox spelled another way (without its namespace prefix, or in another case): refused before anything
      // is opened, so no copy or expunge runs inside the one folder (R2.2, DG1).
      if (await sameFolder(client, source, target)) {
        throw new InputError(
          'source_folder and target_folder are the same folder on this server (compared as it opens them: its namespace ' +
            'prefix added, and names that differ only in case taken as one folder unless list_folders shows both)'
        );
      }
      if (uids) return moveMany(client, uids, source, target);
      await openFolder(client, source);
      await assertExists(client, uid, source);
      const moved = await moveOne(client, uid, target);
      const partial = mayBeLeft(moved.original);
      return {
        moved: !partial,
        ...(partial ? { partial: true } : {}),
        uid,
        from: source,
        to: target,
        new_uid: moved.newUid,
        source_message: originalMessage(client, SOURCE_MESSAGES, moved.original),
      };
    });
  },

  async mark_email(config, args) {
    const { uid, uids } = parseUidTarget(args);
    const folder = parseFolder(args.folder, 'INBOX');
    const seen = optionalBool(args, 'seen');
    const flagged = optionalBool(args, 'flagged');
    if (seen === undefined && flagged === undefined) throw new InputError('Give seen and/or flagged');
    const add = [];
    const remove = [];
    if (seen === true) add.push('\\Seen');
    if (seen === false) remove.push('\\Seen');
    if (flagged === true) add.push('\\Flagged');
    if (flagged === false) remove.push('\\Flagged');
    return withImap(config, async (client) => {
      await openFolder(client, folder);
      if (uids) {
        const { present, notFound } = await partitionExisting(client, uids, folder);
        const updated = [];
        const notUpdated = [];
        let notAttempted = [];
        let reason = '';
        // One message at a time, each a single validated UID: a refusal is known per message. Both changes are
        // tried even when the first is refused, so the other isn't silently skipped. A lost connection (or any
        // other error: imapflow reports a refused STORE as false, so a throw on a live connection isn't expected)
        // stops the run with what was done so far: the UID in flight is not_updated, the rest not_attempted.
        for (const [i, one] of present.entries()) {
          if (!client.usable) {
            notAttempted = present.slice(i);
            break;
          }
          let refused;
          try {
            refused = await changeFlags(client, one, add, remove);
          } catch {
            notUpdated.push(one);
            notAttempted = present.slice(i + 1);
            break;
          }
          (refused === null ? updated : notUpdated).push(one);
          if (refused && (!reason || refused.stop)) reason = refused.reason;
          if (refused?.stop) {
            notAttempted = present.slice(i + 1);
            break;
          }
        }
        return {
          updated,
          not_found: notFound,
          ...(notUpdated.length ? { not_updated: notUpdated } : {}),
          ...(reason ? { reason } : {}),
          ...(notAttempted.length ? { not_attempted: notAttempted } : {}),
          folder,
          flags_added: add,
          flags_removed: remove,
        };
      }
      await assertExists(client, uid, folder);
      const refused = await changeFlags(client, uid, add, remove);
      const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
      // fetchOne gives false for no message, so `&&` rather than `?.`: the same result for every value it can give
      const flags = msg && msg.flags ? [...msg.flags] : [];
      return {
        uid,
        folder,
        flags,
        ...(refused === null ? {} : { not_updated: [uid] }),
        ...(refused?.reason ? { reason: refused.reason } : {}),
      };
    });
  },

  async delete_email(config, args) {
    const { uid, uids } = parseUidTarget(args);
    const folder = parseFolder(args.folder, 'INBOX');
    const permanent = optionalBool(args, 'permanent') === true;
    // D20: bulk is to Trash only, whatever ALLOW_PERMANENT_DELETE says, so this comes before that setting's check
    if (uids && permanent) {
      throw new InputError(
        'uids are never deleted for good: permanent deletion takes one uid at a time (without permanent, uids are moved to Trash)'
      );
    }
    if (uids) {
      return withImap(config, async (client) => {
        const trash = await requireSpecialFolder(client, config, 'trash');
        // A move from Trash to Trash is no deletion, and the only one left would expunge: refused before anything, for
        // any spelling of the Trash folder (R2.2, DG1, DG3). The error names no other way to delete them (DG6).
        if (await sameFolder(client, trash, folder)) {
          throw new InputError(`These emails are already in Trash ("${trash}"); a delete with uids never deletes for good.`);
        }
        // B7's loop: one existence check, then moveOne for each UID found, every command naming one validated UID
        const { from, to, new_uids: newUids, source_message: sourceMessage, ...outcome } = await moveMany(client, uids, folder, trash);
        return { ...outcome, from, deleted_to: to, new_uids: newUids, source_message: sourceMessage };
      });
    }
    if (permanent && !config.allowPermanentDelete) {
      throw new InputError('Permanent deletion is disabled (set ALLOW_PERMANENT_DELETE=true to enable it)');
    }
    return withImap(config, async (client) => {
      await openFolder(client, folder);
      await assertExists(client, uid, folder);
      if (permanent) {
        if (!hasCap(client, 'UIDPLUS')) {
          throw new InputError(
            'This server lacks UIDPLUS, so permanent deletion would also purge other deleted messages. Refusing; move it to Trash instead.'
          );
        }
        return hasCap(client, 'X-GM-EXT-1') ? expungeGmail(client, uid, folder) : expunge(client, uid, folder);
      }
      const trash = await requireSpecialFolder(client, config, 'trash');
      if (await sameFolder(client, trash, folder)) {
        throw new InputError(
          `The email is already in Trash ("${trash}").` +
            (config.allowPermanentDelete ? ' Use permanent=true to remove it for good.' : ' Permanent deletion is disabled.')
        );
      }
      const moved = await moveOne(client, uid, trash);
      const partial = mayBeLeft(moved.original);
      return {
        deleted: !partial,
        ...(partial ? { partial: true } : {}),
        permanent: false,
        uid,
        folder,
        moved_to: trash,
        new_uid: moved.newUid,
        source_message: originalMessage(client, SOURCE_MESSAGES, moved.original),
      };
    });
  },
};
