// Drafts, sending, replies and attachments against a real Dovecot and Mailpit (B63), and two accounts at once.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AddressObject } from "mailparser";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call } from "../support/mcp.ts";
import { attachmentsOf } from "../support/mocks.ts";
import {
	accountEnv,
	clearReceived,
	connect,
	contents,
	fromOf,
	mail,
	received,
	reset,
	seed,
	type UserName,
} from "./servers.ts";

/** An address header's addresses; none without the header. mailparser gives a list only for a header given twice. */
const addresses = (field: AddressObject | AddressObject[] | undefined): (string | undefined)[] =>
	((field as AddressObject | undefined)?.value ?? []).map((a) => a.address);

/** The one element of `list`. */
function only<T>(list: readonly T[], what: string): T {
	assert.equal(list.length, 1, `one ${what}, not ${list.length}`);
	return list[0] as T;
}

/**
 * That a message Mailpit received carried no Bcc. Mailpit itself puts a Bcc header with the recipients no header names
 * above everything it was given (internal/smtpd/main.go), then Return-Path: that line, exactly, shows `address` was a
 * recipient, and no other Bcc may follow.
 */
function assertBccHidden(raw: string, address: string): void {
	assert.ok(
		raw.startsWith(`Bcc: ${address}\r\nReturn-Path: `),
		`Mailpit's own Bcc line comes first: ${raw.slice(0, 200)}`,
	);
	assert.equal(raw.match(/^bcc\s*:/gim)?.length, 1, "the message sent had no Bcc header");
	assert.equal(raw.split(address).length, 2, "nor the address anywhere else");
	assert.ok(!raw.includes("Hidden Reader"), "nor the name");
}

const BCC = "Hidden Reader <hidden@example.org>";

