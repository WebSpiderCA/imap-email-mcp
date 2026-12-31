// B85: mail as it really comes. What mailparser already got right is held here too, so that an update can't lose it.
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { deliveryStatus } from "../src/lib/mailKinds.ts";
import type { MockMessage } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow } from "./support/mocks.ts";

/** The headers of an email with this subject and these further lines, and the blank line after them. */
const head = (subject: string, ...lines: string[]): string =>
	[
		"From: Ann <ann@example.com>",
		"To: ben@example.com",
		`Subject: ${subject}`,
		`Message-ID: <${subject}@example.com>`,
		"MIME-Version: 1.0",
		...lines,
		"",
		"",
	].join("\r\n");

/** A multipart body, or an email's, of these parts. */
const parts = (type: string, ...list: string[]): string =>
	`Content-Type: multipart/${type}; boundary="${type.slice(0, 3)}"\r\n\r\n${list.map((p) => `--${type.slice(0, 3)}\r\n${p}\r\n`).join("")}--${type.slice(0, 3)}--\r\n`;

/** An email with this subject whose type and body are the text given. */
const mail = (subject: string, body: string): string => head(subject).slice(0, -2) + body;

const plain = (text: string, params = ""): string => `Content-Type: text/plain${params}\r\n\r\n${text}`;
const INNER = "From: Carl <carl@example.com>\r\nSubject: inner\r\nContent-Type: text/plain\r\n\r\nThe inner text.";
const carried = (raw: string): string => `Content-Type: message/rfc822\r\n\r\n${raw}`;

/** An S/MIME message of these first bytes, its identifier among them. */
const smime = (hex: string, params = "", type = "application/pkcs7-mime"): string =>
	`Content-Type: ${type}${params}; name="smime.p7m"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(hex, "hex").toString("base64")}`;
const ENVELOPED = "308006092a864886f70d010703a080";
const SIGNED = "308006092a864886f70d010702a080";

const REPORT = [
	"Reporting-MTA: dns; mx.example.com",
	"",
	"Final-Recipient: rfc822; x@example.org",
	"Action: Failed",
	"Status: 5.1.1",
	"Diagnostic-Code: smtp; 550 5.1.1 no such user;",
	"  see example.org",
	"",
	"Original-Recipient: rfc822; y@example.org",
	"Action: delayed",
].join("\r\n");
const REPORTED = [
	{
		recipient: "x@example.org",
		action: "failed",
		status: "5.1.1",
		diagnostic: "550 5.1.1 no such user;  see example.org",
	},
	{ recipient: "y@example.org", action: "delayed" },
];
const bounce = (type: string): string =>
	parts(
		"report; report-type=delivery-status",
		plain("Not delivered."),
		`Content-Type: ${type}\r\n\r\n${REPORT}`,
		carried(INNER),
	);

/** What get_email gives, as far as these tests read it. */
type Email = { text: string; attachments: Record<string, unknown>[]; [field: string]: unknown };

const NOTES = ["encrypted", "no_text", "body_from_attached_message", "delivery_status"];
/** The fields of an email that this item adds. */
const notesOf = (email: object): Record<string, unknown> =>
	Object.fromEntries(NOTES.filter((name) => name in email).map((name) => [name, (email as Email)[name]]));

/** Connects a client to a mock with these emails in INBOX, and in Drafts. */
async function connected(t: TestContext, raws: string[], settings: Record<string, string> = {}): Promise<Client> {
	/** The emails, anew for each folder. */
	const messages = (): MockMessage[] => raws.map((raw) => ({ raw }));
	const server = hoodiecrow({
		storage: {
			INBOX: { messages: messages() },
			"": { separator: "/", folders: { Drafts: { "special-use": "\\Drafts", messages: messages() } } },
		},
		plugins: ["SPECIAL-USE", "UIDPLUS"],
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const mcp = await connectMcp(envFor(server.address().port, settings));
	t.after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});
	return mcp;
}

/** Reads one email with get_email. */
async function read(t: TestContext, raw: string, args: Record<string, unknown> = {}): Promise<Email> {
	const mcp = await connected(t, [raw]);
	return call(mcp, "get_email", { uid: 1, ...args });
}

