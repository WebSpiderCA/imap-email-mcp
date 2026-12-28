/**
 * IMAP Email MCP Server: the rule that a draft is never sent twice (CS5, FIX-B56): which drafts this
 * process is sending, has sent, or sent with an unknown outcome. send_draft (tools/send.js) uses it, and update_draft
 * (tools/drafts.js), which would otherwise give such a draft a new identity.
 *
 * @license MIT
 */

import { createHash } from 'node:crypto';

import { InputError } from './errors.js';

/**
 * The mailbox an account's drafts are in, whatever the account's name: IMAP host, port and user, in lower case, so two
 * accounts that write one mailbox's host or user in other letter cases share its claims and records. On a server where
 * the user's case matters this can only refuse a draft that need not be, never send one twice. Another name or port of
 * the same server is another mailbox: nothing in the settings says they are one.
 *
 * @param config The account's config: its IMAP host, port and user.
 * @return The three, joined by colons.
 */
const mailboxKey = ({ imap }) => `${imap.host}:${imap.port}:${imap.user}`.toLowerCase();

/**
 * A draft's key by what it holds: after a UIDVALIDITY change it has another UID, and its old one may name another draft.
 * An edited draft has other bytes, so another key.
 *
 * @param mailbox The mailbox it is in, as mailboxKey names it.
 * @param source The draft's source as read.
 * @return The mailbox and the source's SHA-256.
 */
const contentKey = (mailbox, source) => `${mailbox}:${createHash('sha256').update(source).digest('hex')}`;

/**
 * A draft's key by where it is stored. Within one UIDVALIDITY a UID never names another message (RFC 3501, 2.3.1.1), so
 * this never refuses another draft, and it still knows the draft on a server that gives it other bytes at each read,
 * where contentKey doesn't.
 *
 * @param mailbox The mailbox it is in, as mailboxKey names it.
 * @param folder The Drafts folder.
 * @param uidValidity The folder's UIDVALIDITY when the draft was read.
 * @param uid The draft's UID.
 * @return The mailbox, the UIDVALIDITY, the UID and the folder.
 */
const storedKey = (mailbox, folder, uidValidity, uid) => `${mailbox}:${uidValidity}:${uid}:${folder}`;

/**
 * SentDrafts: the drafts one process is sending, has sent, or sent with an unknown outcome, so send_draft never sends one
 * twice. Use `sentDrafts`, the process's one instance: a second one knows nothing of what the first has seen.
 *
 * A call claims its draft twice, both times by the mailbox: with the UID, before anything is read (claimUid), and with
 * the content, once it is read (claimContent), so a draft that got another UID meanwhile (a UIDVALIDITY change) is
 * refused too (FIX-B56). It releases both when it ends. The refusals name the draft's UID, never a key: a key holds the
 * user and the host.
 *
 * With several accounts (B21) the key is the mailbox, not the account's name, so two accounts configured for one mailbox
 * share it and can't send one draft twice. A false refusal is possible, never a double send: two such accounts with
 * different IMAP_DRAFTS_FOLDER settings can each have a draft with the same UID, and two drafts can be byte-identical. It
 * covers send_draft and update_draft only. A sent draft that may still be in Drafts, unflagged,
 * and one whose outcome isn't known, are remembered until the server stops, without a limit: forgotten, they could go out twice, and one
 * takes a few hundred bytes. send_email sends new text, never a stored draft, and another process (a
 * second server on the same account) isn't seen; the \Deleted check covers a draft it sent.
 */
export class SentDrafts {
  /** The keys claimed by the calls that are sending or updating a draft now, and which of the two. */
  inFlight;

  /**
   * The drafts whose send ended with D13's "unknown whether it was sent", each by contentKey and by storedKey: one that
   * either key names is refused from then on, so a retry can't send one twice (2.1.1, CS5; FIX-B56). It lasts until the
   * server restarts; the draft stays in Drafts for the user to check and send from a mail client.
   */
  outcomeUnknown;

  /**
   * The drafts sent that may still be in Drafts, unflagged, each by contentKey and by storedKey, with the Date it was sent
   * with, so a later call can't send one twice (FIX-B56). A byte-identical copy of one is refused too. It is only in
   * memory: a restarted server doesn't remember, and would send the draft again.
   */
  sent;


  /** Create it, knowing no draft. */
  constructor() {
    this.inFlight = new Map();
    this.outcomeUnknown = new Set();
    this.sent = new Map();
  }

  /**
   * Claim a draft by its UID. Call it before the call's first await, so a second call for the same draft is refused before
   * it reads anything. The key can't name the folder: Drafts is found only after the claim. Throws InputError, nothing
   * claimed, when another call has claimed it.
   *
   * @param config The account's config: its IMAP host, port and user.
   * @param uid The draft's UID.
   * @param use What the call does: "send" (the default) or "update".
   * @return The claim, for claimContent, describeSend and release.
   */
  claimUid(config, uid, use = 'send') {
    const mailbox = mailboxKey(config);
    const key = `${mailbox}:${uid}`;
    this.refuseInFlight(key, uid, use);
    this.inFlight.set(key, use);
    return { mailbox, uid, key };
  }

