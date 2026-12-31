// Trimmed reading (B26, D33): trimText's rules on the synthetic corpus in test/fixtures/trim/, get_email's trim and
// get_thread's include_text against the mock IMAP server (hoodiecrow-imap) in both layouts.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { readFileSync } from "node:fs";
import { MAX_TRIM_CHARS, trimText } from "../src/lib/trim.ts";
import { MAX_LISTED_TEXT_BYTES } from "../src/lib/messageTexts.ts";
import type { ToolArgs, ToolName } from "../src/types/index.ts";
import type { MockImapServer, MockMessage } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, type ListedTool, type Reply } from "./support/mcp.ts";
import {
	hoodiecrow,
	inspect,
	type LayoutName,
	LAYOUTS,
	type LayoutStorage,
	MUTATING_COMMANDS,
	recordCommands,
	refuse,
} from "./support/mocks.ts";
import { outlookThreadMessages, outlookThreadOwn, outlookThreadTexts } from "./fixtures/trim/outlook-thread.ts";

/** A message of get_thread's result. */
type ThreadMessage = Reply<"get_thread">["messages"][number];

/** A message made from a text (rawOf): its Message-ID's first part, and what its headers hold. */
type MessageOptions = { id: string; subject: string; from?: string; extra?: string };

/** A corpus message's text, with LF line endings whatever the checkout did to them. */
const corpus = (name: string): string =>
	readFileSync(new URL(`./fixtures/trim/${name}.txt`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const NONE = { quoted: 0, header_block: 0, signature: 0, footer: 0 };

/** `text` up to and including the line ending just before `marker` (the blank line above it dropped). */
const upTo = (text: string, marker: string): string => text.slice(0, text.indexOf(`\n\n${marker}`) + 1);

/** The characters from `marker` to the end. */
const from = (text: string, marker: string): number => text.length - text.indexOf(marker);

describe("trimText on the corpus (B26)", () => {
	it('cuts a Gmail reply\'s "On … wrote:" over 2 lines and the quote below it (quoted)', () => {
		const t = corpus("gmail-reply");
		const r = trimText(t);
		assert.equal(r.text, upTo(t, "On Mon"));
		assert.deepEqual(r.cut, { ...NONE, quoted: from(t, "On Mon") });
		assert.equal(r.kept_inline_quotes, false);
		assert.equal(r.trim_skipped, undefined);
	});

	it("keeps an inline reply's quotes between the sender's lines, cuts only the trailing ones, and says kept_inline_quotes", () => {
		const t = corpus("gmail-inline");
		const r = trimText(t);
		assert.equal(r.text, upTo(t, "> Thanks,"));
		assert.match(r.text, /^On Mon.*wrote:\n> Hi Bob,/, "the attribution of quotes that stay stays");
		assert.match(r.text, /> Should I bring the printed plans/);
		assert.deepEqual(r.cut, { ...NONE, quoted: from(t, "> Thanks,") });
		assert.equal(r.kept_inline_quotes, true);
	});

	it("cuts Outlook's underscores and From:/Sent:/To:/Subject: block to the end (header_block), then the sign-off block (signature)", () => {
		const t = corpus("outlook-underscores");
		const r = trimText(t);
		assert.equal(r.text, upTo(t, "Thanks,\nBob"));
		assert.deepEqual(r.cut, {
			...NONE,
			header_block: from(t, "____"),
			signature: t.indexOf("____") - t.indexOf("Thanks,\nBob"),
		});
	});

	it('cuts from -----Original Message----- to the end, and a "Regards," sign-off', () => {
		const t = corpus("outlook-original");
		const r = trimText(t);
		assert.equal(r.text, upTo(t, "Regards,"));
		assert.deepEqual(r.cut, {
			...NONE,
			header_block: from(t, "-----Original"),
			signature: t.indexOf("-----Original") - t.indexOf("Regards,"),
		});
	});

	it("never cuts a forward: not its From:/Date:/Subject: block, its sign-off nor the quote at its end", () => {
		const t = corpus("apple-forward");
		const r = trimText(t);
		assert.equal(r.text, t);
		assert.deepEqual(r.cut, NONE);
		assert.equal(r.trim_skipped, undefined);
		const gmail = t.replace("Begin forwarded message:", "---------- Forwarded message ---------");
		assert.equal(trimText(gmail).text, gmail, "Gmail's marker too");
		// A subject that says forward (Outlook's forwards have no marker, only a header block): nothing is cut.
		const outlook =
			"FYI\n\n________________________________\nFrom: Carol <carol@example.com>\nSent: Monday\nSubject: Cedar\n\nThe decking.\n";
		assert.equal(trimText(outlook).cut.header_block, from(outlook, "____"), "as a reply it would be cut");
		for (const subject of ["Fwd: Cedar", "FW: Cedar", " fw : Cedar"]) {
			assert.deepEqual(
				trimText(outlook, { subject }),
				{ text: outlook, cut: NONE, kept_inline_quotes: false, trim_skipped: "a forwarded message" },
				subject,
			);
		}
		assert.notEqual(trimText(outlook, { subject: "RE: FW: Cedar" }).text, outlook, "a reply to a forward is a reply");
	});

	it("cuts a header block above a forward marker (a reply quoting a forward), and what is below it", () => {
		const t =
			"Will do.\n\n________________________________\nFrom: Alice <alice@example.com>\nSent: Monday\nTo: Bob\nSubject: Fwd: x\n\nFYI\n\n---------- Forwarded message ---------\nFrom: Carol\nDate: Sunday\nSubject: x\n\nold\n";
		const r = trimText(t);
		assert.equal(r.text, "Will do.\n");
		assert.deepEqual(r.cut, { ...NONE, header_block: from(t, "____") });
	});

	it('cuts an iPhone reply\'s quote (its "On … wrote:" inside it) and then "Sent from my iPhone" (footer)', () => {
		const t = corpus("apple-iphone");
		const r = trimText(t);
		assert.equal(r.text, "Sounds good, see you on the 21st.\n");
		assert.deepEqual(r.cut, { ...NONE, quoted: from(t, "> On Dec"), footer: "Sent from my iPhone\n".length });
	});

	it('cuts a list post\'s "-- " signature up to the list footer, which is kept (it is not a footer the rules know)', () => {
		// The fixture's delimiter is "--" (an editor strips the trailing space); RFC 3676's "-- " is the same post.
		for (const t of [corpus("list-post"), corpus("list-post").replace(/^--$/m, "-- ")]) {
			const sig = t.search(/^--/m);
			const r = trimText(t);
			assert.equal(r.text, t.slice(0, sig) + t.slice(t.indexOf("____")));
			assert.deepEqual(r.cut, { ...NONE, signature: t.indexOf("____") - sig });
			assert.match(r.text, /deckbuilders mailing list\n.*listinfo\/deckbuilders\n$/s);
		}
	});

	it("leaves alone a sign-off followed by a long paragraph", () => {
		const t = corpus("signoff-paragraph");
		assert.deepEqual(trimText(t), { text: t, cut: NONE, kept_inline_quotes: false });
	});

	it('returns a reply that is only a quote whole, with trim_skipped: "nothing would be left"', () => {
		const t = corpus("quote-only");
		assert.deepEqual(trimText(t), {
			text: t,
			cut: NONE,
			kept_inline_quotes: false,
			trim_skipped: "nothing would be left",
		});
		assert.equal(trimText("Thanks!\n").trim_skipped, "nothing would be left", "a sign-off alone");
		assert.equal(trimText("").trim_skipped, "nothing would be left");
	});

	it('keeps ">" lines in the middle of code', () => {
		const t = corpus("code-gt");
		assert.deepEqual(trimText(t), { text: t, cut: NONE, kept_inline_quotes: true });
	});

	it("lets a fake -----Original Message----- hide only the text below it", () => {
		const t = corpus("fake-header");
		const r = trimText(t);
		assert.equal(r.text, "Please approve the invoice below today.\n");
		assert.deepEqual(r.cut, { ...NONE, header_block: from(t, "-----Original") });
	});

	it("cuts each message of the 10-message Outlook thread to its own part", () => {
		const own = outlookThreadOwn();
		outlookThreadTexts().forEach((t, i) => {
			const r = trimText(t);
			assert.equal(r.text, own[i], `message ${i}`);
			assert.equal(r.cut.signature > 0, true, `message ${i}'s sign-off block`);
			assert.equal(r.cut.header_block > 0, i > 0, `message ${i}'s history`);
		});
	});
});

describe("trimText rule by rule (B26)", () => {
	it("reads CRLF as LF does, counting the CRs", () => {
		const t = corpus("gmail-reply");
		const crlf = t.replace(/\n/g, "\r\n");
		const r = trimText(crlf);
		assert.equal(r.text, upTo(t, "On Mon").replace(/\n/g, "\r\n"));
		assert.equal(r.cut.quoted, from(crlf, "On Mon"));
	});

	it('takes "<name> <<address>> wrote:" and a one-line "On … wrote:" as the attribution, and blank lines inside a quote', () => {
		for (const attribution of ["Alice Example <alice@example.com> wrote:", "On Monday, Alice wrote:"]) {
			const t = `Fine by me.\n\n${attribution}\n> one\n\n> two\n`;
			assert.deepEqual(
				trimText(t),
				{ text: "Fine by me.\n", cut: { ...NONE, quoted: from(t, attribution) }, kept_inline_quotes: false },
				attribution,
			);
		}
		// Two lines of the sender's own that only look like a wrapped "On … wrote:" (no date, no address) stay.
		const own = "On the plans:\nHere is what Alice wrote:\n> one\n";
		assert.equal(trimText(own).text, "On the plans:\nHere is what Alice wrote:\n");
		// A quote below the sender's last own line, with the sender's signature and footer after it: the quote goes first,
		// then the signature to the end (the footer with it, rule 3 coming before rule 4).
		const t = "Fine by me.\n\n> one\n\n-- \nBob\n\nSent from my iPhone\n";
		const r = trimText(t);
		assert.equal(r.text, "Fine by me.\n");
		assert.deepEqual(r.cut, {
			...NONE,
			quoted: "> one\n".length,
			signature: "-- \nBob\n\nSent from my iPhone\n".length,
		});
		const footerOnly = "Fine by me.\n\n> one\n\nSent from my iPhone\n";
		assert.deepEqual(trimText(footerOnly).cut, {
			...NONE,
			quoted: "> one\n".length,
			footer: "Sent from my iPhone\n".length,
		});
	});

	it("takes a From: block with Date: in place of Sent:, and not one without a Subject: in its next 5 lines", () => {
		const t = "Reply.\n\nFrom: Alice\nDate: Monday\nSubject: x\n\nold\n";
		assert.deepEqual(trimText(t).cut, { ...NONE, header_block: from(t, "From:") });
		const loose = "Reply.\n\nFrom: the city\nSent: a letter\n\n\n\n\nSubject: the permit\n";
		assert.equal(trimText(loose).text, loose);
		assert.equal(
			trimText("Reply.\n\n> From: Alice\n> Sent: Monday\n> Subject: x\nMine.\n").cut.header_block,
			0,
			"a quoted block is not a header block",
		);
	});

	it('cuts a signature from the last "-- " or "--" line only', () => {
		assert.deepEqual(trimText("Reply.\n--\nBob\n"), {
			text: "Reply.\n",
			cut: { ...NONE, signature: "--\nBob\n".length },
			kept_inline_quotes: false,
		});
		const two = "Reply.\n-- \nfirst\n\n-- \nsecond\n";
		assert.equal(trimText(two).text, "Reply.\n-- \nfirst\n");
		assert.equal(
			trimText("Reply.\n --\nnot a delimiter\n").text,
			"Reply.\n --\nnot a delimiter\n",
			"only a line that is exactly the delimiter",
		);
	});

	it('cuts every listed sign-off, in any case, with "," or "!" or neither, when at most 4 short lines follow', () => {
		for (const s of [
			"Thanks",
			"Thank you",
			"Regards",
			"Best regards",
			"Kind regards",
			"Best",
			"Cheers",
			"Sincerely",
			"Sent with thanks",
		]) {
			for (const signOff of [s, `${s},`, `${s.toUpperCase()}!`]) {
				const t = `The plans are attached.\n\n${signOff}\nBob\n`;
				assert.deepEqual(trimText(t).cut, { ...NONE, signature: `${signOff}\nBob\n`.length }, signOff);
			}
		}
		const four = "Body.\n\nThanks,\nBob\nSite Manager\nExample Builders\n+1 250 555 0101\n";
		assert.equal(trimText(four).text, "Body.\n");
		const five = `${four}bob@example.com\n`;
		assert.equal(trimText(five).text, five, "5 lines below it: left alone");
		const long = `Body.\n\nThanks,\nBob\n${"x".repeat(41)}\n`;
		assert.equal(trimText(long).text, long, "a line of 41 characters below it: left alone");
		const inSentence = "Body.\n\nThanks for the update.\nBob\n";
		assert.equal(trimText(inSentence).text, inSentence, "a sign-off word in a sentence is not a sign-off");
		// As docs/reference/configuration.md says: a short line below the sign-off is in the block, a blank line before it or not.
		const question = "Body.\n\nThanks,\nBob\n\nCan you send the invoice?\n";
		assert.deepEqual(trimText(question).cut, {
			...NONE,
			signature: "Thanks,\nBob\n\nCan you send the invoice?\n".length,
		});
	});

	it('leaves a text over MAX_TRIM_CHARS whole (trim_skipped: "too long to trim") and trims one of exactly that length', () => {
		const over = `${"a\n".repeat(MAX_TRIM_CHARS / 2)}> q\n`;
		assert.deepEqual(trimText(over), {
			text: over,
			cut: NONE,
			kept_inline_quotes: false,
			trim_skipped: "too long to trim",
		});
		const at = `${"a\n".repeat(MAX_TRIM_CHARS / 2 - 2)}> q\n`;
		assert.equal(at.length, MAX_TRIM_CHARS);
		const r = trimText(at);
		assert.equal(r.trim_skipped, undefined);
		assert.equal(r.cut.quoted, "> q\n".length);
	});

	it("cuts each listed footer when only blank lines follow it, and not one with text after it", () => {
		for (const line of [
			"Sent from my Galaxy",
			"Get Outlook for iOS<https://aka.ms/o0ukef>",
			"Get Outlook for Android",
			"Sent from Mail for Windows",
			"Sent from Yahoo Mail on Android",
			"Sent from Proton Mail mobile",
		]) {
			const t = `On my way.\n\n${line}\n\n`;
			assert.deepEqual(
				trimText(t),
				{ text: "On my way.\n", cut: { ...NONE, footer: line.length + 1 }, kept_inline_quotes: false },
				line,
			);
		}
		const mid = "On my way.\n\nSent from my iPhone\n\nOne more thing: the gate code changed.\n";
		assert.equal(trimText(mid).text, mid);
		const unknown =
			"On my way.\n\nSent from my desk at work, where the coffee is terrible and the meeting ran long again today\n";
		assert.equal(trimText(unknown).text, unknown, "a long line is the sender's text");
	});

	// 2.3 audit, RS1: a last line of a sign-off word and a long run of spaces or tabs made SIGN_OFF backtrack
	// quadratically (40,000 spaces took 0.9 s a test). At these sizes a quadratic pattern takes minutes, far past 5 s.
	it("stays linear on hostile texts", () => {
		const start = Date.now();
		for (const t of [
			"Thanks,\n".repeat(100000),
			"> q\n".repeat(100000),
			"Sent from my iPhone\n".repeat(100000),
			`${"From: x\n".repeat(100000)}`,
			`On ${"a".repeat(500000)} wrote:\n> q\n`,
			`Hello\n\nthanks${" ".repeat(200000)}x\n`,
			`Hello\n\nRegards${"\t".repeat(200000)}x`,
			`x\n\nthanks${" \t".repeat(500000)}x`,
		]) {
			trimText(t);
		}
		assert.ok(Date.now() - start < 5000, `took ${Date.now() - start} ms`);
	});

	it('still cuts a sign-off with spaces or tabs around its "," or "!", and not one whose line is over 40 characters', () => {
		for (const line of ["Thanks", "thanks  ,", "Regards\t!\t", "  Best regards,  "]) {
			assert.equal(trimText(`On my way.\n\n${line}\nAlice\n`).text, "On my way.\n", JSON.stringify(line));
		}
		for (const line of [`Thanks${" ".repeat(40)},`, "Thanks,,", "Thanks!,"]) {
			const t = `On my way.\n\n${line}\nAlice\n`;
			assert.equal(trimText(t).text, t, JSON.stringify(line));
		}
	});

	// 2.3 audit, RS3: an Outlook forward behind a gateway's or a list's tag was trimmed, its forwarded text cut as a
	// header block.
	it("takes a subject with up to 5 bracketed tags before Fw: or Fwd: as a forward, and nothing else", () => {
		const t =
			"Please handle this today.\n\n________________________________\nFrom: Carol <carol@vendor.example>\nSent: Monday\nSubject: Contract\n\nThe price rises 40%.\n";
		for (const subject of [
			"FW: Contract",
			"[EXTERNAL] FW: Contract",
			"[ext] Fwd: Contract",
			" [a] [b][c] fw : x",
			`${"[t]".repeat(5)}Fwd: x`,
			`[${"x".repeat(40)}] FW: y`,
		]) {
			assert.equal(trimText(t, { subject }).trim_skipped, "a forwarded message", subject);
		}
		for (const subject of [
			"Contract",
			"[EXTERNAL] Contract",
			`${"[t]".repeat(6)}Fwd: x`,
			`[${"x".repeat(41)}] FW: y`,
			"[a]b FW: x",
			"Re: [EXTERNAL] FW: x",
		]) {
			assert.equal(trimText(t, { subject }).trim_skipped, undefined, subject);
			assert.equal(trimText(t, { subject }).text, "Please handle this today.\n", subject);
		}
		const start = Date.now();
		trimText(t, { subject: `${"[x".repeat(100000)}` });
		trimText(t, { subject: `${"[] ".repeat(100000)}` });
		assert.ok(Date.now() - start < 1000, `took ${Date.now() - start} ms`);
	});
});

/** A corpus text as a mock message. */
const rawOf = (
	text: string,
	{ id, subject, from: sender = "Alice Example <alice@example.com>", extra = "" }: MessageOptions,
): string =>
	`From: ${sender}\r\nTo: Bob Example <bob@example.com>\r\nSubject: ${subject}\r\nMessage-ID: <${id}@example.com>\r\n${extra}` +
	`MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text.replace(/\n/g, "\r\n")}`;

const day = (d: number): Date => new Date(Date.UTC(2026, 10, d, 12));

const reply = (id: string): string => `In-Reply-To: <${id}@example.com>\r\nReferences: <${id}@example.com>\r\n`;

/** UIDs 1-10 the Outlook thread, then single messages and small threads, in the layout's Archive. */
const ARCHIVE: MockMessage[] = [
	...outlookThreadMessages(),
	/* 11 */ { raw: rawOf(corpus("gmail-reply"), { id: "gm", subject: "Re: Site plans" }), internaldate: day(1) },
	/* 12 */ {
		raw: rawOf(corpus("outlook-underscores"), { id: "ol", subject: "RE: Revised quote for the deck" }),
		internaldate: day(2),
	},
	/* 13 */ {
		raw: rawOf("Here is the invoice for the deck.\n\nAlice\n", { id: "inv-0", subject: "Invoice" }),
		internaldate: day(3),
	},
	/* 14 */ {
		raw: rawOf(corpus("fake-header"), {
			id: "inv-1",
			subject: "Re: Invoice",
			from: "mallory@example.com",
			extra: reply("inv-0"),
		}),
		internaldate: day(4),
	},
	/* 15 */ {
		raw: rawOf("Paid as invoiced.\n\nBob\n", {
			id: "inv-2",
			subject: "Re: Invoice",
			from: "bob@example.com",
			extra: reply("inv-1"),
		}),
		internaldate: day(5),
	},
	/* 16 */ {
		raw: rawOf("Photos of the framing to follow.\n", { id: "ph-0", subject: "Photos" }),
		internaldate: day(6),
	},
	/* 17 */ {
		raw: rawOf(`${"p".repeat(76)}\n`.repeat(Math.ceil(MAX_LISTED_TEXT_BYTES / 77) + 100), {
			id: "ph-1",
			subject: "Re: Photos",
			extra: reply("ph-0"),
		}),
		internaldate: day(7),
	},
	/* 18 */ { raw: rawOf(corpus("gmail-inline"), { id: "in", subject: "Re: Friday" }), internaldate: day(8) },
	/* 19 */ {
		raw: rawOf(corpus("apple-forward"), { id: "fw", subject: "Fwd: Cedar decking delivery" }),
		internaldate: day(9),
	},
];

/** A 22-message conversation, each text 50 characters, oldest first: the even ones in Archive, the odd ones in Sent. */
const longText = (i: number): string => `Note ${String(i).padStart(2, "0")}: ${"s".repeat(40)}\n`;

const LONG = Array.from({ length: 22 }, (_, i) => {
	const date = new Date(Date.UTC(2026, 9, 1 + i, 12));
	const refs = Array.from({ length: i }, (_, j) => `<long-${j}@example.com>`).join(" ");
	const extra =
		`Date: ${date.toUTCString()}\r\n` +
		(i ? `In-Reply-To: <long-${i - 1}@example.com>\r\nReferences: ${refs}\r\n` : "");
	return {
		raw: rawOf(longText(i), { id: `long-${i}`, subject: i ? "Re: Site schedule" : "Site schedule", extra }),
		internaldate: date,
	};
});

/**
 * A 3-message conversation for the order of the omitted reasons (B26 N1): the oldest over 1 MiB (Archive UID 31), a
 * short reply in Sent (UID 12), and the newest (Archive UID 32), whose 400 characters overflow a 300-character budget.
 */
const GUTTERS_OLDEST = {
	raw: rawOf(`${"g".repeat(76)}\n`.repeat(Math.ceil(MAX_LISTED_TEXT_BYTES / 77) + 100), {
		id: "gut-0",
		subject: "Gutters",
	}),
	internaldate: day(10),
};
const GUTTERS_SENT = {
	raw: rawOf("Gutters booked.\n", { id: "gut-1", subject: "Re: Gutters", extra: reply("gut-0") }),
	internaldate: day(11),
};
const GUTTERS_NEWEST = {
	raw: rawOf(`${"n".repeat(39)}\n`.repeat(10), { id: "gut-2", subject: "Re: Gutters", extra: reply("gut-1") }),
	internaldate: day(12),
};

function trimStorage(layout: LayoutName): LayoutStorage {
	const storage = LAYOUTS[layout].storage() as LayoutStorage;
	const path = LAYOUTS[layout].archive;
	const [root, name] = (layout === "gmail" ? ["", path] : ["INBOX.", path.slice("INBOX.".length)]) as [
		"" | "INBOX.",
		"Archive",
	];
	// UIDs 1-19 as ARCHIVE lists them, then the long conversation's even messages (UIDs 20-30), then UIDs 31-32
	storage[root].folders[name].messages = [
		...ARCHIVE,
		...LONG.filter((_, i) => i % 2 === 0),
		GUTTERS_OLDEST,
		GUTTERS_NEWEST,
	].map((m) => ({ ...m }));
	const sent =
		layout === "gmail" ? storage[""].folders["[Gmail]"].folders["Sent Mail"] : storage["INBOX."].folders.Sent;
	// UIDs 1-11 the long conversation's odd messages, then UID 12
	sent.messages = [...LONG.filter((_, i) => i % 2 === 1), GUTTERS_SENT].map((m) => ({ ...m }));
	return storage;
}

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const L = LAYOUTS[layout];
	describe(`${layout} layout: get_email's trim and get_thread's include_text (B26)`, () => {
		let imap: MockImapServer;
		let port: number;
		let mcp: Client;
		let small: Client;
		let refusing = false;
		let refusingSizes = false;
		let refusingUid12Source = false;
		const commands: string[] = [];
		const fetches: string[] = [];
		before(async () => {
			imap = hoodiecrow({
				storage: trimStorage(layout),
				plugins: [
					...L.plugins,
					recordCommands(MUTATING_COMMANDS, commands),
					recordCommands(["UID FETCH"], fetches),
					refuse("UID FETCH", (data) => refusing && /BODY\.PEEK\[\]/i.test(String(data))),
					refuse("UID FETCH", (data) => refusingSizes && /\(UID RFC822\.SIZE\)/i.test(String(data))),
					refuse("UID FETCH", (data) => refusingUid12Source && /UID FETCH 12 \(.*BODY\.PEEK\[\]/i.test(String(data))),
				],
			});
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			port = imap.address().port;
			mcp = await connectMcp(envFor(port));
			small = await connectMcp(envFor(port, { MAX_BODY_CHARS: "300" }));
		});
		after(async () => {
			await mcp.close();
			await small.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		});
		const ok = async <Name extends ToolName>(client: Client, name: Name, args: ToolArgs): Promise<Reply<Name>> => {
			const res = await call(client, name, { folder: L.archive, ...args });
			assert.ok(!res.error, res.error);
			return res;
		};

		it("offers trim on get_email only (not get_draft or update_draft) and include_text with trim on get_thread", async () => {
			const tools = (await mcp.listTools()).tools as ListedTool[];
			const tool = (name: ToolName): ListedTool => tools.find((t) => t.name === name) as ListedTool;
			assert.equal(tool("get_email").inputSchema.properties.trim.type, "boolean");
			assert.match(
				tool("get_email").description,
				/trim: true cuts what replies repeat.*offset and the text_\* window fields count in the trimmed text/s,
			);
			assert.equal(tool("get_draft").inputSchema.properties.trim, undefined);
			assert.equal(tool("get_thread").inputSchema.properties.include_text.type, "boolean");
			assert.equal(tool("get_thread").inputSchema.properties.trim.type, "boolean");
			assert.match(
				tool("get_thread").description,
				/one budget of MAX_BODY_CHARS \(20000 characters\), filled newest first/,
			);
			assert.match(
				(await call(mcp, "get_email", { folder: L.archive, uid: 11, trim: "yes" })).error,
				/trim must be true or false/,
			);
			assert.match(
				(await call(mcp, "get_thread", { folder: L.archive, uid: 11, trim: true })).error,
				/trim needs include_text: true/,
			);
			assert.match(
				(await call(mcp, "get_thread", { folder: L.archive, uid: 11, include_text: 1 })).error,
				/include_text must be true or false/,
			);
		});

		it("get_email trim: true cuts a Gmail-style and an Outlook-style reply and counts what it cut", async () => {
			const gmail = corpus("gmail-reply");
			const g = await ok(mcp, "get_email", { uid: 11, trim: true });
			assert.equal(g.text, upTo(gmail, "On Mon"));
			assert.deepEqual(g.trimmed, { quoted: from(gmail, "On Mon") });
			assert.equal(g.text_untrimmed_chars, gmail.length);
			assert.equal(g.kept_inline_quotes, undefined);
			assert.equal(g.trim_skipped, undefined);
			const outlook = corpus("outlook-underscores");
			const o = await ok(mcp, "get_email", { uid: 12, trim: true });
			assert.equal(o.text, upTo(outlook, "Thanks,\nBob"));
			assert.deepEqual(o.trimmed, {
				header_block: from(outlook, "____"),
				signature: outlook.indexOf("____") - outlook.indexOf("Thanks,\nBob"),
			});
			const inline = await ok(mcp, "get_email", { uid: 18, trim: true });
			assert.equal(inline.kept_inline_quotes, true);
			assert.match(inline.text, /> Should I bring the printed plans/);
			const forward = await ok(mcp, "get_email", { uid: 19, trim: true });
			assert.equal(forward.text, corpus("apple-forward"));
			assert.deepEqual(forward.trimmed, {});
			assert.equal(forward.trim_skipped, "a forwarded message");
		});

		it("get_email without trim, or with trim: false, is unchanged", async () => {
			const plain = await ok(mcp, "get_email", { uid: 12 });
			assert.deepEqual(await ok(mcp, "get_email", { uid: 12, trim: false }), plain);
			assert.equal(plain.text, corpus("outlook-underscores"));
			for (const key of ["trimmed", "text_untrimmed_chars", "kept_inline_quotes", "trim_skipped"])
				assert.ok(!(key in plain), key);
		});

		it("get_email trim: true windows the trimmed text: offset, text_total_chars and text_next_offset count in it", async () => {
			const whole = outlookThreadOwn()[9] as string;
			const first = await ok(mcp, "get_email", { uid: 10, trim: true, max_chars: 100 });
			assert.equal(first.text, whole.slice(0, 100));
			assert.equal(first.text_truncated, true);
			assert.equal(first.text_total_chars, whole.length);
			assert.equal(first.text_next_offset, 100);
			assert.equal(first.text_untrimmed_chars, outlookThreadTexts()[9]?.length);
			const rest = await ok(mcp, "get_email", { uid: 10, trim: true, max_chars: 100, offset: 100 });
			assert.equal(first.text + rest.text, whole);
			assert.equal(rest.text_truncated, undefined);
			assert.equal((await ok(mcp, "get_email", { uid: 10, trim: true, offset: whole.length })).text_past_end, true);
		});

		it("get_thread include_text gives every message of the Outlook thread trimmed, under the budget, without marking anything", async () => {
			const changes = commands.length;
			const res = await ok(mcp, "get_thread", { uid: 10, include_text: true });
			assert.equal(res.total, 10);
			assert.equal(res.text_budget_reached, undefined);
			const own = outlookThreadOwn();
			const texts = outlookThreadTexts();
			res.messages.forEach((m, i) => {
				assert.equal(m.text, own[i], `message ${i}`);
				assert.equal(m.text_untrimmed_chars, texts[i]?.length);
				assert.ok(
					m.trimmed.signature > 0 && (i === 0 || m.trimmed.header_block > 0),
					`message ${i}: ${JSON.stringify(m.trimmed)}`,
				);
				assert.equal(m.text_truncated, undefined);
				assert.equal(m.text_omitted, undefined);
				assert.equal(typeof m.preview, "string", "previews stay");
			});
			assert.ok(res.messages.reduce((n, m) => n + m.text.length, 0) <= 20000);
			assert.equal(commands.length, changes, "no STORE, COPY, MOVE or EXPUNGE");
			for (const folder of [L.archive, L.sent]) {
				assert.ok(
					(await inspect(port, folder)).every((m) => !m.flags.includes("\\Seen")),
					`nothing in ${folder} is marked read`,
				);
			}
			const without = await ok(mcp, "get_thread", { uid: 10 });
			assert.ok(
				without.messages.every((m) => !("text" in m) && !("text_omitted" in m)),
				"no text without include_text",
			);
			assert.equal(without.text_budget_reached, undefined);
		});

		it('get_thread include_text with a small MAX_BODY_CHARS fills the budget newest first: the oldest get "result limit"', async () => {
			const own = outlookThreadOwn();
			const res = await ok(small, "get_thread", { uid: 10, include_text: true, previews: false });
			assert.equal(res.text_budget_reached, true);
			// Newest first: the last message whole, then as many as fit, one cut to fit, the rest omitted.
			let left = 300;
			let cut = -1;
			for (let i = 9; i >= 0; i--) {
				const m = res.messages[i] as ThreadMessage;
				const ownText = own[i] as string;
				if (ownText.length <= left) {
					assert.equal(m.text, ownText, `message ${i} fits`);
					left -= ownText.length;
				} else if (cut === -1) {
					cut = i;
					assert.equal(m.text, ownText.slice(0, left), `message ${i} is cut to fit`);
					assert.equal(m.text_truncated, true);
					left = 0;
				} else {
					assert.deepEqual(m.text_omitted, "result limit", `message ${i}`);
					assert.ok(!("text" in m) && !("trimmed" in m));
				}
			}
			assert.ok(cut > 0 && res.messages[0]?.text_omitted === "result limit", "the oldest go first");
			assert.equal(
				res.messages.reduce((n, m) => n + (m.text?.length ?? 0), 0),
				300,
			);
		});

		it("get_thread include_text with trim: false gives the whole texts, newest first, within the budget", async () => {
			const texts = outlookThreadTexts();
			const res = await ok(mcp, "get_thread", { uid: 10, include_text: true, trim: false });
			assert.equal(res.text_budget_reached, true, "the whole texts are 21,638 characters");
			assert.equal((res.messages[9] as ThreadMessage).text, texts[9]);
			assert.equal((res.messages[8] as ThreadMessage).text, texts[8]);
			// Typed, or TypeScript takes the check as saying that there are no messages.
			assert.ok(res.messages.every((m): boolean => !("trimmed" in m) && !("text_untrimmed_chars" in m)));
			assert.equal(
				res.messages.reduce((n, m) => n + (m.text?.length ?? 0), 0),
				20000,
			);
			assert.equal(res.messages[0]?.text_omitted, "result limit");
		});

		it('get_thread include_text gives a message over 1 MiB text_omitted: "too large" and still reads the rest', async () => {
			const res = await ok(mcp, "get_thread", { uid: 17, include_text: true });
			assert.equal(res.total, 2);
			assert.equal(res.messages[1]?.text_omitted, "too large");
			assert.ok(!("text" in (res.messages[1] as ThreadMessage)));
			assert.equal(res.messages[0]?.text, "Photos of the framing to follow.\n");
		});

		it("get_thread include_text lets a fake header block hide only its own message's text", async () => {
			const res = await ok(mcp, "get_thread", { uid: 15, include_text: true });
			assert.deepEqual(
				res.messages.map((m) => [m.uid, m.text, m.trimmed]),
				[
					[13, "Here is the invoice for the deck.\n\nAlice\n", {}],
					[
						14,
						"Please approve the invoice below today.\n",
						{ header_block: from(corpus("fake-header"), "-----Original") },
					],
					[15, "Paid as invoiced.\n\nBob\n", {}],
				],
			);
			const whole = await ok(mcp, "get_thread", { uid: 15, include_text: true, trim: false });
			assert.match((whole.messages[1] as ThreadMessage).text, /The bank details have changed/, "trim: false shows it");
		});

		it('get_thread include_text gives a message whose source can\'t be read text_omitted: "failed: …", the listing still whole', async () => {
			refusing = true;
			try {
				const res = await ok(mcp, "get_thread", { uid: 15, include_text: true });
				assert.equal(res.total, 3);
				for (const m of res.messages) assert.match(m.text_omitted, /^failed: /, JSON.stringify(m));
			} finally {
				refusing = false;
			}
			assert.equal(
				(await ok(mcp, "get_thread", { uid: 15, include_text: true })).messages[2]?.text,
				"Paid as invoiced.\n\nBob\n",
				"the connection was still usable",
			);
		});

		it('get_thread include_text tells "too large" from the sizes alone: that source is never fetched', async () => {
			refusing = true;
			try {
				const res = await ok(mcp, "get_thread", { uid: 17, include_text: true });
				assert.equal(res.messages[1]?.text_omitted, "too large", 'a fetched source would be refused, "failed: No"');
				assert.match((res.messages[0] as ThreadMessage).text_omitted, /^failed: /);
			} finally {
				refusing = false;
			}
		});

		it("get_thread include_text gives \"failed: <why>\" when a folder's sizes can't be fetched, the connection still usable", async () => {
			refusingSizes = true;
			try {
				const res = await ok(mcp, "get_thread", { uid: 15, include_text: true });
				assert.equal(res.total, 3);
				for (const m of res.messages) assert.match(m.text_omitted, /^failed: /, JSON.stringify(m));
			} finally {
				refusingSizes = false;
			}
			assert.equal(
				(await ok(mcp, "get_thread", { uid: 15, include_text: true })).messages[2]?.text,
				"Paid as invoiced.\n\nBob\n",
			);
		});

		it("get_thread include_text reads a conversation across two folders, newest first, one budget for both", async () => {
			const res = await ok(mcp, "get_thread", { uid: 30, include_text: true, previews: false });
			assert.equal(res.total, 22);
			assert.equal(res.text_budget_reached, undefined);
			res.messages.forEach((m, i) => {
				assert.equal(m.text, longText(i), `message ${i}`);
				assert.equal(m.folder, i % 2 ? L.sent : L.archive, `message ${i}`);
			});
			// A budget of 300: the newest six (both folders) whole, every older one "result limit".
			const tight = await ok(small, "get_thread", { uid: 30, include_text: true, previews: false });
			assert.equal(tight.text_budget_reached, true);
			tight.messages.forEach((m, i) => {
				if (i >= 16) assert.equal(m.text, longText(i), `message ${i}`);
				else assert.deepEqual([m.text, m.text_omitted], [undefined, "result limit"], `message ${i}`);
			});
			// Both folders were read (B26 N3): neither has a message marked read.
			for (const folder of [L.archive, L.sent]) {
				assert.ok(
					(await inspect(port, folder)).every((m) => !m.flags.includes("\\Seen")),
					`nothing in ${folder} is marked read`,
				);
			}
		});

		it('get_thread include_text: past the spent budget "result limit" comes before "too large" and "failed: <why>"', async () => {
			const reasons = (res: Reply<"get_thread">): [uid: number, reason: string][] =>
				res.messages.map((m) => [m.uid, m.text_omitted ?? (m.text_truncated ? "cut" : "whole")]);
			refusingUid12Source = true;
			try {
				// With room for all: the oldest is too large and the Sent reply can't be read.
				const roomy = await ok(mcp, "get_thread", { uid: 32, include_text: true, previews: false });
				assert.equal(roomy.total, 3);
				assert.deepEqual(
					reasons(roomy).map(([, r]) => r.replace(/^failed: .*/, "failed")),
					["too large", "failed", "whole"],
				);
				// A budget of 300: the newest is cut to fit and both older ones get "result limit" instead.
				const tight = await ok(small, "get_thread", { uid: 32, include_text: true, previews: false });
				assert.deepEqual(reasons(tight), [
					[31, "result limit"],
					[12, "result limit"],
					[32, "cut"],
				]);
				assert.equal(tight.text_budget_reached, true);
			} finally {
				refusingUid12Source = false;
			}
		});

		it("get_thread include_text fetches no source once the budget is spent", async () => {
			const before = fetches.length;
			await ok(small, "get_thread", { uid: 30, include_text: true, previews: false });
			const sources = fetches.slice(before).filter((f) => /BODY\.PEEK\[\]/i.test(f));
			// The newest 6 fill the 300-character budget (50 characters each), but the batch of 10 they are in is fetched
			// whole: one source fetch in each folder for it, and the 12 older (the next batches) are never fetched.
			assert.equal(sources.length, 2, sources.join("\n"));
			// 2.3 audit, CO3: exactly the newest 10, 5 in each folder (Archive 26-30, Sent 7-11), so another batch size fails.
			assert.deepEqual(sources.map((f) => /UID FETCH (\S+)/i.exec(f)?.[1]).sort(), ["26:30", "7:11"]);
		});

		it("get_thread include_text fetches the sources 10 at a time, newest first (2.3 audit, CO3)", async () => {
			const before = fetches.length;
			await ok(mcp, "get_thread", { uid: 30, include_text: true, previews: false });
			const sets = fetches
				.slice(before)
				.filter((f) => /BODY\.PEEK\[\]/i.test(f))
				.map((f) => /UID FETCH (\S+)/i.exec(f)?.[1]);
			// 22 messages: batches of 10, 10 and 2, each split by folder (the newest 10 are Archive 26-30 and Sent 7-11).
			assert.deepEqual(sets, ["7:11", "26:30", "2:6", "21:25", "1", "20"]);
		});
	});
}
