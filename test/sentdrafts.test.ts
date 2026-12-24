// B92: SentDrafts alone, the rule that a draft is never sent twice: whose claim is whose, and what each record knows a
// draft by. What send_draft does with it, over a mail server, is in send.test.ts and tools.test.ts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { InputError } from "../src/lib/errors.ts";
import { type ContentClaim, SentDrafts } from "../src/lib/sentDrafts.ts";
import type { AccountConfig } from "../src/types/index.ts";

/** What claimUid reads of an account's config: here one mailbox, changed by `own`. */
const account = (own: Partial<AccountConfig["imap"]> = {}): Pick<AccountConfig, "imap"> => ({
	imap: { host: "imap.example.com", port: 993, user: "me@example.com", ...own } as AccountConfig["imap"],
});

/** A draft as send_draft read it, changed by `own`. */
const draft = (
	own: { folder?: string; uidValidity?: bigint; text?: string } = {},
): Parameters<SentDrafts["claimContent"]>[1] => ({
	folder: own.folder ?? "Drafts",
	uidValidity: own.uidValidity ?? 7n,
	source: Buffer.from(own.text ?? "Subject: one\r\n\r\nx\r\n"),
});

/** One whole call's claims on `read`, released again; it throws what a claim throws, its UID released as in send_draft. */
function claimOnce(
	drafts: SentDrafts,
	uid: number,
	read: ReturnType<typeof draft>,
	config: ReturnType<typeof account> = account(),
): ContentClaim {
	const uidClaim = drafts.claimUid(config, uid);
	let claimed: ContentClaim | undefined;
	try {
		claimed = drafts.claimContent(uidClaim, read);
		return claimed;
	} finally {
		drafts.release(uidClaim, claimed);
	}
}

const IN_FLIGHT = /^Draft UID \d+ is already being sent by another send_draft call; not sending it again$/;
const UNKNOWN = /^Draft UID \d+ was sent earlier by this server .* it is not sent again\./;
const SENT = /^Draft UID \d+ was already sent by this server at 2026-12-24T10:00:00\.000Z .*; it is not sent again\./;
const DATE = new Date("2026-12-24T10:00:00Z");

/** What assert.throws checks of a refusal: its class and its text. */
const refusal =
	(message: RegExp) =>
	(err: unknown): boolean => {
		assert.ok(err instanceof InputError);
		assert.match(err.message, message);
		assert.doesNotMatch(err.message, /example\.com|993|:Drafts/, "names the UID, never a key");
		return true;
	};

describe("SentDrafts (B92)", () => {
	it("a claim refused for its content leaves the other call's claim in place", () => {
		const drafts = new SentDrafts();
		const first = drafts.claimUid(account(), 1);
		const content = drafts.claimContent(first, draft());
		// Under two other UIDs, one after the other, each released at its end.
		for (const uid of [2, 3]) assert.throws(() => claimOnce(drafts, uid, draft()), refusal(IN_FLIGHT));
		drafts.release(first, content);
		claimOnce(drafts, 2, draft());
	});

	it("a claim refused for its UID leaves the other call's claim in place", () => {
		const drafts = new SentDrafts();
		const first = drafts.claimUid(account(), 1);
		for (let i = 0; i < 2; i++) assert.throws(() => drafts.claimUid(account(), 1), refusal(IN_FLIGHT));
		drafts.release(first, undefined);
		drafts.claimUid(account(), 1);
	});

	for (const [what, record, message] of [
		["sent", (drafts: SentDrafts, claim: ContentClaim) => drafts.recordSent(claim, DATE), SENT],
		["of unknown outcome", (drafts: SentDrafts, claim: ContentClaim) => drafts.recordOutcomeUnknown(claim), UNKNOWN],
	] as const) {
		it(`a draft ${what} is refused by its content, and by where it is stored, once its call has ended`, () => {
			const drafts = new SentDrafts();
			record(drafts, claimOnce(drafts, 1, draft()));
			const renumbered = draft({ uidValidity: 8n });
			const otherBytes = draft({ text: "Subject: one\r\nX-Read: 2\r\n\r\nx\r\n" });
			assert.throws(() => claimOnce(drafts, 1, draft()), refusal(message));
			assert.throws(() => claimOnce(drafts, 5, renumbered), refusal(message));
			assert.throws(() => claimOnce(drafts, 1, otherBytes), refusal(message));
		});

		it(`another draft than the one ${what} is not refused`, () => {
			const drafts = new SentDrafts();
			record(drafts, claimOnce(drafts, 1, draft()));
			const text = "Subject: two\r\n\r\nx\r\n";
			claimOnce(drafts, 2, draft({ text }));
			claimOnce(drafts, 1, draft({ text, uidValidity: 8n }));
			claimOnce(drafts, 1, draft({ text, folder: "Entwürfe" }));
			// The same draft in another mailbox; the same mailbox in other letter case is no other.
			for (const own of [{ host: "imap.example.org" }, { port: 143 }, { user: "you@example.com" }]) {
				claimOnce(drafts, 1, draft(), account(own));
			}
			const sameMailbox = account({ host: "IMAP.example.com", user: "Me@Example.com" });
			assert.throws(() => claimOnce(drafts, 1, draft(), sameMailbox), refusal(message));
		});
	}

	it("a sent draft that is forgotten can be sent again, under either key", () => {
		const drafts = new SentDrafts();
		const claim = claimOnce(drafts, 1, draft());
		drafts.recordSent(claim, DATE);
		drafts.forgetSent(claim);
		claimOnce(drafts, 5, draft({ uidValidity: 8n }));
		claimOnce(drafts, 1, draft({ text: "Subject: two\r\n\r\nx\r\n" }));
	});
});