describe("text that comes in pieces or folded (B85)", () => {
	const FLOWED =
		"A long \r\nparagraph.\r\n\r\n> quoted \r\n> text\r\n>> deeper \r\n>> still\r\n From the start\r\n-- \r\nAnn";
	for (const [name, raw, text] of [
		[
			"format=flowed is unfolded, quote by quote, and the line above a signature stays",
			mail("a", plain(FLOWED, "; format=flowed")),
			"A long paragraph.\n\n> quoted text\n>> deeper still\nFrom the start\n-- \nAnn",
		],
		[
			"DelSp takes the space away too",
			mail("a", plain("Donau \r\ndampf\r\nend", "; format=flowed; delsp=yes")),
			"Donaudampf\nend",
		],
		["a text that isn't flowed keeps its lines", mail("a", plain("one \r\ntwo")), "one \ntwo"],
		[
			"the texts before and after a picture are both there, in order",
			mail("a", parts("mixed", plain("Before."), "Content-Type: image/png; name=a.png\r\n\r\nx", plain("After."))),
			"Before.\nAfter.",
		],
		[
			"HTML keeps its links, lists and tables",
			mail(
				"a",
				'Content-Type: text/html\r\n\r\n<p>See <a href="https://example.com/x">us</a>.</p><ul><li>one</li><li>two</li></ul><table><tr><td>A</td><td>1</td></tr><tr><td>B</td><td>2</td></tr></table>',
			),
			"See us [https://example.com/x].\n\n * one\n * two\n\nA 1\nB 2",
		],
	] as const)
		it(name, async (t) => {
			const email = await read(t, raw);
			assert.equal(email.text, text);
			assert.deepEqual(notesOf(email), {});
		});
});

describe("encrypted mail (B85)", () => {
	const PGP = "-----BEGIN PGP MESSAGE-----\r\n\r\nabc\r\n-----END PGP MESSAGE-----";
	const PGP_PART = "Content-Type: application/pgp-encrypted\r\n\r\nVersion: 1";
	const IN_SIGNATURE = { no_text: "the text is inside an S/MIME signature, which this server doesn't open" };
	for (const [name, body, notes] of [
		["S/MIME", smime(ENVELOPED), { encrypted: "smime" }],
		["S/MIME with an integrity check", smime("3080060b2a864886f70d0109100117a080"), { encrypted: "smime" }],
		["S/MIME that lost its type", smime(ENVELOPED, "", "application/octet-stream"), { encrypted: "smime" }],
		["S/MIME by its header alone", smime("00", "; smime-type=enveloped-data"), { encrypted: "smime" }],
		["S/MIME that is signed only", smime(SIGNED), IN_SIGNATURE],
		["S/MIME that calls itself encrypted and is signed", smime(SIGNED, "; smime-type=enveloped-data"), IN_SIGNATURE],
		["a certificate alone", smime("00", "; smime-type=certs-only"), {}],
		[
			"PGP/MIME",
			parts("encrypted", PGP_PART, `Content-Type: application/octet-stream\r\n\r\n${PGP}`),
			{ encrypted: "pgp" },
		],
		[
			"PGP/MIME that became multipart/mixed",
			parts("mixed", PGP_PART, `Content-Type: application/octet-stream\r\n\r\n${PGP}`),
			{ encrypted: "pgp" },
		],
		[
			"PGP/MIME without its first part",
			parts("encrypted", `Content-Type: application/octet-stream\r\n\r\n${PGP}`),
			{ encrypted: "pgp" },
		],
		[
			"S/MIME by its header alone, inside another part",
			parts("mixed", smime("00", "; smime-type=enveloped-data")),
			{ encrypted: "smime" },
		],
		["PGP in the text", plain(PGP), { encrypted: "pgp" }],
		["a text that only quotes PGP", plain(`Look:\r\n${PGP}`), {}],
		["an encrypted file beside a text", parts("mixed", plain("See the file."), smime(ENVELOPED)), {}],
	] as const)
		it(`${name}: ${JSON.stringify(notes)}`, async (t) => {
			assert.deepEqual(notesOf(await read(t, mail("a", body))), notes);
		});
});

