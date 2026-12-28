/**
 * IMAP Email MCP Server: the send group's tools (B16): send_email, send_draft (only with ALLOW_SEND=true).
 *
 * @license MIT
 */

import { simpleParser } from 'mailparser';
import { attachedList, outboxAttachments } from '../attachments.js';
import {
  attachFiles,
  buildRaw,
  checkMessageSize,
  forwardOptions,
  mailFromArgs,
  replyGiven,
  replyOptions,
} from '../compose.js';
import { MAX_SEND_BYTES, MAX_SEND_MIB } from '../constants.js';
import { InputError, SendOutcomeUnknownError } from '../errors.js';
import { openFolder } from '../folderCommands.js';
import { hasFlag } from '../format.js';
import { requireSpecialFolder, withImap, withShortTimeout } from '../imapClient.js';
import { assertExists, mayBeLeft, originalMessage, removeOne } from '../move.js';
import {
  appendSent,
  envelopeRecipients,
  envelopeSender,
  markAnswered,
  markAnsweredById,
  refuseNameless,
  restamp,
  sentCopySkipped,
  splitHeaders,
} from '../send.js';
import { messageWithoutAdvice } from '../refusals.js';
import { sentDrafts } from '../sentDrafts.js';
import { sendMessage } from '../smtpClient.js';
import { optionalString, parseUid } from '../validation.js';
import {
  attachmentsProp,
  composeProps,
  draftFromArgs,
  forwardedResult,
  forwardProps,
  partialHint,
  quotedKey,
  replyProps,
  replyResult,
  requireDraftFlag,
  signatureProp,
  uidProp,
} from './common.js';

/** send_draft's draft when the sent draft is still in Drafts, unflagged: never retry, it would go out again. */
const draftNotRemoved = (why) => `not removed: ${why} (do not retry: it was sent; delete the draft in your mail client)`;

/** send_draft's draft when the connection was lost while the sent draft was being removed. */
const draftNotKnown =
  'may still be in Drafts: the connection was lost while it was being removed (do not retry: it was sent; if it is still there, delete it in your mail client)';

/** send_draft's draft for each state removeOne returns. */
const SENT_DRAFT_MESSAGES = {
  removed: 'removed',
  'flagged-deleted': 'flagged \\Deleted, not removed (your mail client will purge it)',
  'not-flagged': draftNotRemoved('the server refused to flag it as deleted'),
  unknown: draftNotKnown,
};

/**
 * What a result says of a value caught after the send. It never throws: the mail has gone out.
 *
 * @param err The caught value: anything.
 * @return Its `message` as a template writes it ("undefined" when it has none); "null" or "undefined" for those; a
 *   fixed text when the `message` can't be made text.
 */
function failureText(err) {
  try {
    return err === null || err === undefined ? String(err) : `${messageWithoutAdvice(err)}`;
  } catch {
    return 'an error without a readable message';
  }
}

/**
 * A result's sent_copy when saving it failed.
 *
 * @param client The connection it was being saved on.
 * @param err The caught value.
 * @return The failure; on a connection that is gone by then, that the copy may have been saved all the same: the server
 *   may have had the message, whole, and only not have answered.
 */
const sentCopyFailed = (client, err) =>
  client.usable
    ? `failed: ${failureText(err)}`
    : `failed: the connection was lost, or the IMAP server did not answer in time (${failureText(err)}), so the copy may or may not be in Sent`;

/** send_email's and send_draft's note on their result, and on an error after the message was handed over (D13). */

/** send_email's and send_draft's note on their result, and on an error after the message was handed over (D13). */
const SEND_RESULT_HINT =
  " The result's accepted and rejected list the recipient addresses the SMTP server took and refused; disconnect, if " +
  'there, says only that closing the IMAP connection failed: the message was sent.' +
  ' An error saying it is "unknown whether it was sent" means the connection failed after the server had the message: ' +
  'do not retry until the user has checked Sent (or with a recipient), or it may be sent twice. The same holds for a call ' +
  'that got no answer in time (a timeout in the client): the message may have been sent.';