  /**
   * Claim a draft by its content, right before it is sent, or once update_draft has read it: it may be one that another
   * call knows under another UID. It is not async, and must not become so: with an await between the checks and the claim, another call could get in between.
   * Throws InputError, nothing claimed, for a draft that is being sent or replaced and, for a send, for one whose outcome
   * is unknown or that was sent.
   *
   * @param claim The call's claimUid.
   * @param draft The draft as it was read.
   * @param use What the call does: "send" (the default) or "update".
   * @return The claim, for what the send finds out and for release.
   */
  claimContent({ mailbox, uid }, { folder, uidValidity, source }, use = 'send') {
    const content = contentKey(mailbox, source);
    this.refuseInFlight(content, uid, use);
    const stored = storedKey(mailbox, folder, uidValidity, uid);
    const keys = [content, stored];
    // An update says itself that the draft was sent (describeSend); only a send is refused for it.
    const isSend = use === 'send';
    if (isSend && keys.some((key) => this.outcomeUnknown.has(key))) {
      throw new InputError(
        `Draft UID ${uid} was sent earlier by this server and the SMTP connection failed after the server had it, so it is ` +
          'unknown whether it went out; it is not sent again. Check the Sent folder or with a recipient: if it was not ' +
          'sent, send it from your mail client.'
      );
    }
    const sentAt = keys.map((key) => this.sent.get(key)).find(Boolean);
    if (isSend && sentAt) {
      throw new InputError(
        `Draft UID ${uid} was already sent by this server at ${sentAt.toISOString()} (the same message, by its UID or ` +
          'byte for byte); it is not sent again. The copy left in Drafts can be deleted.'
      );
    }
    this.inFlight.set(content, use);
    return { content, stored };
  }

  /**
   * Tell whether a draft that update_draft is about to replace has been sent, by where it is stored or by its content, as
   * claimContent does.
   *
   * @param claim The call's claimUid.
   * @param draft The draft as read: its folder, the folder's UIDVALIDITY and its source.
   * @return A sentence for the result or an error; undefined when this process knows of no send.
   */
  describeSend({ mailbox, uid }, { folder, uidValidity, source }) {
    const keys = [contentKey(mailbox, source), storedKey(mailbox, folder, uidValidity, uid)];
    if (keys.some((key) => this.outcomeUnknown.has(key))) {
      return `Draft UID ${uid} may have gone out already: when this server sent it, the connection failed before the answer`;
    }
    const sentAt = keys.map((key) => this.sent.get(key)).find(Boolean);
    return sentAt && `Draft UID ${uid} was already sent by this server at ${sentAt.toISOString()}`;
  }

  /**
   * Release a call's own claims, once it has ended. What was recorded of the draft stays.
   *
   * @param uidClaim Its claimUid.
   * @param contentClaim Its claimContent; undefined when it made none. A call refused for its content has none: the key it
   *   met is another call's.
   */
  release(uidClaim, contentClaim) {
    this.inFlight.delete(uidClaim.key);
    if (contentClaim !== undefined) this.inFlight.delete(contentClaim.content);
  }

  /**
   * Record that a send ended with D13's "unknown whether it was sent": the draft is never sent again from this process.
   *
   * @param claim The call's claimContent.
   */
  recordOutcomeUnknown({ content, stored }) {
    for (const key of [content, stored]) this.outcomeUnknown.add(key);
  }

  /**
   * Record that the SMTP server has accepted a draft. Call it before anything that can fail.
   *
   * @param claim The call's claimContent.
   * @param date The Date the draft was sent with, which a later refusal names.
   */
  recordSent({ content, stored }, date) {
    for (const key of [content, stored]) this.sent.set(key, date);
  }

  /**
   * Forget a sent draft. Only for one that is known to be gone from Drafts, or flagged \Deleted, which send_draft refuses
   * by itself.
   *
   * @param claim The call's claimContent.
   */
  forgetSent({ content, stored }) {
    for (const key of [content, stored]) this.sent.delete(key);
  }

  /** Throw InputError, naming the draft's UID, when a call has claimed the key. `use` is what the refused call wants. */
  refuseInFlight(key, uid, use) {
    const claimedFor = this.inFlight.get(key);
    if (!claimedFor) return;
    if (claimedFor === 'update') {
      throw new InputError(
        `Draft UID ${uid} is being replaced by another update_draft call; nothing was sent or changed. That call's result has the new UID`
      );
    }
    throw new InputError(
      `Draft UID ${uid} is already being sent by another send_draft call; not ${use === 'send' ? 'sending it again' : 'changing it'}`
    );
  }
}

/**
 * The process's one SentDrafts. Not one for each server or config: two servers in one process could then send one draft
 * twice.
 */
export const sentDrafts = new SentDrafts();