describe("an email that only carries another (B85)", () => {
	const TEXT = 'From: "Carl" <carl@example.com>\nSubject: inner\n\nThe inner text.';

	it("is read as that email, marked, and the attachment stays listed", async (t) => {
		const email = await read(t, mail("a", parts("mixed", carried(INNER))));
		assert.equal(email.text, TEXT);
		assert.deepEqual(notesOf(email), { body_from_attached_message: true });
		assert.deepEqual([email.attachments.length, email.attachments[0]?.content_type], [1, "message/rfc822"]);
		assert.equal(email.subject, "a", "its own headers");
	});

	it("also with a blank text or HTML of its own, and in windows", async (t) => {
		for (const blank of [plain(" \r\n"), "Content-Type: text/html\r\n\r\n<p>&nbsp;</p>"])
			assert.equal((await read(t, mail("a", parts("mixed", blank, carried(INNER))))).text.trim(), TEXT);
		const window = await read(t, mail("a", parts("mixed", carried(INNER))), { max_chars: 100, offset: 6 });
		assert.equal(window.text, TEXT.slice(6));
	});

	it("isn't when it has a text, and of several only the first is read", async (t) => {
		const own = await read(t, mail("a", parts("mixed", plain("See below."), carried(INNER))));
		assert.deepEqual([own.text, notesOf(own)], ["See below.", {}]);
		const two = await read(
			t,
			mail("a", parts("mixed", carried(INNER), carried(INNER.replace("inner text", "second")))),
		);
		assert.equal(two.text, TEXT);
	});

	it("says so when that one is encrypted, carries another itself, or can't be read", async (t) => {
		const encrypted = await read(t, mail("a", parts("mixed", carried(mail("b", smime(ENVELOPED))))));
		assert.deepEqual(notesOf(encrypted), { body_from_attached_message: true, encrypted: "smime" });
		const signed = await read(t, mail("a", parts("mixed", carried(mail("b", smime(SIGNED))))));
		assert.deepEqual(notesOf(signed), {
			body_from_attached_message: true,
			no_text: "the attached email: the text is inside an S/MIME signature, which this server doesn't open",
		});
		const deeper = await read(t, mail("a", parts("mixed", carried(mail("b", carried(INNER))))));
		assert.match(deeper.text, /^From: "Ann" <ann@example\.com>\nSubject: b\nTo: ben@example\.com\s*$/);
		const broken = mail("b", parts("related", ...Array.from({ length: 1100 }, () => plain("x"))));
		const unread = await read(t, mail("a", parts("mixed", carried(broken))));
		assert.deepEqual([unread.text, notesOf(unread)], ["", { no_text: "the attached email can't be read" }]);
	});
});