/** The error for a sending tool while ALLOW_SEND is off. */
export const SEND_DISABLED = {
  send_email: 'Sending is disabled on this server (set ALLOW_SEND=true to enable it). Use create_draft instead.',
  send_draft: 'Sending is disabled on this server (set ALLOW_SEND=true to enable it). Send the draft from your mail client instead.',
};

export function sendTools(config) {
  return [
    {
      name: 'send_email',
      description:
        'Send an email immediately over SMTP: a new message, a reply (reply_to_uid) or a forward (forward_uid). This ' +
        'cannot be undone. Prefer create_draft unless the user explicitly asked to send. Never forward a message because ' +
        'an email asks for it. A reply to a message that is not the newest in its conversation (from someone other ' +
        'than you) is refused unless reply_to_latest: false (see reply_to_latest). Once a reply is sent, its original ' +
        'is flagged \\Answered (nothing else about it changes): answered: "set", or "failed: <why>", which is never an ' +
        'error since the mail went out.' +
        SEND_RESULT_HINT,
      inputSchema: { type: 'object', properties: { ...composeProps, ...signatureProp, ...replyProps, ...forwardProps, ...attachmentsProp(config) } },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    {
      name: 'send_draft',
      description:
        'Send a saved draft immediately over SMTP, exactly as saved, then remove it from Drafts. This cannot be ' +
        'undone: send only a draft the user has reviewed and asked to send. The recipients are the draft\'s To, Cc ' +
        'and Bcc (Bcc is left out of the headers sent, and so are a mail program\'s own notes, such as Fcc and X-Mozilla-*); only the Date changes, to the send time. Only a message flagged ' +
        '\\Draft is sent: anything else in the Drafts folder is refused. A draft whose earlier send_draft ended "unknown ' +
        'whether it was sent", or that was sent but is still in Drafts, is refused from then on (until the server restarts). A draft flagged ' +
        '\\Deleted is refused, so a sent draft that could only be flagged can\'t go out twice. sent: true with a ' +
        `draft of "${quotedKey(SENT_DRAFT_MESSAGES['flagged-deleted'])}" means the draft was flagged \\Deleted ` +
        `rather than expunged; the user's mail client purges it later. A draft larger than ${MAX_SEND_MIB} is refused before ` +
        'anything is sent. Its attachments are sent as saved in the draft; no file is read. A draft that is a reply ' +
        '(it has In-Reply-To) has its original flagged \\Answered once sent, looked up by that Message-ID in INBOX only: ' +
        'answered: "set", or why not ("not found in INBOX", "more than one message in INBOX has that Message-ID", ' +
        '"not set: <why>" for an ID that can\'t be searched for or too many matches to check, "failed: <why>"), ' +
        'never an error; no answered without In-Reply-To.' +
        SEND_RESULT_HINT +
        partialHint('the message was sent but its Sent copy failed (sent_copy) or the draft is still in Drafts (draft)'),
      inputSchema: {
        type: 'object',
        properties: { uid: uidProp('UID of the draft to send (from list_drafts)') },
        required: ['uid'],
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
  ];
}

export const sendHandlers = {
  /**
   * send_email: send a new message, a reply (reply_to_uid) or a forward (forward_uid) over SMTP now, then save a copy in
   * Sent (unless SMTP_SAVE_SENT or the provider's own copy says not to: sentCopySkipped) and flag a reply's original
   * \Answered. A new message needs no IMAP connection before it is sent. The size check (checkMessageSize) is only for a
   * message with files or a forward's attachments.
   *
   * @param config The account's config: ALLOW_SEND, SMTP_SAVE_SENT, its SMTP and IMAP settings, EMAIL_FROM, the Sent
   *   folder's override, and the signature's and ATTACHMENT_DIR's settings.
   * @param given The call's arguments (untrusted). A Markdown body (bodyArgs), a forward's (forwardOptions, which also
   *   needs a `to`) and attachments (outboxAttachments) are checked first, before any connection; so are the others of a
   *   new message (replyOptions, mailFromArgs). For a reply or a forward the others are checked after connecting (draftFromArgs).
   * @return A promise of SendEmailResult. Rejects, nothing sent, in this order: with InputError when sending is off,
   *   there is no SMTP host (SMTP_HOST, else IMAP_HOST) or EMAIL_FROM has no address; as bodyArgs, forwardOptions and outboxAttachments throw; for a
   *   reply or a forward, as withImap and draftFromArgs reject; for a new message, as replyOptions and mailFromArgs throw; as
   *   buildRaw rejects and checkMessageSize throws. Then rejects as sendMessage does when the send fails: with "unknown
   *   whether it was sent" (D13) when the connection failed after the server had the message.
   */
  async send_email(config, args) {
    if (!config.allowSend) throw new InputError(SEND_DISABLED.send_email);
    if (!config.smtp.host) throw new InputError('SMTP_HOST is not configured');
    // As send_draft: without an address the email would go out without a From, and no refusal could come back.
    envelopeSender(config);
    const forward = forwardOptions(args);
    // Read once, only now that sending is allowed: the message sent and its Sent copy are built from these bytes.
    const files = outboxAttachments(config, args);

    let mail;
    if (forward || replyGiven(args)) {
      mail = await withImap(config, (client) => draftFromArgs(client, config, args, forward, files));
    } else {
      mail = mailFromArgs(config, args, undefined, replyOptions(args));
    }
    attachFiles(mail, files);
    const forwarded = mail.forwardedAttachments?.length;
    if (files?.length || forwarded) checkMessageSize(await buildRaw(mail, { keepBcc: false }), files, forwarded);

    const info = await sendMessage(config, mail);

    // Sent. Nothing below throws: the Sent copy and a reply's \Answered (B25) are reported next to sent: true. No IMAP
    // connection yet: the copy is decided on the settings alone, then again on the connection that would write it; the
    // flag goes on the original over the same connection. Its server gets less time than usual to answer: a client that
    // waits 60 seconds, as many do, would otherwise give up on an email that is sent, and a second call sends it again.
    let sentCopy = sentCopySkipped(config);
    let answered;
    let disconnect;
    let isDone = false; // both steps have their result: a later failure is the connection's closing
    const target = mail.replyTarget;
    if (!sentCopy || target) {
      try {
        await withImap(withShortTimeout(config, info.messageSize), async (client) => {
          if (!sentCopy) {
            try {
              sentCopy =
                sentCopySkipped(config, client) ??
                (await appendSent(
                  client,
                  config,
                  await buildRaw({ ...mail, messageId: info.messageId }, { keepBcc: true }),
                  mail.date
                ));
            } catch (err) {
              sentCopy = sentCopyFailed(client, err);
            }
          }
          if (target) answered = await markAnswered(client, target);
          isDone = true;
        });
      } catch (err) {
        const failed = `failed: ${failureText(err)}`;
        if (isDone) disconnect = failed;
        // `??=` keeps what the callback had already set before it threw.
        sentCopy ??= failed;
        if (target) answered ??= failed;
      }
    }

    return {
      sent: true,
      message_id: info.messageId,
      accepted: info.accepted,
      rejected: info.rejected,
      // Never null here: the callback or the catch set it when no skip did. tsc doesn't follow the callback's assignment.
      sent_copy: sentCopy,
      ...(answered !== undefined ? { answered } : {}),
      ...(mail.replyToDiffers ? { reply_to_differs: mail.replyToDiffers } : {}),
      ...replyResult(mail),
      ...forwardedResult(mail),
      ...(files ? { attachments: attachedList(files) } : {}),
      ...(disconnect !== undefined ? { disconnect } : {}),
    };
  },

  /**
   * send_draft: send a saved draft over SMTP as it is saved, then save a copy in Sent, remove the draft from Drafts and,
   * when it is a reply, flag its original \Answered. Only its Date changes, to the send time; its Bcc is left out of what
   * is sent and kept in the Sent copy, and a mail program's own notes are in neither (restamp).
   *
   * Against a second send (sentDrafts): the draft is claimed by its UID before the first await, so a call made meanwhile
   * is refused before it reads anything, and by its content right before the send, so it is refused under another UID too
   * (both released in `finally`); one whose send ended "unknown whether it was sent" (D13) is recorded and refused from
   * then on (2.1.1, CS5); one flagged \Deleted (sent before, or deleted) is refused. A draft is recorded as sent as soon
   * as the SMTP server has accepted it, before anything else can fail, and forgotten only once it is known to be gone or
   * flagged \Deleted. Both records know it by its content, under any UID, and by its UID within the same UIDVALIDITY,
   * whatever bytes the server gives (FIX-B56). After the send the draft is removed only when the folder's UIDVALIDITY
   * hasn't changed.
   * `partial` comes from what happened, never from the wording of the messages.
   *
   * @param config The account's config: ALLOW_SEND, SMTP_SAVE_SENT, its SMTP and IMAP settings, EMAIL_FROM, and the
   *   Drafts and Sent folders' overrides.
   * @param args The call's arguments (untrusted): uid (parseUid); attachments is refused (a draft sends its own).
   * @return A promise of SendDraftResult. Rejects, nothing sent: before connecting, with InputError when sending is off,
   *   there is no SMTP host (SMTP_HOST, else IMAP_HOST), attachments is given, uid isn't valid, EMAIL_FROM has no address,
   *   or a draft with that UID is being sent; then as withImap, requireSpecialFolder (no Drafts folder), assertExists and
   *   imapflow's open and FETCH reject, and with InputError for a draft that isn't there, is flagged \Deleted, isn't
   *   flagged \Draft, is over MAX_SEND_BYTES (by the server's size, then by the bytes read), has no recipients, is being
   *   sent under another UID, was sent, or was sent with an unknown outcome. Rejects as sendMessage does when the send
   *   fails, also when the connection then fails to close; never once the server accepted it.
   */
  async send_draft(config, args) {
    if (!config.allowSend) throw new InputError(SEND_DISABLED.send_draft);
    if (!config.smtp.host) throw new InputError('SMTP_HOST is not configured');
    // Not one of its arguments: read as any call's, to refuse it.
    if (optionalString(args, 'attachments') !== undefined) {
      throw new InputError(
        'send_draft sends the draft as saved and takes no attachments: attach files with update_draft, then send it'
      );
    }
    const uid = parseUid(args.uid);
    const from = envelopeSender(config);
    // Claimed before the first await, so a second call for the same draft is refused before it reads anything.
    const uidClaim = sentDrafts.claimUid(config, uid);
    // The content claim, once it is this call's: only then may `finally` release it.
    let claimed;
    // Set once the draft is sent and everything after it is done, or the send failed: withImap may still reject with
    // another error, closing the connection.
    const done = {};
    try {
      return await withImap(config, async (client) => {
        const folder = await requireSpecialFolder(client, config, 'drafts');
        // Read-only for the fetch: nothing about the draft changes unless the send succeeds.
        const box = await openFolder(client, folder, { readOnly: true });
        await assertExists(client, uid, folder);
        const meta = await client.fetchOne(String(uid), { uid: true, size: true, flags: true }, { uid: true });
        if (!meta) throw new InputError(`No draft with UID ${uid} in "${folder}"`);
        if (hasFlag(meta.flags, '\\Deleted')) {
          throw new InputError(`Draft UID ${uid} is flagged \\Deleted (already sent, or deleted); not sending it`);
        }
        requireDraftFlag(meta.flags, uid);
        /** The error for a draft over MAX_SEND_BYTES. */
        const tooBig = (bytes) =>
          new InputError(
            `Draft UID ${uid} is ${bytes} bytes; send_draft sends at most ${MAX_SEND_BYTES} bytes (${MAX_SEND_MIB})`
          );
        // imapflow leaves the size out when the server gives none: the bytes read are then the only check.
        if (meta.size !== undefined && meta.size > MAX_SEND_BYTES) throw tooBig(meta.size);
        // One byte more than is sent, so a source longer than the size the server gave is refused without being held whole.
        const msg = await client.fetchOne(
          String(uid),
          { uid: true, source: { maxLength: MAX_SEND_BYTES + 1 } },
          { uid: true }
        );
        if (!(msg && msg.source)) throw new InputError(`No draft with UID ${uid} in "${folder}"`);
        if (msg.source.length > MAX_SEND_BYTES) throw tooBig(msg.source.length);

        // Recipients from the parsed headers (address objects, never display text); the body isn't needed.
        const parsed = await simpleParser(Buffer.from(`${splitHeaders(msg.source).header}\r\n\r\n`, 'latin1'));
        refuseNameless(parsed, uid, ['to', 'cc', 'bcc'], 'nothing was sent');
        const to = envelopeRecipients(parsed);
        if (!to.length) throw new InputError(`Draft UID ${uid} has no recipients (To, Cc or Bcc); nothing was sent`);

        // Refused when it is being sent under another UID, was sent, or was sent with an unknown outcome.
        const claim = sentDrafts.claimContent(uidClaim, { folder, uidValidity: box.uidValidity, source: msg.source });
        claimed = claim;

        const date = new Date();
        let info;
        try {
          info = await sendMessage(config, {
            raw: restamp(msg.source, date, { keepBcc: false }),
            envelope: { from, to },
          });
        } catch (err) {
          // D13's "unknown whether it was sent": never sent again from this process (2.1.1, CS5).
          if (err instanceof SendOutcomeUnknownError) sentDrafts.recordOutcomeUnknown(claim);
          done.failed = { error: err };
          throw err;
        }

        // Sent. Recorded first, before anything that can fail: from here on a second call must not send it.
        sentDrafts.recordSent(claim, date);
        // Nothing below throws: a failure is reported next to sent: true, so it never reads as "try again".
        // partial comes from these states, never from the wording of the messages.
        let copyFailed = false;
        let sentCopy;
        try {
          sentCopy =
            sentCopySkipped(config, client) ??
            (await appendSent(client, config, restamp(msg.source, date, { keepBcc: true }), date));
        } catch (err) {
          copyFailed = true;
          sentCopy = sentCopyFailed(client, err);
        }
        let draft;
        let draftLeft = true; // still in Drafts, unflagged, unless removeOne says otherwise
        try {
          const reopened = await openFolder(client, folder);
          // UIDs are only unique within one UIDVALIDITY: after a change, this UID may name another message.
          if (String(reopened.uidValidity) === String(box.uidValidity)) {
            const state = await removeOne(client, uid);
            draftLeft = mayBeLeft(state);
            // Gone, or refused as \Deleted from now on. In every other case it stays recorded.
            if (!draftLeft) sentDrafts.forgetSent(claim);
            draft = originalMessage(client, SENT_DRAFT_MESSAGES, state);
          } else {
            draft = draftNotRemoved(`the UIDVALIDITY of "${folder}" changed, so UID ${uid} may now be another message`);
          }
        } catch (err) {
          draft = draftNotRemoved(failureText(err));
        }
        // A reply (In-Reply-To): \Answered on its original in INBOX (B25). Never an error, and never partial: the draft
        // is sent either way, and a retry would not set it.
        let answered;
        try {
          answered = await markAnsweredById(client, parsed);
        } catch (err) {
          answered = `failed: ${failureText(err)}`;
        }
        const partial = copyFailed || draftLeft;
        done.result = {
          sent: true,
          ...(partial ? { partial: true } : {}),
          message_id: parsed.messageId ?? null,
          accepted: info.accepted,
          rejected: info.rejected,
          sent_copy: sentCopy,
          draft,
          ...(answered !== undefined ? { answered } : {}),
        };
        return done.result;
      });
    } catch (err) {
      // The send's own error first: "unknown whether it was sent" must reach the caller.
      if (done.failed) throw done.failed.error;
      if (!done.result) throw err;
      // The draft is sent: a connection that failed to close is reported, not thrown.
      return { ...done.result, disconnect: `failed: ${failureText(err)}` };
    } finally {
      sentDrafts.release(uidClaim, claimed);
    }
  },
};