describe("drafts and sending through Dovecot and Mailpit", () => {
	let mcp: Client;

	before(async () => {
		mcp = await connect(accountEnv("alice"));
	});
	after(() => mcp?.close());
	beforeEach(async () => {
		await reset("alice");
		await clearReceived();
	});

	it("a draft is created, updated and sent, and only the Sent copy has its Bcc", async () => {
		const created = await call(mcp, "create_draft", {
			to: "Sam Sender <sam@example.net>",
			cc: "lee@example.org",
			bcc: BCC,
			subject: "Visite à Zürich",
			body: "First version",
		});
		assert.equal(created.created, true, JSON.stringify(created));
		assert.equal(created.folder, "Drafts");
		const first = only(await contents("alice", "Drafts"), "draft");
		assert.equal(first.uid, created.uid);
		assert.deepEqual(first.flags, ["\\Draft", "\\Seen"]);
		assert.deepEqual(addresses(first.parsed.bcc), ["hidden@example.org"]);

		const updated = await call(mcp, "update_draft", { uid: created.uid, body: "Second version" });
		assert.equal(updated.updated, true, JSON.stringify(updated));
		assert.equal(updated.old_draft, "removed");
		const second = only(await contents("alice", "Drafts"), "draft after the update");
		assert.equal(second.uid, updated.new_uid);
		assert.deepEqual(second.flags, ["\\Draft", "\\Seen"]);
		assert.equal(second.parsed.subject, "Visite à Zürich");
		assert.equal(second.parsed.text?.trim(), "Second version");
		assert.deepEqual(addresses(second.parsed.bcc), ["hidden@example.org"]);
		assert.deepEqual(await received(), [], "nothing is sent before send_draft");

		const sent = await call(mcp, "send_draft", { uid: updated.new_uid });
		assert.equal(sent.sent, true, JSON.stringify(sent));
		assert.equal(sent.partial, undefined);
		assert.equal(sent.draft, "removed");
		assert.equal(sent.sent_copy, 'saved to "Sent"');
		assert.deepEqual(sent.accepted, ["sam@example.net", "lee@example.org", "hidden@example.org"]);
		assert.deepEqual(sent.rejected, []);
		assert.deepEqual(await contents("alice", "Drafts"), []);

		const arrived = only(await received(), "message received");
		assert.equal(arrived.login, "alice");
		assert.equal(arrived.parsed.subject, "Visite à Zürich");
		assert.equal(arrived.parsed.text?.trim(), "Second version");
		assert.equal(arrived.parsed.messageId, sent.message_id);
		assertBccHidden(arrived.raw, "hidden@example.org");
		const copy = only(await contents("alice", "Sent"), "Sent copy");
		assert.deepEqual(copy.flags, ["\\Seen"]);
		assert.equal(copy.parsed.messageId, sent.message_id);
		assert.deepEqual(addresses(copy.parsed.bcc), ["hidden@example.org"], "the owner's copy keeps it");
	});

	it("send_email sends a new message without its Bcc", async () => {
		const sent = await call(mcp, "send_email", { to: "sam@example.net", bcc: BCC, subject: "Hello", body: "Hi" });
		assert.equal(sent.sent, true, JSON.stringify(sent));
		assert.deepEqual(sent.accepted, ["sam@example.net", "hidden@example.org"]);
		const arrived = only(await received(), "message received");
		assert.equal(arrived.parsed.from?.text, '"Alice Example" <alice@example.com>');
		assertBccHidden(arrived.raw, "hidden@example.org");
		assert.deepEqual(addresses(only(await contents("alice", "Sent"), "Sent copy").parsed.bcc), ["hidden@example.org"]);
	});

	/** The conversation the reply tests answer: a question, and a message flagged \Deleted that must stay as it is. */
	const question = (): Promise<number[]> =>
		seed("alice", [
			{ raw: mail({ id: "question", subject: "Lunch?", body: "Are you free?" }), flags: ["\\Flagged"] },
			{ raw: mail({ id: "pending", subject: "Pending" }), flags: ["\\Deleted"] },
		]);
	const ANSWERED = [["\\Answered", "\\Flagged"], ["\\Deleted"]];
	const inboxFlags = async (): Promise<string[][]> => (await contents("alice", "INBOX")).map((m) => m.flags);

	it("a sent reply threads and sets \\Answered on its original only", async () => {
		const [uid] = await question();
		const sent = await call(mcp, "send_email", { reply_to_uid: uid, body: "Yes" });
		assert.equal(sent.answered, "set", JSON.stringify(sent));
		assert.equal(sent.reply_to_latest, "checked");
		const { parsed } = only(await received(), "reply received");
		assert.deepEqual(addresses(parsed.to), ["sam@example.net"]);
		assert.equal(parsed.subject, "Re: Lunch?");
		assert.equal(parsed.inReplyTo, "<question@example.net>");
		assert.match(parsed.text ?? "", /^Yes\s[\s\S]*^> Are you free\?/m);
		assert.deepEqual(await inboxFlags(), ANSWERED);
	});

	it("a reply saved as a draft sets \\Answered once send_draft sends it", async () => {
		const [uid] = await question();
		const draft = await call(mcp, "create_draft", { reply_to_uid: uid, body: "Yes" });
		assert.deepEqual(await inboxFlags(), [["\\Flagged"], ["\\Deleted"]], "a draft answers nothing yet");
		const sent = await call(mcp, "send_draft", { uid: draft.uid });
		assert.equal(sent.answered, "set", JSON.stringify(sent));
		assert.equal(only(await received(), "reply received").parsed.inReplyTo, "<question@example.net>");
		assert.deepEqual(await inboxFlags(), ANSWERED);
	});

	it("a reply to a message that isn't the newest of its conversation is refused, and nothing is sent", async () => {
		const [uid] = await seed("alice", [
			{ raw: mail({ id: "question", subject: "Lunch?" }), date: new Date("2026-03-01T12:00:00Z") },
			{
				raw: mail({
					id: "later",
					subject: "Re: Lunch?",
					headers: ["In-Reply-To: <question@example.net>", "References: <question@example.net>"],
				}),
				date: new Date("2026-03-02T12:00:00Z"),
			},
		]);
		assert.match((await call(mcp, "send_email", { reply_to_uid: uid, body: "Yes" })).error, /newe/);
		assert.deepEqual(await received(), []);
		assert.deepEqual(await inboxFlags(), [[], []]);
	});

	it("a reply to all, to an email whose To is written wrong, never leaves an address out in silence", async () => {
		for (const to of [
			"Ann <ann@example.net> Bob <bob@example.net>",
			"ann@example.net bob@example.net",
			"Eve, Cy <cy>, ann@example.net, bob@example.net",
		]) {
			await reset("alice");
			const raw = `From: Sam <sam@example.net>\r\nTo: ${to}\r\nSubject: Hi\r\nMessage-ID: <wrong@example.net>\r\n\r\nHi\r\n`;
			const [uid] = await seed("alice", [{ raw }]);
			const draft = await call(mcp, "create_draft", { reply_to_uid: uid, reply_all: true, body: "Yes" });
			// Each mail server reads such a line in its own way: both are written to, or the reply is refused.
			if (draft.error) assert.match(draft.error, /original's To has .*leave out "(ann|bob)@example\.net"/, to);
			else
				assert.match(draft.to ?? "", /^Sam <sam@example\.net>, [^,]*ann@example\.net>?, [^,]*bob@example\.net>?$/, to);
		}
	});

	it("a wrong SMTP password sends nothing, and the error doesn't show it", async () => {
		const wrong = await connect(accountEnv("alice", { SMTP_PASSWORD: "not-the-password" }));
		try {
			const { error } = await call(wrong, "send_email", { to: "sam@example.net", subject: "No", body: "No" });
			assert.match(error, /^Error: Login failed for account "default" \(SMTP\): 535/);
			assert.ok(!error.includes("not-the-password"));
		} finally {
			await wrong.close();
		}
		assert.deepEqual(await received(), []);
		assert.deepEqual(await contents("alice", "Sent"), []);
	});
});

describe("attachments through Dovecot and Mailpit", () => {
	// Every byte value, so an encoding mistake anywhere shows.
	const BYTES = Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256));
	const NAME = "Prüfung 1.bin";
	let base: string;
	let mcp: Client;

	before(async () => {
		base = mkdtempSync(join(tmpdir(), "imap-mcp-b63-"));
		mcp = await connect(accountEnv("alice", { ATTACHMENT_DIR: base }));
		// The first use of the folder makes outbox/ and received/ in it.
		await call(mcp, "list_attachments");
		writeFileSync(join(base, "outbox", NAME), BYTES);
	});
	after(async () => {
		await mcp?.close();
		rmSync(base, { recursive: true, force: true });
	});
	beforeEach(async () => {
		await reset("alice");
		await clearReceived();
	});

	it("a file from outbox/ arrives byte for byte, and download_attachment saves it byte for byte", async () => {
		const sent = await call(mcp, "send_email", {
			to: "sam@example.net",
			subject: "Results",
			body: "Attached",
			attachments: [NAME],
		});
		assert.equal(sent.sent, true, JSON.stringify(sent));
		const arrived = only(await received(), "message received");
		const attached = only(await attachmentsOf(arrived.raw), "attachment received");
		assert.equal(attached.filename, NAME);
		assert.ok(attached.content.equals(BYTES), "the bytes received are the file's");

		const copy = only(await contents("alice", "Sent"), "Sent copy");
		const saved = only(await call(mcp, "download_attachment", { uid: copy.uid, folder: "Sent" }), "file saved");
		assert.equal(saved.filename, NAME, JSON.stringify(saved));
		assert.ok(readFileSync(join(base, saved.saved_as)).equals(BYTES), "the bytes saved are the file's");
	});

	it("a forward carries the original's attachment", async () => {
		const [uid] = await seed("alice", [
			{
				raw: mail({
					id: "report",
					subject: "Report",
					headers: ['Content-Type: multipart/mixed; boundary="BB"'],
					body: [
						"--BB",
						"Content-Type: text/plain",
						"",
						"Attached",
						"--BB",
						"Content-Type: application/octet-stream",
						'Content-Disposition: attachment; filename="report.bin"',
						"Content-Transfer-Encoding: base64",
						"",
						BYTES.toString("base64").replace(/.{76}/g, "$&\r\n"),
						"--BB--",
					].join("\r\n"),
				}),
			},
		]);
		const draft = await call(mcp, "create_draft", { forward_uid: uid, to: "lee@example.org", body: "FYI" });
		assert.equal(draft.created, true, JSON.stringify(draft));
		assert.equal((await call(mcp, "send_draft", { uid: draft.uid })).sent, true);
		const arrived = only(await received(), "forward received");
		const attached = only(await attachmentsOf(arrived.raw), "attachment forwarded");
		assert.equal(attached.filename, "report.bin");
		assert.ok(attached.content.equals(BYTES));
	});
});