describe("a delivery report (B85)", () => {
	it("is given by its fields, and isn't an attachment", async (t) => {
		const mcp = await connected(t, [mail("a", bounce("message/delivery-status"))]);
		const email: Email = await call(mcp, "get_email", { uid: 1 });
		assert.deepEqual(email.delivery_status, REPORTED);
		assert.match(email.text, /^Not delivered\.\nReporting-MTA/);
		assert.deepEqual(
			email.attachments.map((a) => [a.index, a.content_type, a.delivery_status]),
			[
				[0, "message/delivery-status", true],
				[1, "message/rfc822", undefined],
			],
		);
	});

	it("is read in the form for addresses outside ASCII too", async (t) => {
		const email = await read(t, mail("a", bounce("message/global-delivery-status")));
		assert.deepEqual(email.delivery_status, REPORTED);
		// Not in the text, unlike the other form: the reference says so.
		assert.equal(email.text.trim(), "Not delivered.");
	});

	it("is none of the attachments that are saved without an index, also when it calls itself one", async (t) => {
		const base = mkdtempSync(join(tmpdir(), "bounce-test-"));
		t.after(() => rmSync(base, { recursive: true, force: true }));
		const named = bounce("message/delivery-status\r\nContent-Disposition: attachment");
		const alone = named.replace(`--rep\r\n${carried(INNER)}\r\n`, "");
		const mcp = await connected(t, [mail("a", named), mail("b", alone)], { ATTACHMENT_DIR: base });
		const { messages } = await call(mcp, "list_emails", {});
		assert.deepEqual(messages.map((m) => m.has_attachments).reverse(), [true, false]);
		const saved = await call(mcp, "download_attachment", { uid: 1 });
		assert.deepEqual(
			saved.map((entry: { index?: number }) => entry.index),
			[1],
		);
		const refused = await call(mcp, "download_attachment", { uid: 2 });
		assert.match(String(refused.error), /only embedded images, body text parts, a signature or a bounce's report/);
		const chosen = await call(mcp, "download_attachment", { uid: 2, index: 0 });
		assert.equal(chosen.length, 1);
	});

	it("stops reading a huge report after 20 recipients", () => {
		let read = 0;
		/** A report that counts how much of it is taken. */
		const report = Object.assign(
			"Reporting-MTA: dns; mx\n\n" + "Final-Recipient: rfc822; r@example.org\n\n".repeat(1000),
			{
				slice: function (this: string, start?: number, end?: number): string {
					read++;
					return String.prototype.slice.call(this, start, end);
				},
			},
		);
		const headers = new Map([["content-type", { value: "multipart/report", params: {} }]]);
		const given = { mail: { headers, attachments: [] }, reports: [report] } as unknown as Parameters<
			typeof deliveryStatus
		>[0];
		assert.equal(deliveryStatus(given).length, 20);
		assert.equal(read, 21);
	});

	it("lists 20 recipients and 500 characters of each field at most", async (t) => {
		const many = Array.from(
			{ length: 30 },
			(_, i) => `\r\n\r\nFinal-Recipient: rfc822; r${i}@example.org\r\nDiagnostic-Code: smtp; ${"x".repeat(900)}`,
		);
		const raw = mail("a", bounce("message/delivery-status").replace(REPORT, `Reporting-MTA: dns; mx${many.join("")}`));
		const list = (await read(t, raw)).delivery_status as { recipient: string; diagnostic: string }[];
		assert.deepEqual([list.length, list[19]?.recipient, list[0]?.diagnostic.length], [20, "r19@example.org", 500]);
	});

	it("isn't looked for in other mail, such as one that says that an email was read", async (t) => {
		const readReceipt = parts(
			"report; report-type=disposition-notification",
			plain("Read."),
			`Content-Type: message/disposition-notification\r\n\r\n${REPORT}`,
		);
		for (const body of [readReceipt, plain(REPORT)]) assert.deepEqual(notesOf(await read(t, mail("a", body))), {});
	});

	it("doesn't count in has_attachments when nothing else is there, and a forward still carries it", async (t) => {
		const report = parts(
			"report; report-type=delivery-status",
			plain("Not delivered."),
			`Content-Type: message/delivery-status\r\n\r\n${REPORT}`,
		);
		const mcp = await connected(t, [mail("a", report)]);
		const { messages } = await call(mcp, "list_emails", {});
		assert.equal(messages[0]?.has_attachments, false);
		const saved = await call(mcp, "create_draft", { forward_uid: 1, to: "ben@example.com", body: "Look." });
		assert.equal(saved.error, undefined);
		const { messages: drafts } = await call(mcp, "list_drafts", {});
		const draft: Email = await call(mcp, "get_draft", { uid: drafts[0]?.uid });
		assert.equal(draft.attachments.length, 1);
	});
});

describe("the texts of a list and a conversation (B85)", () => {
	it("have the same notes, and a draft is shown as it is", async (t) => {
		const raws = [mail("a", smime(ENVELOPED)), mail("b", parts("mixed", carried(INNER))), mail("c", plain("Hello."))];
		const mcp = await connected(t, raws);
		const { messages } = await call(mcp, "list_emails", { include_text: true, previews: false });
		assert.deepEqual(messages.map((m) => notesOf(m)).reverse(), [
			{ encrypted: "smime" },
			{ body_from_attached_message: true },
			{},
		]);
		assert.match(messages[1]?.text ?? "", /The inner text\.$/);
		const thread = await call(mcp, "get_thread", { uid: 2, include_text: true });
		assert.deepEqual(
			thread.messages.map((m) => notesOf(m)),
			[{ body_from_attached_message: true }],
		);
		const draft: Email = await call(mcp, "get_draft", { uid: 2 });
		assert.deepEqual([notesOf(draft), draft.text], [{}, ""]);
	});
});