describe("two accounts on one Dovecot", () => {
	let mcp: Client;

	/** accountEnv's settings as account `n`'s numbered variables. */
	const numbered = (n: number, name: string, env: Record<string, string>): Record<string, string> => ({
		[`IMAP_${n}_NAME`]: name,
		...Object.fromEntries(Object.entries(env).map(([key, value]) => [`IMAP_${n}_${key.replace(/^IMAP_/, "")}`, value])),
	});

	before(async () => {
		await reset("alice");
		await reset("bob");
		await clearReceived();
		await seed("alice", [{ raw: mail({ id: "for-alice", subject: "For Alice" }) }]);
		await seed("bob", [{ raw: mail({ id: "for-bob", subject: "For Bob", to: "bob@example.com" }) }]);
		mcp = await connect({ ...numbered(1, "work", accountEnv("alice")), ...numbered(2, "home", accountEnv("bob")) });
	});
	after(() => mcp?.close());

	it("one call lists both accounts, each with its own mail", async () => {
		const { accounts } = await call(mcp, "list_emails", { account: "all" });
		assert.deepEqual(
			accounts.map((a) => [a.account, a.messages?.map((m) => m.subject) ?? a.error]),
			[
				["work", ["For Alice"]],
				["home", ["For Bob"]],
			],
		);
	});

	it("each account sends with its own login, from its own address, and files its own copy", async () => {
		for (const account of ["work", "home"]) {
			const sent = await call(mcp, "send_email", {
				account,
				to: "sam@example.net",
				subject: `From ${account}`,
				body: "Hi",
			});
			assert.equal(sent.sent, true, JSON.stringify(sent));
		}
		assert.deepEqual(
			(await received()).map((m) => [m.login, m.parsed.from?.value[0]?.address, m.parsed.subject]),
			[
				["alice", "alice@example.com", "From work"],
				["bob", "bob@example.com", "From home"],
			],
		);
		const copies: [UserName, string][] = [
			["alice", "From work"],
			["bob", "From home"],
		];
		for (const [user, subject] of copies) {
			assert.equal(only(await contents(user, "Sent"), `Sent copy of ${fromOf(user)}`).parsed.subject, subject);
		}
	});

	it("deleting in one account leaves the other alone", async () => {
		const { accounts } = await call(mcp, "list_emails", { account: ["home"] });
		const res = await call(mcp, "delete_email", { account: "home", uid: accounts[0]?.messages[0]?.uid });
		assert.equal(res.deleted, true, JSON.stringify(res));
		assert.deepEqual(await contents("bob", "INBOX"), []);
		assert.equal((await contents("alice", "INBOX")).length, 1);
	});
});
