// The read group: list_emails and search_emails (filters, all_folders, previews), get_email's bounded reads.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { TextContent } from "@modelcontextprotocol/sdk/types.js";
import type { ListResponse } from "imapflow";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import { resolveSpecialFolder, searchUids } from "../src/lib/imapClient.ts";
import { createServer } from "../src/lib/server.ts";
import type { AccountConfig, ToolArgs, ToolName } from "../src/types/index.ts";
import type {
	CommandHandler,
	ImapItem,
	MockFolder,
	MockImapServer,
	MockMessage,
	MockPlugin,
	MockStorage,
	StoredMessage,
} from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, type Reply } from "./support/mcp.ts";
import {
	appendRaw,
	hoodiecrow,
	inspect,
	type InspectedMessage,
	type LayoutFolder,
	type LayoutName,
	LAYOUTS,
	type LayoutStorage,
	mime,
	recordCommands,
	refuse,
	startImap,
} from "./support/mocks.ts";

/** A folder of the storage that has only messages. */
type Messages = { messages: MockMessage[] };

/** search_emails' result. */
type Found = Reply<"search_emails">;

/** The limits a test lowers on a server's config. */
type Limits = Pick<AccountConfig, "attachmentScanLimit" | "dateFetchLimit" | "sortMessageLimit">;

/** onFetch's options: a list that gets each command, and a change to the items it asks for. */
type FetchOptions = { seen?: string[]; items?: (list: ImapItem[]) => ImapItem[] };

const LONG_WORDS = "lorem ".repeat(2000);

/** INBOX for the B6 tests, by UID: the step-0 attachment cases (1-5), then the preview and search cases (6-11). */
function b6Inbox(): Messages {
	const day = (d: number): Date => new Date(`2026-03-${String(d).padStart(2, "0")}T12:00:00Z`);
	const head = (n: number, extra = ""): string =>
		`From: s${n}@example.com\r\nTo: me@example.com\r\nSubject: b6 message ${n}${extra}\r\nMessage-ID: <b6-${n}@example.com>\r\n`;
	const raws = [
		head(1) +
			mime("mixed", [
				"Content-Type: text/plain; charset=utf-8\r\n\r\nSee the attached file",
				'Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==',
			]),
		head(2) +
			mime("related", [
				'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Logo below <img src="cid:img1"></p>',
				'Content-Type: image/png\r\nContent-ID: <img1>\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K',
			]),
		head(3) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nInline photo",
				'Content-Type: image/jpeg\r\nContent-Disposition: inline; filename="x.jpg"\r\nContent-Transfer-Encoding: base64\r\n\r\n/9j/',
			]),
		head(4) +
			mime("mixed", ["Content-Type: text/plain\r\n\r\nThe numbers", "Content-Type: text/csv\r\n\r\na,b\r\n1,2"]),
		head(5) +
			mime("mixed", [
				"Content-Type: text/plain\r\n\r\nName only",
				"Content-Type: application/pdf; name=x.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==",
			]),
		head(6) +
			"MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9   =E2=82=AC  soft=\r\nbreak\r\n\r\nnext line\r\n",
		head(7) +
			`MIME-Version: 1.0\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from("Olé señor, café", "latin1").toString("base64")}\r\n`,
		head(8) +
			"MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><head><title>T</title><style>p { color: red }</style></head><body><!-- hidden --><p>Hello&nbsp;<b>bold</b> &amp; world &#8364;</p><script>steal()</script></body></html>",
		head(9) + `\r\n${LONG_WORDS}quokka\r\n`,
		head(10, " zebra") + "\r\nneedle in the body\r\n",
		head(11) +
			mime("alternative", [
				"Content-Type: text/plain\r\n\r\nPlain part wins",
				"Content-Type: text/html\r\n\r\n<p>HTML part</p>",
			]),
	];
	return {
		messages: raws.map((raw, i) => ({ raw, flags: i + 1 === 10 ? ["\\Flagged"] : [], internaldate: day(i + 1) })),
	};
}

/** Another folder's messages: a needle newer than INBOX's, one with an attachment, and INBOX 11 again (same Message-ID). */
const b6Archive = (): Messages => ({
	messages: [
		{
			raw: "Subject: archived needle\r\nMessage-ID: <b6-arch@example.com>\r\n\r\nneedle archived",
			internaldate: new Date("2026-03-20T12:00:00Z"),
		},
		{
			raw:
				"Subject: archived file\r\nMessage-ID: <b6-file@example.com>\r\n" +
				mime("mixed", ["Content-Type: text/plain\r\n\r\nfile", "Content-Type: application/zip; name=z.zip\r\n\r\nPK"]),
			internaldate: new Date("2026-02-01T12:00:00Z"),
		},
		// INBOX 11's From, To and Subject (it has no Date), so the same message as far as all_folders compares (B20)
		{
			raw: "From: s11@example.com\r\nTo: me@example.com\r\nSubject: b6 message 11\r\nMessage-ID: <b6-11@example.com>\r\n\r\nPlain part wins",
			internaldate: new Date("2026-03-11T12:00:00Z"),
		},
	],
});

const needle = (where: string): Messages => ({
	messages: [
		{
			raw: `Subject: ${where} needle\r\nMessage-ID: <b6-${where}@example.com>\r\n\r\nneedle in ${where}`,
			internaldate: new Date("2026-03-25T12:00:00Z"),
		},
	],
});

const b6Draft = (): Messages => ({
	messages: [
		{
			raw:
				"Subject: draft with file\r\nMessage-ID: <b6-draft@example.com>\r\n" +
				mime("mixed", [
					"Content-Type: text/plain\r\n\r\nDraft text here",
					"Content-Type: application/pdf; name=d.pdf\r\n\r\nx",
				]),
			flags: ["\\Draft", "\\Seen"],
			internaldate: new Date("2026-01-01T12:00:00Z"),
		},
	],
});

const B6_STORAGE: Record<LayoutName, () => MockStorage> = {
	gmail: () => ({
		INBOX: b6Inbox(),
		"": {
			separator: "/",
			folders: {
				"[Gmail]": {
					flags: ["\\Noselect"],
					folders: {
						Drafts: { "special-use": "\\Drafts", ...b6Draft() },
						Trash: { "special-use": "\\Trash", ...needle("trash") },
						Spam: { "special-use": "\\Junk", ...needle("junk") },
					},
				},
				Archive: b6Archive(),
			},
		},
	}),
	plain: () => ({
		INBOX: b6Inbox(),
		"INBOX.": {
			separator: ".",
			folders: { Drafts: b6Draft(), Trash: needle("trash"), Junk: needle("junk"), Archive: b6Archive() },
		},
	}),
};

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const archive = layout === "gmail" ? "Archive" : "INBOX.Archive";
	const drafts = LAYOUTS[layout].drafts;

	describe(`${layout} layout: listing and search (B6)`, () => {
		let imap: MockImapServer;
		let port: number;
		let mcp: Client;
		const fetches: string[] = [];
		const recordFetches = (server: MockImapServer): void => {
			const original = server.getCommandHandler("UID FETCH") as CommandHandler;
			server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
				fetches.push(String(data));
				return original(connection, parsed, data, callback);
			});
		};
		before(async () => {
			imap = hoodiecrow({ storage: B6_STORAGE[layout](), plugins: [...LAYOUTS[layout].plugins, recordFetches] });
			await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
			port = imap.address().port;
			mcp = await connectMcp(envFor(port));
		});
		after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		});
		const byUid = (res: Reply<"list_emails">): Record<number, Reply<"list_emails">["messages"][number]> =>
			Object.fromEntries(res.messages.map((m) => [m.uid, m]));

		it("lists seen, flagged and previews: quoted-printable UTF-8, base64 ISO-8859-1, HTML-only", async () => {
			const res = await call(mcp, "list_emails", { limit: 100 });
			assert.ok(!res.error, res.error);
			const m = byUid(res);
			assert.equal(m[6]?.preview, "Café € softbreak next line");
			assert.equal(m[7]?.preview, "Olé señor, café");
			assert.equal(m[8]?.preview, "Hello bold & world €", "tags, head, comments and script are gone");
			assert.equal(m[11]?.preview, "Plain part wins", "the text/plain part, not the HTML");
			assert.equal(m[2]?.preview, "Logo below", "HTML inside multipart/related");
			assert.equal(m[9]?.preview, LONG_WORDS.trim().slice(0, 160), "at most 160 characters");
			assert.equal(m[10]?.flagged, true);
			assert.equal(m[10]?.seen, false);
			assert.equal(m[1]?.flagged, false);
			assert.deepEqual(m[10]?.flags, ["\\Flagged"], "flags stay");
		});

		it("reads previews with BODY.PEEK, at most 4 KB per message, and does not set \\Seen", async () => {
			fetches.length = 0;
			await call(mcp, "list_emails", { limit: 100 });
			const content = fetches.filter((d) => /BODY(\.PEEK(?!\[HEADER\.FIELDS))?\[/i.test(d));
			assert.ok(content.length > 0, "previews were fetched");
			for (const d of content) {
				assert.match(d, /BODY\.PEEK\[[\d.]+\]<0\.4096>/i, `a peek of at most 4096 bytes: ${d}`);
				assert.doesNotMatch(d, /BODY\[|BODY\.PEEK\[\]|BODY\.PEEK\[TEXT\]/i, `no whole-message or unpeeked fetch: ${d}`);
			}
			assert.ok(
				(await inspect(port, "INBOX")).every((msg) => !msg.flags.includes("\\Seen")),
				"nothing marked read",
			);
		});

		it("previews: false omits previews and fetches no content", async () => {
			fetches.length = 0;
			const res = await call(mcp, "list_emails", { previews: false });
			assert.ok(res.messages.length > 0);
			assert.ok(res.messages.every((msg) => typeof msg.has_attachments === "boolean" && !("preview" in msg)));
			assert.equal(fetches.filter((d) => /BODY(\.PEEK(?!\[HEADER\.FIELDS))?\[/i.test(d)).length, 0);
			assert.match((await call(mcp, "list_emails", { previews: "no" })).error, /previews must be true or false/);
			for (const [tool, args] of [
				["search_emails", { all_folders: true, limit: 100 }],
				["search_emails", { subject: "b6" }],
				["list_drafts", {}],
			] as const) {
				fetches.length = 0;
				const off = await call(mcp, tool, { ...args, previews: false });
				assert.ok(off.messages.length > 0, tool);
				assert.ok(
					off.messages.every((msg): boolean => !("preview" in msg)),
					`${tool} ${JSON.stringify(args)}: no preview`,
				);
				assert.equal(
					fetches.filter((d) => /BODY(\.PEEK(?!\[HEADER\.FIELDS))?\[/i.test(d)).length,
					0,
					`${tool} ${JSON.stringify(args)}: no content fetched`,
				);
			}
		});

		it("applies the attachment rule to each step-0 case", async () => {
			const m = byUid(await call(mcp, "list_emails", { limit: 100 }));
			const got = Object.fromEntries([1, 2, 3, 4, 5, 6, 8, 11].map((uid) => [uid, m[uid]?.has_attachments]));
			// 1 disposition attachment, 2 embedded image only, 3 inline with a filename, 4 text/csv after the body,
			// 5 a Content-Type name only; 6, 8 and 11 have only body text.
			assert.deepEqual(got, { 1: true, 2: false, 3: true, 4: true, 5: true, 6: false, 8: false, 11: false });
		});

		it("get_email marks the embedded image and indexes attachments", async () => {
			const related = await call(mcp, "get_email", { uid: 2 });
			assert.deepEqual(related.attachments, [
				{ index: 0, filename: "logo.png", content_type: "image/png", size: 6, disposition: "inline", embedded: true },
			]);
			const pdf = await call(mcp, "get_email", { uid: 1 });
			assert.deepEqual(pdf.attachments, [
				{ index: 0, filename: "a.pdf", content_type: "application/pdf", size: 4, disposition: "attachment" },
			]);
			const csv = await call(mcp, "get_email", { uid: 4 });
			assert.equal(csv.attachments.length, 1);
			assert.equal(csv.attachments[0]?.content_type, "text/csv");
			assert.equal(csv.text.trim(), "The numbers", "the csv is not the body");
			assert.equal((await call(mcp, "get_email", { uid: 5 })).attachments[0]?.filename, "x.pdf");
			// Typed as if `embedded` were always true; a cast and not `?.`, so that a missing attachment still fails.
			const photo = (await call(mcp, "get_email", { uid: 3 })).attachments[0] as object as { embedded?: boolean };
			assert.equal(photo.embedded, undefined, "inline, but not embedded");
		});

		it("list_drafts carries the same fields", async () => {
			const res = await call(mcp, "list_drafts");
			assert.equal(res.messages.length, 1);
			assert.equal(res.messages[0]?.has_attachments, true);
			assert.equal(res.messages[0]?.preview, "Draft text here");
			assert.equal(res.messages[0]?.seen, true);
			const draft = await call(mcp, "get_draft", { uid: res.messages[0]?.uid });
			assert.deepEqual(
				draft.attachments,
				[{ index: 0, filename: "d.pdf", content_type: "application/pdf", size: 1 }],
				"get_draft uses the same rule",
			);
		});

		it("a one-folder listing or search names its folder", async () => {
			assert.equal((await call(mcp, "list_emails", { previews: false })).folder, "INBOX");
			assert.equal(
				(await call(mcp, "search_emails", { folder: archive, text: "needle", previews: false })).folder,
				archive,
			);
		});

		it("search_emails: flagged and text", async () => {
			assert.deepEqual(
				(await call(mcp, "search_emails", { flagged: true })).messages.map((m) => m.uid),
				[10],
			);
			const unflagged = (await call(mcp, "search_emails", { flagged: false, limit: 100 })).messages.map((m) => m.uid);
			assert.equal(unflagged.length, 10);
			assert.ok(!unflagged.includes(10));
			assert.deepEqual(
				(await call(mcp, "search_emails", { text: "zebra" })).messages.map((m) => m.uid),
				[10],
				"a header",
			);
			assert.deepEqual(
				(await call(mcp, "search_emails", { text: "quokka" })).messages.map((m) => m.uid),
				[9],
				"the body",
			);
			assert.match((await call(mcp, "search_emails", { flagged: "yes" })).error, /flagged must be true or false/);
			assert.match((await call(mcp, "search_emails", { text: "a\r\nb" })).error, /text must be one line/);
			assert.match((await call(mcp, "search_emails", { text: 7 })).error, /text must be text/);
			assert.match((await call(mcp, "search_emails", { subject: "x".repeat(1001) })).error, /at most 1000 characters/);
			// Characters are code points, as the schema's maxLength counts them: 1,000 emoji are 2,000 UTF-16 units.
			const emoji = await call(mcp, "search_emails", { subject: "\u{1F600}".repeat(1000) });
			assert.ok(!emoji.error, emoji.error);
			assert.deepEqual(emoji.messages, []);
			assert.match(
				(await call(mcp, "search_emails", { subject: "\u{1F600}".repeat(1001) })).error,
				/at most 1000 characters/,
			);
			const blank = await call(mcp, "search_emails", { subject: "   ", limit: 100, previews: false });
			assert.equal(blank.total_matches, 11, "a blank criterion is not given");
		});

		it("search_emails: has_attachment checks the newest matches by structure", async () => {
			const yes = await call(mcp, "search_emails", { has_attachment: true });
			assert.deepEqual(
				yes.messages.map((m) => m.uid),
				[5, 4, 3, 1],
			);
			assert.equal(yes.scanned, 11);
			assert.equal(yes.scan_limit_reached, undefined);
			assert.equal(yes.total_matches, undefined, "only the scanned messages are known");
			assert.equal(yes.structure_unavailable, undefined, "the server gave every structure");
			const two = await call(mcp, "search_emails", { has_attachment: true, limit: 2 });
			assert.deepEqual(
				two.messages.map((m) => m.uid),
				[5, 4],
			);
			const no = await call(mcp, "search_emails", { has_attachment: false, limit: 100 });
			assert.deepEqual(
				no.messages.map((m) => m.uid),
				[11, 10, 9, 8, 7, 6, 2],
			);
			const combined = await call(mcp, "search_emails", { has_attachment: true, text: "attached" });
			assert.deepEqual(
				combined.messages.map((m) => m.uid),
				[1],
			);
			assert.equal(combined.scanned, 1, "only the SEARCH matches are checked");
		});

		it("search_emails: has_attachment stops at the scan cap and says so", async () => {
			const server = createServer({ ...(loadConfig(envFor(port)) as AccountConfig), attachmentScanLimit: 3 });
			const capped = new Client({ name: "test", version: "1.0.0" });
			const [a, b] = InMemoryTransport.createLinkedPair();
			await Promise.all([server.connect(a), capped.connect(b)]);
			try {
				const res = await call(capped, "search_emails", { has_attachment: true });
				assert.deepEqual(res.messages, [], "UIDs 11, 10 and 9 have none");
				assert.equal(res.scanned, 3);
				assert.equal(res.scan_limit_reached, true);
				assert.equal(res.structure_unavailable, undefined, "the server gave every structure");
				const found = await call(capped, "search_emails", { has_attachment: false, limit: 2 });
				assert.deepEqual(
					found.messages.map((m) => m.uid),
					[11, 10],
				);
				assert.equal(found.scan_limit_reached, undefined, "limit was reached first");
				const every = await call(capped, "search_emails", { has_attachment: true, all_folders: true });
				assert.equal(every.scanned, 3, "one cap for the whole call, not one per folder");
				assert.equal(every.scan_limit_reached, true);
				assert.deepEqual(every.messages, []);
				assert.deepEqual(every.folders_searched, ["INBOX"], "only the folder the budget reached");
				assert.ok(
					every.folders_not_scanned.includes(archive) && every.folders_not_scanned.includes(drafts),
					every.folders_not_scanned.join(", "),
				);
			} finally {
				await capped.close();
			}
		});

		// 2.2 sweep (B12's leftover finding 8): a budget that isn't a whole number was NaN, and the scan never ended.
		it(
			"search_emails: an attachmentScanLimit that is not a whole number of at least 0 is refused, not scanned forever",
			{ timeout: 20000 },
			async () => {
				for (const bad of [Number.NaN, "three", 2.5, -1]) {
					// A wrong limit on purpose, whatever its type.
					const attachmentScanLimit = bad as number;
					const server = createServer({ ...(loadConfig(envFor(port)) as AccountConfig), attachmentScanLimit });
					const odd = new Client({ name: "test", version: "1.0.0" });
					const [a, b] = InMemoryTransport.createLinkedPair();
					await Promise.all([server.connect(a), odd.connect(b)]);
					try {
						const res = await call(odd, "search_emails", { has_attachment: true });
						assert.match(
							res.error ?? "",
							/attachmentScanLimit must be a whole number of at least 0/,
							`${bad}: ${JSON.stringify(res)}`,
						);
					} finally {
						await odd.close();
					}
				}
			},
		);

		it("search_emails: a folder whose matches use up the scan cap exactly leaves the next folders not scanned, and says so", async () => {
			// INBOX has 11 matches: a cap of 11 is spent with nothing left over, so the check stops between folders.
			const server = createServer({ ...(loadConfig(envFor(port)) as AccountConfig), attachmentScanLimit: 11 });
			const exact = new Client({ name: "test", version: "1.0.0" });
			const [a, b] = InMemoryTransport.createLinkedPair();
			await Promise.all([server.connect(a), exact.connect(b)]);
			try {
				const inbox = await call(exact, "search_emails", { has_attachment: true });
				assert.deepEqual(
					[inbox.scanned, inbox.scan_limit_reached],
					[11, undefined],
					"one folder: every match was checked",
				);
				const every = await call(exact, "search_emails", { has_attachment: true, all_folders: true });
				assert.equal(every.scanned, 11);
				assert.equal(every.scan_limit_reached, true, "the folders after INBOX were never checked");
				assert.deepEqual(every.folders_searched, ["INBOX"]);
				assert.ok(every.folders_not_scanned.includes(archive), JSON.stringify(every.folders_not_scanned));
				assert.deepEqual(
					every.messages.map((m) => m.uid),
					[5, 4, 3, 1],
				);
			} finally {
				await exact.close();
			}
		});

		it("search_emails: all_folders skips Trash and Junk and merges newest first by date", async () => {
			const res = await call(mcp, "search_emails", { all_folders: true, text: "needle", folder: "Nowhere" });
			assert.ok(!res.error, res.error);
			assert.deepEqual(
				res.messages.map((m) => [m.folder, m.subject]),
				[
					[archive, "archived needle"],
					["INBOX", "b6 message 10 zebra"],
				],
				"Archive (20 March) before INBOX (10 March); Trash and Junk left out",
			);
			assert.equal(res.folders_searched[0], "INBOX");
			assert.ok(res.folders_searched.includes(archive));
			assert.ok(
				res.folders_searched.every((f) => !/trash|junk|spam|^\[Gmail\]$/i.test(f)),
				res.folders_searched.join(", "),
			);
			assert.equal(res.total_matches, 2);
			assert.equal(res.messages[0]?.preview, "needle archived");
			const merged = await call(mcp, "search_emails", { all_folders: true, limit: 3, previews: false });
			assert.deepEqual(
				merged.messages.map((m) => [m.folder, m.uid]),
				[
					[archive, 1],
					["INBOX", 11],
					["INBOX", 10],
				],
				"limit applies to the merged list; INBOX 11 is listed once, from INBOX",
			);
			assert.equal(merged.duplicates_skipped, 1);
			const files = await call(mcp, "search_emails", { all_folders: true, has_attachment: true, limit: 100 });
			assert.deepEqual(
				files.messages.map((m) => [m.folder, m.uid]),
				[
					["INBOX", 5],
					["INBOX", 4],
					["INBOX", 3],
					["INBOX", 1],
					[archive, 2],
					[drafts, 1],
				],
				"Drafts is searched too",
			);
			assert.equal(files.scanned, 15, "INBOX 11, Archive 3 and Drafts 1");
			assert.equal(files.structure_unavailable, undefined, "the server gave every structure");
			assert.ok(
				(await inspect(port, archive)).every((msg) => !msg.flags.includes("\\Seen")),
				"nothing marked read",
			);
		});
	});
}

// B12 (CO5): all_folders takes each folder's newest by arrival date, not by UID. INBOX's UID 2 is old mail moved in
// after UID 1 (a higher UID, an older INTERNALDATE); Archive holds one message between the two.
const co5Message = (subject: string, date: string): MockMessage => ({
	raw: `From: co5@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject.replace(/\W/g, "-")}@example.com>\r\n\r\n${subject}\r\n`,
	internaldate: new Date(date),
});

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	for (const sort of [false, true]) {
		describe(`${layout} layout${sort ? " with SORT" : ""}: all_folders picks each folder's newest by date (B12, CO5)`, () => {
			const L = LAYOUTS[layout];
			let server: MockImapServer;
			let port: number;
			// Every UID SEARCH and UID SORT the server receives; while refuseSort is set, UID SORT is answered NO; while
			// sortAnswer is 'silent', its untagged SORT is left out, and while it is 'junk', a UID over 2^32 - 1, a repeat
			// of the first UID and a 0 are added to it
			const seen: string[] = [];
			let refuseSort = false;
			let sortAnswer: "silent" | "junk" | null = null;
			before(async () => {
				const storage = L.storage() as LayoutStorage;
				storage.INBOX.messages = [
					co5Message("co5 newest", "2026-03-01T12:00:00Z"),
					co5Message("co5 moved in", "2020-01-01T12:00:00Z"),
				];
				(storage[""] || storage["INBOX."]).folders.Archive = {
					messages: [co5Message("co5 archived", "2026-02-01T12:00:00Z")],
				} as LayoutFolder;
				const record = (s: MockImapServer): void => {
					for (const command of ["UID SEARCH", "UID SORT"]) {
						const original = s.getCommandHandler(command);
						if (!original) continue;
						s.setCommandHandler(command, (connection, parsed, data, callback) => {
							seen.push(String(data));
							if (refuseSort && command === "UID SORT") {
								connection.send(
									{ tag: parsed.tag, command: "NO", attributes: [{ type: "TEXT", value: "No" }] },
									command,
									parsed,
									data,
								);
								return callback();
							}
							if (sortAnswer && command === "UID SORT") {
								const send = connection.send;
								connection.send = (response, ...rest) => {
									if (response?.tag === "*" && response.command === "SORT") {
										if (sortAnswer === "silent") return undefined;
										const numbers = response.attributes as unknown[];
										const first = numbers[0];
										numbers.push(4294967296, ...(first === undefined ? [] : [first]), 0);
									}
									return send.call(connection, response, ...rest);
								};
								return original(connection, parsed, data, (...done) => {
									connection.send = send;
									return callback(...done);
								});
							}
							return original(connection, parsed, data, callback);
						});
					}
				};
				server = hoodiecrow({ storage, plugins: [...L.plugins, ...(sort ? ["SORT"] : []), record] });
				await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
				port = server.address().port;
			});
			after(async () => {
				await new Promise<void>((resolve) => server.close(resolve));
			});
			/** An MCP client with `limits` (attachmentScanLimit, dateFetchLimit, sortMessageLimit) in its config. */
			const connect = async (limits: Limits = {}): Promise<Client> => {
				const mcpServer = createServer({ ...(loadConfig(envFor(port)) as AccountConfig), ...limits });
				const client = new Client({ name: "test", version: "1.0.0" });
				const [a, b] = InMemoryTransport.createLinkedPair();
				await Promise.all([mcpServer.connect(a), client.connect(b)]);
				return client;
			};
			const subjects = (res: Found): string[][] => res.messages.map((m) => [m.folder, m.subject]);

			it("limit 1 and 2: the newest by date, though the moved-in message has the higher UID", async () => {
				const mcp = await connect();
				try {
					seen.length = 0;
					const one = await call(mcp, "search_emails", {
						all_folders: true,
						subject: "co5",
						limit: 1,
						previews: false,
					});
					assert.ok(!one.error, one.error);
					assert.deepEqual(subjects(one), [["INBOX", "co5 newest"]]);
					assert.equal(one.total_matches, 3);
					const two = await call(mcp, "search_emails", {
						all_folders: true,
						subject: "co5",
						limit: 2,
						previews: false,
					});
					assert.deepEqual(subjects(two), [
						["INBOX", "co5 newest"],
						[L.archive, "co5 archived"],
					]);
					if (sort) {
						assert.ok(
							seen.some((d) => / UID SORT \(REVERSE ARRIVAL\) UTF-8 SUBJECT "?co5"?$/i.test(d)),
							seen.join(" | "),
						);
					} else {
						assert.ok(!seen.some((d) => /SORT/i.test(d)), seen.join(" | "));
						assert.ok(
							seen.some((d) => /SINCE 30-Dec-2019/i.test(d)),
							`INBOX's candidates found from the oldest of its newest UIDs: ${seen.join(" | ")}`,
						);
					}
					const single = await call(mcp, "search_emails", { subject: "co5", limit: 1, previews: false });
					assert.deepEqual(
						[single.folder, single.messages.map((m) => m.subject)],
						["INBOX", ["co5 moved in"]],
						"one folder: newest by UID, as before",
					);
				} finally {
					await mcp.close();
				}
			});

			if (sort) {
				it("a server that refuses the SORT it offers: each folder is put in date order from its dates instead", async () => {
					const mcp = await connect();
					refuseSort = true;
					try {
						seen.length = 0;
						const one = await call(mcp, "search_emails", {
							all_folders: true,
							subject: "co5",
							limit: 1,
							previews: false,
						});
						assert.ok(!one.error, one.error);
						assert.deepEqual(subjects(one), [["INBOX", "co5 newest"]]);
						assert.equal(one.folders_failed, undefined);
						assert.ok(
							seen.some((d) => / UID SORT /.test(d)) && seen.some((d) => /SINCE 30-Dec-2019/i.test(d)),
							seen.join(" | "),
						);
					} finally {
						refuseSort = false;
						await mcp.close();
					}
				});
			}

			it("has_attachment: the scan follows the date order; without SORT the dates count against the scan budget", async () => {
				const roomy = await connect({ attachmentScanLimit: 3 });
				try {
					const res = await call(roomy, "search_emails", {
						all_folders: true,
						subject: "co5",
						has_attachment: false,
						limit: 1,
						previews: false,
					});
					assert.ok(!res.error, res.error);
					assert.deepEqual(subjects(res), [["INBOX", "co5 newest"]]);
					// Without SORT: INBOX's 2 dates and 1 structure spend the budget of 3, so Archive is not scanned
					assert.equal(res.scanned, sort ? 3 : 1);
					assert.deepEqual(res.folders_not_scanned?.includes(L.archive) ?? false, !sort);
					assert.equal(res.folders_by_uid, undefined, "every folder in date order");
				} finally {
					await roomy.close();
				}
			});

			it("has_attachment: a folder with more matches than the scan budget has left is scanned newest by UID and listed in folders_by_uid (D25)", async () => {
				const tight = await connect({ attachmentScanLimit: 1 });
				try {
					const res = await call(tight, "search_emails", {
						all_folders: true,
						subject: "co5",
						has_attachment: false,
						limit: 1,
						previews: false,
					});
					assert.ok(!res.error, res.error);
					assert.equal(res.scan_limit_reached, true);
					if (sort) {
						assert.deepEqual(subjects(res), [["INBOX", "co5 newest"]]);
						assert.equal(res.folders_by_uid, undefined);
					} else {
						// INBOX's 2 matches are more than the budget of 1: its newest by UID (the moved-in message) is scanned, as
						// in 2.1, and INBOX is flagged; the budget is then spent, so Archive is not scanned
						assert.deepEqual(subjects(res), [["INBOX", "co5 moved in"]]);
						assert.deepEqual(res.folders_by_uid, ["INBOX"]);
						assert.ok(res.folders_searched.includes("INBOX"));
						assert.ok(
							!res.folders_not_scanned.includes("INBOX") && res.folders_not_scanned.includes(L.archive),
							res.folders_not_scanned.join(", "),
						);
					}
				} finally {
					await tight.close();
				}
			});

			it("has_attachment: a folder whose matches only just fit the budget is taken by UID, never searched with nothing checked (R2.2, SE2, CO1)", async () => {
				// INBOX's 2 matches are the whole budget of 2: their dates would leave no structure to check
				const exact = await connect({ attachmentScanLimit: 2 });
				try {
					const res = await call(exact, "search_emails", {
						all_folders: true,
						subject: "co5",
						has_attachment: false,
						limit: 1,
						previews: false,
					});
					assert.ok(!res.error, res.error);
					assert.equal(res.scanned, 2);
					assert.ok(
						res.folders_not_scanned.includes(L.archive) && !res.folders_not_scanned.includes("INBOX"),
						res.folders_not_scanned.join(", "),
					);
					if (sort) {
						assert.deepEqual(subjects(res), [["INBOX", "co5 newest"]]);
						assert.equal(res.folders_by_uid, undefined);
					} else {
						assert.deepEqual(subjects(res), [["INBOX", "co5 moved in"]]);
						assert.deepEqual(res.folders_by_uid, ["INBOX"]);
					}
				} finally {
					await exact.close();
				}
			});

			it("more dates than the per-folder bound: the folder is taken newest by UID and listed in folders_by_uid (B12 review)", async () => {
				// INBOX needs 2 dates (its newest UID's, then the candidate's), over a bound of 1; with SORT no dates are fetched
				const mcp = await connect({ dateFetchLimit: 1 });
				try {
					const res = await call(mcp, "search_emails", {
						all_folders: true,
						subject: "co5",
						limit: 1,
						previews: false,
					});
					assert.ok(!res.error, res.error);
					if (sort) {
						assert.deepEqual(subjects(res), [["INBOX", "co5 newest"]]);
						assert.equal(res.folders_by_uid, undefined);
					} else {
						assert.deepEqual(
							subjects(res),
							[[L.archive, "co5 archived"]],
							"INBOX's newest by UID is the moved-in message, older than Archive's",
						);
						assert.deepEqual(res.folders_by_uid, ["INBOX"]);
						assert.equal(res.total_matches, 3);
					}
				} finally {
					await mcp.close();
				}
			});

			if (sort) {
				it("a folder over the SORT size bound is put in date order from its dates; the others still use SORT (B12 review)", async () => {
					// INBOX's 2 messages are over a bound of 1; Archive's 1 is not
					const mcp = await connect({ sortMessageLimit: 1 });
					try {
						seen.length = 0;
						const res = await call(mcp, "search_emails", {
							all_folders: true,
							subject: "co5",
							limit: 1,
							previews: false,
						});
						assert.ok(!res.error, res.error);
						assert.deepEqual(subjects(res), [["INBOX", "co5 newest"]]);
						assert.ok(
							seen.some((d) => /SINCE 30-Dec-2019/i.test(d)),
							`INBOX by its dates: ${seen.join(" | ")}`,
						);
						assert.ok(
							seen.some((d) => / UID SORT /.test(d)),
							`Archive by SORT: ${seen.join(" | ")}`,
						);
					} finally {
						await mcp.close();
					}
				});

				it("a non-ASCII criterion: UID SORT names UTF-8 once, without SEARCH's CHARSET (R2.2, CO7)", async () => {
					const mcp = await connect();
					try {
						seen.length = 0;
						const res = await call(mcp, "search_emails", {
							all_folders: true,
							subject: "caf\u00e9",
							limit: 1,
							previews: false,
						});
						assert.ok(!res.error, res.error);
						assert.deepEqual(res.messages, []);
						assert.equal(res.folders_failed, undefined);
						const sorts = seen.filter((d) => / UID SORT /.test(d));
						assert.ok(sorts.length, seen.join(" | "));
						for (const d of sorts) {
							assert.match(d, / UID SORT \(REVERSE ARRIVAL\) UTF-8 SUBJECT /, d);
							assert.doesNotMatch(d, /CHARSET/i, d);
						}
						assert.ok(!seen.some((d) => /SINCE/i.test(d)), `no fallback to the dates: ${seen.join(" | ")}`);
					} finally {
						await mcp.close();
					}
				});

				it("a SORT answer is checked as a SEARCH answer is: no answer falls back to the dates; bad and repeated UIDs are dropped (B12 review)", async () => {
					const mcp = await connect();
					try {
						sortAnswer = "silent";
						seen.length = 0;
						const silent = await call(mcp, "search_emails", {
							all_folders: true,
							subject: "co5",
							limit: 1,
							previews: false,
						});
						assert.ok(!silent.error, silent.error);
						assert.deepEqual(subjects(silent), [["INBOX", "co5 newest"]], "not every folder empty");
						assert.equal(silent.total_matches, 3);
						assert.ok(
							seen.some((d) => /SINCE 30-Dec-2019/i.test(d)),
							seen.join(" | "),
						);
						sortAnswer = "junk";
						const junk = await call(mcp, "search_emails", {
							all_folders: true,
							subject: "co5",
							limit: 2,
							previews: false,
						});
						assert.ok(!junk.error, junk.error);
						assert.deepEqual(subjects(junk), [
							["INBOX", "co5 newest"],
							[L.archive, "co5 archived"],
						]);
						assert.equal(junk.total_matches, 3, "only the real matches, each once");
						assert.equal(junk.folders_failed, undefined);
					} finally {
						sortAnswer = null;
						await mcp.close();
					}
				});
			}
		});
	}
}

// R2.2 (CO4): without SORT, the SINCE re-search starts two days before the OLDEST date of the folder's `limit` highest
// UIDs. INBOX: UID 1 from June 2025, UID 2 from January 2026, UID 3 moved in from 2020; with limit 2, both 2026's and
// 2025's must be found, which a search from the newest of those dates would miss.
describe("all_folders without SORT: candidates are searched from the oldest of the newest UIDs' dates (R2.2, CO4)", () => {
	it("limit 2 of 3 matches, the highest UID moved in from 2020: the two newest by date", async () => {
		const storage = LAYOUTS.plain.storage();
		storage.INBOX = {
			messages: [
				co5Message("co4 june", "2025-06-01T12:00:00Z"),
				co5Message("co4 january", "2026-01-01T12:00:00Z"),
				co5Message("co4 moved in", "2020-01-01T12:00:00Z"),
			],
		};
		const seen: string[] = [];
		const server = hoodiecrow({ storage, plugins: [recordCommands(["UID SEARCH"], seen)] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const client = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(client, "search_emails", { all_folders: true, subject: "co4", limit: 2, previews: false });
			assert.ok(!res.error, res.error);
			assert.deepEqual(
				res.messages.map((m) => [m.folder, m.subject]),
				[
					["INBOX", "co4 january"],
					["INBOX", "co4 june"],
				],
			);
			assert.ok(
				seen.some((d) => /SINCE 30-Dec-2019/i.test(d)),
				seen.join(" | "),
			);
		} finally {
			await client.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

// B20 (the 2.2 audit's SE1): all_folders lists each Message-ID from the copy that arrived first among those read, as
// get_thread does. Sent holds the owner's "b20 plans"; INBOX a later copy with its Message-ID, From the owner and
// another subject (a stranger's). "b20 label" is in Archive and, arriving later, in INBOX (first in folder order);
// "b20 two labels" in Archive and, later, Sent; "b20 no id" (no Message-ID) in INBOX and Archive. "c20 forged" is the
// owner's in Sent; a stranger's copy of it ("c20 forged, changed") arrived in Archive and, later, INBOX, and a third
// shape ("c20 forged, again") later still in INBOX.
const b20Message = (subject: string, id: string, date: string, arrived = date): MockMessage => ({
	raw:
		`From: Me <me@example.com>\r\nTo: friend@example.com\r\nSubject: ${subject}\r\n` +
		(id ? `Message-ID: <${id}@example.com>\r\n` : "") +
		`Date: ${new Date(date).toUTCString()}\r\n\r\n${subject}\r\n`,
	internaldate: new Date(arrived),
});

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	describe(`${layout} layout: all_folders lists the first-arriving copy of a Message-ID (B20)`, () => {
		const L = LAYOUTS[layout];
		let server: MockImapServer;
		let mcp: Client;
		before(async () => {
			const storage = L.storage() as LayoutStorage;
			const folders = (storage[""] || storage["INBOX."]).folders;
			const sent = layout === "gmail" ? folders["[Gmail]"].folders["Sent Mail"] : folders.Sent;
			delete (folders as Partial<typeof folders>).Odd; // its "plans" would match too
			storage.INBOX.messages = [
				b20Message("b20 no id", "", "2026-02-01T12:00:00Z"),
				b20Message("b20 label", "b20-label", "2026-04-02T12:00:00Z", "2026-04-03T12:00:00Z"),
				b20Message("b20 changed plans", "b20-plans", "2026-04-05T12:00:00Z"),
				b20Message("c20 forged, changed", "c20-forged", "2026-04-09T12:00:00Z", "2026-04-11T12:00:00Z"),
				b20Message("c20 forged, again", "c20-forged", "2026-04-12T12:00:00Z"),
			];
			sent.messages = [
				b20Message("b20 plans", "b20-plans", "2026-04-01T12:00:00Z"),
				b20Message("b20 two labels", "b20-two", "2026-03-02T12:00:00Z", "2026-03-03T12:00:00Z"),
				b20Message("c20 forged", "c20-forged", "2026-04-06T12:00:00Z"),
			];
			folders.Archive = {
				messages: [
					b20Message("b20 two labels", "b20-two", "2026-03-02T12:00:00Z"),
					b20Message("b20 label", "b20-label", "2026-04-02T12:00:00Z"),
					b20Message("b20 no id", "", "2026-02-01T12:00:00Z", "2026-02-02T12:00:00Z"),
					b20Message("c20 forged, changed", "c20-forged", "2026-04-09T12:00:00Z", "2026-04-10T12:00:00Z"),
				],
			} as LayoutFolder;
			server = hoodiecrow({ storage, plugins: L.plugins });
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			mcp = await connectMcp(envFor(server.address().port));
		});
		after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => server.close(resolve));
		});
		const search = async (args: ToolArgs): Promise<Found> => {
			const res = await call(mcp, "search_emails", { all_folders: true, previews: false, ...args });
			assert.ok(!res.error, res.error);
			return res;
		};
		const listed = (res: Found): string[][] =>
			res.messages.map((m) => [m.folder, m.subject, ...(m.duplicate_message_id ? ["duplicate"] : [])]);

		it("a later copy that differs (a stranger reusing the ID of your sent message) is listed beside yours, both flagged", async () => {
			const res = await search({ subject: "plans" });
			assert.deepEqual(listed(res), [
				["INBOX", "b20 changed plans", "duplicate"],
				[L.sent, "b20 plans", "duplicate"],
			]);
			assert.equal(res.duplicates_skipped, undefined, "nothing is left out");
			assert.ok(
				res.messages.every((m) => m.duplicate_message_id === true),
				JSON.stringify(res.messages),
			);
		});

		it("identical copies in two folders: one entry, from the folder of the copy that arrived first", async () => {
			const res = await search({ subject: "two labels" });
			assert.deepEqual(listed(res), [[L.archive, "b20 two labels"]], "Archive's copy (3 March), not Sent's (4 March)");
			assert.equal(res.duplicates_skipped, 1);
			assert.equal(res.total_matches, 2);
		});

		it("an identical copy that arrived later in a folder earlier in folder order (INBOX) does not stand in for the first", async () => {
			const res = await search({ subject: "b20 label" });
			assert.deepEqual(res.folders_searched[0], "INBOX");
			assert.deepEqual(listed(res), [[L.archive, "b20 label"]]);
			assert.equal(res.duplicates_skipped, 1);
		});

		it("limit applies after the copies are merged; messages without a Message-ID are never merged", async () => {
			const all = await search({ subject: "b20", limit: 10 });
			assert.deepEqual(listed(all), [
				["INBOX", "b20 changed plans", "duplicate"],
				[L.archive, "b20 label"],
				[L.sent, "b20 plans", "duplicate"],
				[L.archive, "b20 two labels"],
				[L.archive, "b20 no id"],
				["INBOX", "b20 no id"],
			]);
			assert.equal(all.duplicates_skipped, 2);
			for (const limit of [1, 2, 3]) {
				const res = await search({ subject: "b20", limit });
				assert.ok(res.messages.length <= limit, `limit ${limit}: ${JSON.stringify(listed(res))}`);
				assert.deepEqual(listed(res), listed(all).slice(0, limit), `limit ${limit}`);
				// Only the copies of a listed message count: with limit 1, b20 label's INBOX copy is not counted
				assert.equal(res.duplicates_skipped, limit === 1 ? undefined : 1, `limit ${limit}`);
			}
		});

		it("a differing copy in two folders is listed once, from its first copy; a third shape is listed and flagged too", async () => {
			const res = await search({ subject: "forged", limit: 10 });
			assert.deepEqual(
				listed(res),
				[
					["INBOX", "c20 forged, again", "duplicate"],
					[L.archive, "c20 forged, changed", "duplicate"],
					[L.sent, "c20 forged", "duplicate"],
				],
				"the stranger's INBOX copy (11 April) collapses into its Archive copy (10 April)",
			);
			assert.equal(res.duplicates_skipped, 1);
			assert.equal(res.total_matches, 4);
		});

		it("a listed copy keeps its flag when the copies that differ from it are past limit", async () => {
			const one = await search({ subject: "forged", limit: 1 });
			assert.deepEqual(listed(one), [["INBOX", "c20 forged, again", "duplicate"]]);
			assert.equal(one.duplicates_skipped, undefined, "the left-out copy is of a message past limit");
			const two = await search({ subject: "forged", limit: 2 });
			assert.deepEqual(listed(two), [
				["INBOX", "c20 forged, again", "duplicate"],
				[L.archive, "c20 forged, changed", "duplicate"],
			]);
			assert.equal(two.duplicates_skipped, 1);
		});
	});
}

describe("listing and all_folders on awkward accounts", () => {
	/** A server with `storage` (the gmail B6 mailbox by default) and `plugins`, and an MCP client on it. */
	const withServer = async (
		plugins: MockPlugin[],
		test: (mcp: Client) => Promise<void>,
		storage: MockStorage = B6_STORAGE.gmail(),
	): Promise<void> => {
		const server = hoodiecrow({ storage, plugins: [...LAYOUTS.gmail.plugins, ...plugins] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const mcp = await connectMcp(envFor(server.address().port));
		try {
			await test(mcp);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	};
	/** Wraps the server's UID FETCH: `seen` gets each command's text, `items` may rewrite the requested items. */
	const onFetch =
		({ seen, items }: FetchOptions): MockPlugin =>
		(server) => {
			const original = server.getCommandHandler("UID FETCH") as CommandHandler;
			server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
				if (seen) seen.push(String(data));
				const asked = parsed.attributes?.[1];
				if (items && parsed.attributes && Array.isArray(asked)) parsed.attributes[1] = items(asked);
				return original(connection, parsed, data, callback);
			});
		};
	const isStructure = (a: ImapItem | null | undefined): boolean =>
		Boolean(a && a.type === "ATOM" && /^BODYSTRUCTURE$/i.test(a.value));

	it("a lost connection fails an all_folders search instead of listing the folder as failed", async () => {
		const drop = (server: MockImapServer): void => {
			const original = server.getCommandHandler("EXAMINE") as CommandHandler;
			server.setCommandHandler("EXAMINE", (connection, parsed, data, callback) => {
				if (!/Archive/.test(String(data))) return original(connection, parsed, data, callback);
				connection.socket.destroy();
				return callback();
			});
		};
		await withServer([drop], async (mcp) => {
			// previews: false, so no later step trips over the closed connection first.
			const res = await call(mcp, "search_emails", { all_folders: true, text: "needle", previews: false });
			assert.ok(res.error, JSON.stringify(res));
			assert.equal(res.messages, undefined);
		});
	});

	it("reads flags case-insensitively and skips \\NonExistent folders", async () => {
		const storage = {
			INBOX: {
				messages: [
					{
						raw: "Subject: lower\r\nMessage-ID: <lower@example.com>\r\n\r\nlower-case flags",
						flags: ["\\seen", "\\FLAGGED"],
					},
				],
			},
			"": { separator: "/", folders: { Ghost: { flags: ["\\NonExistent"] }, Real: {} } },
		};
		await withServer(
			[],
			async (mcp) => {
				const [msg] = (await call(mcp, "list_emails")).messages;
				assert.equal(msg?.seen, true);
				assert.equal(msg?.flagged, true);
				const res = await call(mcp, "search_emails", { all_folders: true });
				assert.ok(!res.error, res.error);
				assert.ok(res.folders_searched.includes("Real"));
				assert.ok(!res.folders_searched.includes("Ghost"), res.folders_searched.join(", "));
				assert.equal(res.folders_failed, undefined, "Ghost is not tried at all");
			},
			storage,
		);
	});

	it("without a body structure, get_email lists mailparser's attachments and a listing leaves has_attachments out", async () => {
		await withServer([onFetch({ items: (list) => list.filter((a) => !isStructure(a)) })], async (mcp) => {
			const pdf = await call(mcp, "get_email", { uid: 1 });
			assert.ok(!pdf.error, pdf.error);
			assert.deepEqual(pdf.attachments, [
				{ filename: "a.pdf", content_type: "application/pdf", size: 4, disposition: "attachment" },
			]);
			const res = await call(mcp, "list_emails", { limit: 100 });
			assert.equal(res.messages.length, 11);
			assert.ok(
				res.messages.every((m) => m.preview === "" && !("has_attachments" in m)),
				JSON.stringify(res.messages[0]),
			);
			for (const want of [true, false]) {
				const scan = await call(mcp, "search_emails", { has_attachment: want, limit: 100 });
				assert.deepEqual(scan.messages, [], `has_attachment: ${want} lists nothing it could not check`);
				assert.equal(scan.scanned, 11);
				assert.equal(scan.structure_unavailable, 11, `has_attachment: ${want} says why nothing was found`);
			}
		});
	});

	it("some messages without a structure: they are counted in structure_unavailable, the rest are judged and listed", async () => {
		// The server leaves BODYSTRUCTURE out of its FETCH answer for UIDs 4 (an attachment) and 2 (none) only.
		const withoutStructure =
			(uids: number[]): MockPlugin =>
			(server) => {
				const original = server.getCommandHandler("UID FETCH") as CommandHandler;
				server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
					const send = connection.send;
					connection.send = (response, command, p, d, message) => {
						const items = response?.attributes?.[2];
						// With an answer to FETCH the mock server also passes the message it is for.
						if (Array.isArray(items) && uids.includes((message as StoredMessage | undefined)?.uid as number)) {
							const at = items.findIndex(isStructure);
							if (at !== -1) items.splice(at, 2);
						}
						return send.call(connection, response, command, p, d, message);
					};
					return original(connection, parsed, data, (...rest) => {
						connection.send = send;
						return callback(...rest);
					});
				});
			};
		await withServer([withoutStructure([4, 2])], async (mcp) => {
			const yes = await call(mcp, "search_emails", { has_attachment: true, limit: 100 });
			assert.deepEqual(
				yes.messages.map((m) => m.uid),
				[5, 3, 1],
				"UID 4 can not be judged: not listed",
			);
			assert.deepEqual([yes.scanned, yes.structure_unavailable], [11, 2]);
			const no = await call(mcp, "search_emails", { has_attachment: false, limit: 100 });
			assert.deepEqual(
				no.messages.map((m) => m.uid),
				[11, 10, 9, 8, 7, 6],
				"UID 2 can not be judged either",
			);
			assert.equal(no.structure_unavailable, 2);
			const listed = await call(mcp, "list_emails", { limit: 100 });
			assert.deepEqual(
				listed.messages.filter((m): boolean => !("has_attachments" in m)).map((m) => m.uid),
				[4, 2],
			);
		});
	});

	it("a message expunged between the SEARCH and the scan is not counted as scanned", async () => {
		// UID 7 matches the SEARCH but is gone from every FETCH answer, as when another client expunges it meanwhile.
		const gone = (server: MockImapServer): void => {
			server.fetchFilters.push((connection, message) => message.uid !== 7);
		};
		await withServer([gone], async (mcp) => {
			const res = await call(mcp, "search_emails", { has_attachment: false, limit: 100 });
			assert.equal(res.scanned, 10, "the 11 SEARCH matches less the one gone");
			assert.ok(!res.messages.some((m) => m.uid === 7));
		});
	});

	it("an email that is gone before its preview is read isn't listed or counted", async () => {
		let fetches = 0;
		/** Takes UID 7 away as soon as the previews are asked for. */
		const goneLater = (server: MockImapServer): void => {
			server.setCommandHandler(
				"UID FETCH",
				((original) => (connection, parsed, data, callback) => {
					const box = server.getMailbox("INBOX");
					if (++fetches === 2) box.messages = box.messages.filter((m) => m.uid !== 7);
					return original(connection, parsed, data, callback);
				})(server.getCommandHandler("UID FETCH") as CommandHandler),
			);
		};
		let all = 0;
		await withServer([], async (mcp) => {
			all = (await call(mcp, "list_emails", { limit: 100 })).total_matches as number;
		});
		await withServer([goneLater], async (mcp) => {
			const res = await call(mcp, "list_emails", { limit: 100 });
			assert.equal(res.total_matches, all - 1);
			assert.ok(!res.messages.some((m) => m.uid === 7) && res.messages.length > 1);
		});
	});

	it("update_draft does not fetch the body structure it never shows", async () => {
		const seen: string[] = [];
		await withServer([onFetch({ seen })], async (mcp) => {
			const [draft] = (await call(mcp, "list_drafts", { previews: false })).messages;
			seen.length = 0;
			const res = await call(mcp, "update_draft", { uid: draft?.uid, subject: "renamed" });
			assert.ok(!res.error, res.error);
			assert.ok(seen.length > 0);
			assert.ok(
				seen.every((d) => !/BODYSTRUCTURE/i.test(d)),
				seen.join(" | "),
			);
		});
	});

	it("lists a folder that cannot be opened in folders_failed and searches the rest", async () => {
		await withServer([refuse("EXAMINE", (data) => /Archive/.test(String(data)))], async (mcp) => {
			const res = await call(mcp, "search_emails", { all_folders: true, text: "needle" });
			assert.ok(!res.error, res.error);
			assert.deepEqual(
				res.folders_failed.map((f) => f.folder),
				["Archive"],
			);
			assert.ok(!res.folders_searched.includes("Archive"));
			assert.deepEqual(
				res.messages.map((m) => [m.folder, m.uid]),
				[["INBOX", 10]],
			);
		});
	});

	it("searches at most 100 folders and says when there were more", async () => {
		const folders: Record<string, MockFolder> = {};
		for (let i = 1; i <= 104; i++) folders[`F${String(i).padStart(3, "0")}`] = {};
		const server = hoodiecrow({ storage: { INBOX: {}, "": { separator: "/", folders } }, plugins: [] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const mcp = await connectMcp(envFor(server.address().port));
		try {
			const res = await call(mcp, "search_emails", { all_folders: true });
			assert.ok(!res.error, res.error);
			assert.equal(res.folders_searched.length, 100);
			assert.equal(res.folders_searched[0], "INBOX");
			assert.equal(res.folder_limit_reached, true);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => server.close(resolve));
		}
	});
});

describe("the attachment rule and previews, directly", () => {
	it("messageParts: message/rfc822 is one leaf; an attachment-marked image is attached; a lone PDF has no body", async () => {
		const { messageParts } = await import("../src/lib/messageParts.ts");
		const parts = messageParts({
			type: "multipart/mixed",
			childNodes: [
				{
					part: "1",
					type: "multipart/related",
					childNodes: [
						{ part: "1.1", type: "text/html", parameters: { charset: "utf-8" }, encoding: "quoted-printable" },
						{
							part: "1.2",
							type: "image/gif",
							id: "<a>",
							disposition: "attachment",
							dispositionParameters: { filename: "a.gif" },
						},
					],
				},
				{ part: "2", type: "text/plain" },
				{
					part: "3",
					type: "message/rfc822",
					childNodes: [{ part: "3", type: "multipart/mixed", childNodes: [{ part: "3.1", type: "text/plain" }] }],
				},
			],
		});
		assert.deepEqual(parts.html, { part: "1.1", type: "text/html", encoding: "quoted-printable", charset: "utf-8" });
		assert.equal(parts.text?.part, "2", "the first text/plain body part");
		assert.deepEqual(
			parts.attachments.map((a) => [a.index, a.part, a.content_type, a.embedded]),
			[
				[0, "1.2", "image/gif", false],
				[1, "3", "message/rfc822", false],
			],
		);
		const lone = messageParts({ type: "application/pdf", parameters: { name: "x.pdf" }, encoding: "base64", size: 10 });
		assert.equal(lone.text, null);
		assert.equal(lone.attachments[0]?.part, "1");
	});

	it("previewText: a reference named like an Object.prototype property is left as written", async () => {
		const { previewText } = await import("../src/lib/messageParts.ts");
		const html = (s: string): string => previewText(Buffer.from(s), { type: "text/html", charset: "utf-8" });
		for (const name of ["constructor", "Constructor", "toString", "valueOf", "hasOwnProperty"])
			assert.equal(html(`<p>a &${name}; b</p>`), `a &${name}; b`);
		assert.equal(html("&amp;&LT;&gt;&quot;&apos;&nbsp;&#65;&#x42;&bogus;"), "&<>\"' AB&bogus;");
	});

	it("previewText: an escape, group, character or tag cut off by the 4 KB fetch is dropped", async () => {
		const { previewText } = await import("../src/lib/messageParts.ts");
		const qp = (s: string): string =>
			previewText(Buffer.from(s, "latin1"), { type: "text/plain", encoding: "quoted-printable", charset: "utf-8" });
		assert.equal(qp("Caf=C3=A9 =E2=82"), "Café", "a UTF-8 character cut off is left out");
		assert.equal(qp("ab=C"), "ab");
		assert.equal(qp("ab="), "ab");
		const b64 = previewText(Buffer.from(Buffer.from("hello world").toString("base64").slice(0, 10)), {
			type: "text/plain",
			encoding: "base64",
		});
		assert.equal(b64, "hello", 'the cut-off group "d2" is dropped');
		const html = previewText(Buffer.from('<p>Kept</p><a href="http://x.example/very-long'), { type: "text/html" });
		assert.equal(html, "Kept");
		const style = previewText(Buffer.from("<style>p { color: red } and more css that never closes"), {
			type: "text/html",
		});
		assert.equal(style, "");
		assert.equal(
			previewText(Buffer.from("a\u0007b\u202ec\u200bd"), { type: "text/plain" }),
			"a bcd",
			"control, bidi and zero-width characters",
		);
		assert.equal(
			previewText(Buffer.from([0x41, 0x80]), { type: "text/plain", charset: "x-unknown" }),
			"A\ufffd",
			"an unknown charset is read as UTF-8",
		);
	});
});

describe("bounded reads: get_email and a reply's quote never fetch a huge source whole (B3 F8)", () => {
	/** A multipart message: `first` and `second` are its two parts' text, an attachment of `bytes` base64 bytes in between or after. */
	const big = (subject: string, bytes: number, textFirst: boolean): MockMessage => {
		const line = `${"QUFB".repeat(19)}\r\n`; // 78 bytes
		const att =
			"Content-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\n" +
			`Content-Disposition: attachment; filename="big.bin"\r\n\r\n${line.repeat(Math.ceil(bytes / line.length))}`;
		const text = "Content-Type: text/plain\r\n\r\nHello quote\r\n";
		return {
			raw:
				`From: Sam <sam@example.com>\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject.replace(/ /g, "-")}@example.com>\r\n` +
				'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="bb"\r\n\r\n' +
				(textFirst ? `--bb\r\n${text}--bb\r\n${att}` : `--bb\r\n${att}--bb\r\n${text}`) +
				"--bb--\r\n",
		};
	};
	let server: MockImapServer;
	let mcp: Client;
	const fetches: string[] = [];
	// While set, the server leaves RFC822.SIZE out of its FETCH answers (it is optional to answer for a server that
	// doesn't keep it), so only the bytes fetched tell a long message; and BODYSTRUCTURE, so a reply's quote reads the
	// start of the source (B12, CO6: with a structure it reads the text part alone).
	let withoutSize = false;
	let withoutStructure = false;
	before(async () => {
		const storage = LAYOUTS.gmail.storage();
		storage.INBOX = {
			messages: [
				big("over the read limit", 50 * 1024 * 1024, true),
				big("quote first", 3 * 1024 * 1024, true),
				big("quote last", 3 * 1024 * 1024, false),
			],
		};
		const recordFetch = (s: MockImapServer): void => {
			const original = s.getCommandHandler("UID FETCH") as CommandHandler;
			s.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
				fetches.push(String(data));
				const send = connection.send;
				connection.send = (response, ...rest) => {
					const items = response?.attributes?.[2];
					if (withoutSize && Array.isArray(items)) {
						const at = items.findIndex((a: ImapItem | null) => a?.type === "ATOM" && /^RFC822\.SIZE$/i.test(a.value));
						if (at !== -1) items.splice(at, 2);
					}
					if (withoutStructure && Array.isArray(items)) {
						const at = items.findIndex((a: ImapItem | null) => a?.type === "ATOM" && /^BODYSTRUCTURE$/i.test(a.value));
						if (at !== -1) items.splice(at, 2);
					}
					return send.call(connection, response, ...rest);
				};
				return original(connection, parsed, data, (...done) => {
					connection.send = send;
					return callback(...done);
				});
			});
		};
		server = hoodiecrow({ storage, plugins: [...LAYOUTS.gmail.plugins, recordFetch] });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(server.address().port));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});

	it("get_email refuses a message over 50 MiB, fetching at most 50 MiB and a byte of it; a smaller one reads whole", async () => {
		fetches.length = 0;
		const res = await call(mcp, "get_email", { uid: 1 });
		assert.match(
			res.error ?? JSON.stringify(res),
			/^Error: UID 1 in "INBOX" is \d+ bytes; the most read whole is 52428800 bytes \(50 MiB\)\. .*download_attachment/,
		);
		assert.ok(
			fetches.some((f) => f.includes("BODY.PEEK[]<0.52428801>")),
			fetches.join("\n"),
		);
		const ok = await call(mcp, "get_email", { uid: 2 });
		assert.equal(ok.text.trim(), "Hello quote");
		assert.equal(ok.attachments[0]?.filename, "big.bin");
	});

	it("a forward of a message over 50 MiB is refused, and one whose attachments are clearly over 25 MiB fetches none of them (B14)", async () => {
		fetches.length = 0;
		const res = await call(mcp, "create_draft", { to: "r@example.com", forward_uid: 1 });
		assert.match(
			res.error,
			/^Error: UID 1 in "INBOX" is 5\d{7} bytes; the most forwarded is 52428800 bytes \(50 MiB\), as for get_email\. Its attachments can still be saved one at a time with download_attachment\.$/,
		);
		assert.ok(!fetches.some((f) => /BODY\.PEEK\[/.test(f)), `no content fetched: ${fetches.join("\n")}`);
		withoutSize = true;
		try {
			fetches.length = 0;
			// Without the server's size, the structure's size of the attachment is over the cap: refused before it is fetched.
			assert.match(
				(await call(mcp, "create_draft", { to: "r@example.com", forward_uid: 1 })).error,
				/^Error: The original's attachments come to over 26214400 bytes \(25 MiB\)/,
			);
			assert.ok(
				!fetches.some((f) => /BODY\.PEEK\[2\]/.test(f)),
				`the attachment is not fetched: ${fetches.join("\n")}`,
			);
		} finally {
			withoutSize = false;
		}
	});

	it("a forward without a body structure: refused with its attachments, text only with include_attachments: false (B14)", async () => {
		withoutStructure = true;
		try {
			const res = await call(mcp, "create_draft", { to: "r@example.com", forward_uid: 2 });
			assert.equal(
				res.error,
				"Error: The server gave no structure for UID 2, so its attachments can't be told apart; give include_attachments: false to forward its text only. Nothing was saved or sent.",
			);
			const text = await call(mcp, "create_draft", {
				to: "r@example.com",
				forward_uid: 2,
				include_attachments: false,
				subject: "fwd no structure",
			});
			assert.equal(text.created, true, JSON.stringify(text));
			const saved = (await inspect(server.address().port, LAYOUTS.gmail.drafts)).find(
				(m) => m.parsed.subject === "fwd no structure",
			) as InspectedMessage;
			assert.deepEqual(
				saved.parsed.text?.replace(/\n+$/, "").split("\n").slice(-3),
				["", "Hello quote", "[forwarded text truncated]"],
				"the start of the source, marked cut",
			);
			assert.deepEqual(saved.parsed.attachments, []);
		} finally {
			withoutStructure = false;
		}
	});

	it("a reply's quote reads the text part alone, at most 2 MiB of it: a 3 MiB attachment before or after it doesn't cut it (B12, CO6)", async () => {
		fetches.length = 0;
		const first = await call(mcp, "create_draft", { reply_to_uid: 2, body: "Thanks" });
		assert.ok(!first.error, first.error);
		assert.ok(
			fetches.some((f) => f.includes("BODY.PEEK[1]<0.2097153>")),
			fetches.join("\n"),
		);
		const last = await call(mcp, "create_draft", { reply_to_uid: 3, body: "Thanks" });
		assert.ok(!last.error, last.error);
		assert.ok(
			fetches.some((f) => f.includes("BODY.PEEK[2]<0.2097153>")),
			fetches.join("\n"),
		);
		assert.ok(!fetches.some((f) => f.includes("BODY.PEEK[]")), "the whole source is never read");
		const drafts = await inspect(server.address().port, LAYOUTS.gmail.drafts);
		const text = (subject: string): string => drafts.find((m) => m.parsed.subject === subject)?.parsed.text as string;
		assert.equal(text("Re: quote first").trim(), "Thanks\n\nSam wrote:\n> Hello quote", "quoted whole, no marker");
		assert.equal(
			text("Re: quote last").trim(),
			"Thanks\n\nSam wrote:\n> Hello quote",
			"the text after the attachment is quoted too",
		);
	});

	it("without a body structure a reply's quote reads at most 2 MiB of the source: text found there is quoted and marked cut, text after it is not", async () => {
		withoutStructure = true;
		try {
			fetches.length = 0;
			for (const [uid, subject] of [
				[2, "first, no structure"],
				[3, "last, no structure"],
			]) {
				const res = await call(mcp, "create_draft", { reply_to_uid: uid, body: "Thanks", subject });
				assert.ok(!res.error, res.error);
			}
			assert.ok(
				fetches.some((f) => f.includes("BODY.PEEK[]<0.2097153>")),
				fetches.join("\n"),
			);
		} finally {
			withoutStructure = false;
		}
		const drafts = await inspect(server.address().port, LAYOUTS.gmail.drafts);
		const text = (subject: string): string => drafts.find((m) => m.parsed.subject === subject)?.parsed.text as string;
		assert.match(text("Re: first, no structure"), /^Thanks\n\nSam wrote:\n> Hello quote\n> \[quoted text truncated\]/);
		assert.equal(
			text("Re: last, no structure").trim(),
			"Thanks\n\nSam wrote:\n> [quoted text truncated]",
			"no text in the first 2 MiB: only the marker",
		);
	});

	it("without the server's size (no RFC822.SIZE) the extra byte still tells a long message: refused, or (no structure) its quote marked cut", async () => {
		withoutSize = true;
		try {
			fetches.length = 0;
			const res = await call(mcp, "get_email", { uid: 1 });
			assert.match(
				res.error ?? JSON.stringify(res),
				/^Error: UID 1 in "INBOX" is over 52428800 bytes; the most read whole is 52428800 bytes \(50 MiB\)\. /,
			);
			const ok = await call(mcp, "get_email", { uid: 2 });
			assert.equal(ok.text.trim(), "Hello quote");
			withoutStructure = true;
			const reply = await call(mcp, "create_draft", { reply_to_uid: 2, body: "No size", subject: "no size" });
			assert.ok(!reply.error, reply.error);
		} finally {
			withoutSize = false;
			withoutStructure = false;
		}
		const drafts = await inspect(server.address().port, LAYOUTS.gmail.drafts);
		const quoted = drafts.find((m) => m.parsed.subject === "Re: no size")?.parsed.text;
		assert.equal(quoted?.trim(), "No size\n\nSam wrote:\n> Hello quote\n> [quoted text truncated]");
	});
});

describe("a repeated To, Cc or Bcc header hides no recipient (FIX-B37)", () => {
	const L = LAYOUTS.gmail;
	let imap: MockImapServer;
	let port: number;
	let mcp: Client;
	before(async () => {
		imap = await startImap("gmail");
		port = imap.address().port;
		mcp = await connectMcp(envFor(port));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
	});
	/** Store a message with these address headers in `folder`; its UID. */
	const store = async (folder: string, subject: string, headers: string[]): Promise<number> => {
		const flags = folder === L.drafts ? ["\\Draft", "\\Seen"] : ["\\Seen"];
		const raw = `From: Sam <sam@example.com>\r\n${headers.join("\r\n")}\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\n\r\nbody\r\n`;
		await appendRaw(port, folder, raw, flags);
		return ((await inspect(port, folder)).find((m) => m.parsed.subject === subject) as InspectedMessage).uid;
	};
	/** The message as get_email reads it from INBOX and as get_draft reads it from Drafts. */
	const readBoth = async (subject: string, headers: string[]): Promise<[Reply<"get_email">, Reply<"get_draft">]> => [
		await call(mcp, "get_email", { uid: await store("INBOX", subject, headers) }),
		await call(mcp, "get_draft", { uid: await store(L.drafts, subject, headers) }),
	];

	it("two of each: every address is shown, in the message's order, a duplicate kept", async () => {
		const both = await readBoth("two-of-each", [
			"To: one@example.com",
			"Cc: c1@example.com",
			"Bcc: b1@example.com",
			'To: "Two, T" <two@example.com>, one@example.com',
			"Cc: Cee <c2@example.com>",
			"Bcc: b2@example.com",
		]);
		for (const m of both) {
			assert.equal(m.to, 'one@example.com, "Two, T" <two@example.com>, one@example.com', JSON.stringify(m));
			assert.equal(m.cc, 'c1@example.com, "Cee" <c2@example.com>');
			assert.equal(m.bcc, "b1@example.com, b2@example.com");
		}
	});

	it("a repeated From or Reply-To is shown whole too, as a reply will use it (R3.0a)", async () => {
		const both = await readBoth("two-from", [
			"From: =?utf-8?Q?Caf=C3=A9?= <cafe@example.com>",
			"Reply-To: Sam <sam@example.com>",
			"Reply-To: other@example.com",
			"To: me@example.com",
		]);
		for (const m of both) {
			assert.equal(m.from, '"Sam" <sam@example.com>, "Café" <cafe@example.com>', JSON.stringify(m));
			assert.equal(m.reply_to, '"Sam" <sam@example.com>, other@example.com');
		}
	});

	it("one of the two an empty group or empty: the other's addresses are shown", async () => {
		const both = await readBoth("one-empty", [
			"To: undisclosed-recipients:;",
			"To: shown@example.com",
			"Cc:",
			"Cc: seen@example.com",
		]);
		for (const m of both) {
			assert.equal(m.to, '"undisclosed-recipients": ;, shown@example.com', JSON.stringify(m));
			assert.equal(m.cc, "seen@example.com", "no separator for the empty header");
		}
	});

	it("one header each, or two empty ones: the result is as it was, to the byte", async () => {
		const headers = ["To: One <one@example.com>, two@example.com", "Cc: Team: a@example.com;", "Bcc:"];
		/** The tool's whole text for the message is this one; its flags are taken from it (the mock may add \Recent). */
		const assertWhole = async (tool: ToolName, uid: number, folder: string): Promise<void> => {
			const [{ text }] = (await mcp.callTool({ name: tool, arguments: { uid } })).content as [TextContent];
			const expected = JSON.stringify(
				{
					uid,
					folder,
					message_id: "<one-each@example.com>",
					from: '"Sam" <sam@example.com>',
					to: '"One" <one@example.com>, two@example.com',
					cc: '"Team": a@example.com;',
					bcc: "",
					subject: "one-each",
					flags: (JSON.parse(text) as { flags: string[] }).flags,
					text: "body\n",
					attachments: [],
					// B76: only what is read from others has it.
					...(tool === "get_email" ? { authentication: "not reported by the server" } : {}),
				},
				null,
				2,
			);
			assert.equal(text, expected);
		};
		await assertWhole("get_email", await store("INBOX", "one-each", headers), "INBOX");
		await assertWhole("get_draft", await store(L.drafts, "one-each", headers), L.drafts);

		for (const m of await readBoth("two-empty", ["To:", "To:"])) {
			assert.equal(m.subject, "two-empty", JSON.stringify(m));
			assert.ok(!("to" in m), "no address in either: no to");
		}
	});
});

describe("IMAP_TRASH_FOLDER without the server's prefix (R3.0a)", () => {
	for (const name of ["Archive", "INBOX.Archive", "archive"]) {
		it(`${name}: all_folders leaves out the folder a delete goes to`, async (t) => {
			const imap = await startImap("plain", ["NAMESPACE"]);
			t.after(() => new Promise<void>((resolve) => imap.close(resolve)));
			const { port } = imap.address();
			await appendRaw(port, "INBOX.Archive", "Subject: gone needle\r\n\r\nx", []);
			const mcp = await connectMcp(envFor(port, { IMAP_TRASH_FOLDER: name }));
			t.after(() => mcp.close());
			const found = await call(mcp, "search_emails", { all_folders: true, subject: "gone needle" });
			assert.equal(found.error, undefined);
			assert.ok(!found.folders_searched.includes("INBOX.Archive"), found.folders_searched.join());
			assert.equal(found.total_matches, 0);
			assert.ok(found.folders_searched.includes("INBOX.Odd"), "the others are searched");
		});
	}
});

describe("previews from a server that ignores the partial fetch (R3.0a)", () => {
	it("read the first 4 KB of what it sends, in time", async () => {
		const { fetchPreviews } = await import("../src/lib/messageParts.ts");
		const body = Buffer.from(`<p>Start</p>${"<head".repeat(80_000)}`);
		/** The preview of a message whose only part the server answers with `bytes`. */
		const previewOf = async (bytes: Buffer): Promise<string | undefined> => {
			const row = { seq: 1, uid: 1, bodyParts: new Map([["1", bytes]]) };
			const client = { fetchAll: () => Promise.resolve([row]) };
			const bodyStructure = { part: "1", type: "text/html", encoding: "7bit", size: body.length };
			return (await fetchPreviews(client, [{ uid: 1, bodyStructure }])).get(1);
		};
		const start = Date.now();
		const preview = await previewOf(body);
		const took = Date.now() - start;
		assert.ok(took < 3_000, `the preview took ${took} ms`);
		assert.match(preview ?? "", /^Start/);
		assert.equal(preview, await previewOf(body.subarray(0, 4096)));
	});
});

// A newsletter's HTML often starts with more than 4 KB of styles: its first 4 KB hold no text (B99).
describe("previews of HTML whose text starts after 4 KB (B99)", () => {
	const STYLES = `<html><head><style>${"p { color: red } ".repeat(400)}</style></head><body>`;
	/** The previews of messages with these bodies (HTML, unless a type is given), and each FETCH's UIDs and length. */
	const previewsOf = async (
		bodies: (string | [type: string, text: string])[],
	): Promise<{ previews: (string | undefined)[]; fetches: [uids: string, maxLength: number][] }> => {
		const { fetchPreviews } = await import("../src/lib/messageParts.ts");
		const parts = bodies.map((body): [string, string] => (typeof body === "string" ? ["text/html", body] : body));
		const fetches: [string, number][] = [];
		const fetchAll = (uids: string, query: { bodyParts: [{ maxLength: number }] }): Promise<unknown[]> => {
			const { maxLength } = query.bodyParts[0];
			fetches.push([uids, maxLength]);
			const rows = parts.map(([, text], i) => ({
				seq: i + 1,
				uid: i + 1,
				bodyParts: new Map([["1", Buffer.from(text).subarray(0, maxLength)]]),
			}));
			// Rows that weren't asked for are dropped by fetchByUid.
			return Promise.resolve(rows);
		};
		/** A part's size, as its structure gives it. */
		const sizeOf = (i: number): number => Buffer.byteLength(parts[i]?.[1] ?? "");
		const msgs = parts.map(([type], i) => ({
			uid: i + 1,
			bodyStructure: { part: "1", type, encoding: "7bit", size: sizeOf(i) },
		}));
		const client = { fetchAll } as unknown as Parameters<typeof fetchPreviews>[0];
		const previews = await fetchPreviews(client, msgs);
		return { previews: msgs.map((m) => previews.get(m.uid)), fetches };
	};

	it("only those are read once more, up to 32 KB", async () => {
		const { previews, fetches } = await previewsOf([
			`${STYLES}<p>Hello there</p>`,
			"<p>Short</p>",
			`<p>Early</p>${STYLES}`,
			"<p> </p>",
			["text/plain", " ".repeat(5000) + "late"],
			`${STYLES}<p>Second</p>`,
		]);
		assert.deepEqual(previews, ["Hello there", "Short", "Early", "", "", "Second"]);
		assert.deepEqual(fetches, [
			["1:6", 4096],
			["1,6", 32768],
		]);
	});

	it("a server that sends less than it was asked for: the rest is read too", async () => {
		const { fetchPreviews } = await import("../src/lib/messageParts.ts");
		const content = Buffer.from(`<style>${"a{b:c}".repeat(400)}</style><p>Late text</p>`);
		const fetches: number[] = [];
		const fetchAll = (_uids: string, query: { bodyParts: [{ maxLength: number }] }): Promise<unknown[]> => {
			const { maxLength } = query.bodyParts[0];
			fetches.push(maxLength);
			const sent = content.subarray(0, maxLength > 4096 ? maxLength : 1000);
			return Promise.resolve([{ seq: 1, uid: 1, bodyParts: new Map([["1", sent]]) }]);
		};
		const client = { fetchAll } as unknown as Parameters<typeof fetchPreviews>[0];
		/** The previews when the structure gives this size. */
		const previewWith = async (size: number | undefined): Promise<[number, string][]> => {
			const msg = { uid: 1, bodyStructure: { type: "text/html", size } };
			return [...(await fetchPreviews(client, [msg] as unknown as Parameters<typeof fetchPreviews>[1]))];
		};
		assert.deepEqual(await previewWith(content.length), [[1, "Late text"]]);
		assert.deepEqual(fetches.splice(0), [4096, 32768]);
		// Without a size there is no telling, so nothing more is asked for.
		assert.deepEqual(await previewWith(undefined), [[1, ""]]);
		assert.deepEqual(fetches, [4096]);
	});

	it("HTML without text that is 4 KB exactly came whole, so it is not read again", async () => {
		const page = (bytes: number): string => `<style>${" ".repeat(bytes - 15)}</style>`;
		assert.equal(page(4096).length, 4096);
		assert.equal((await previewsOf([page(4096)])).fetches.length, 1);
		assert.equal((await previewsOf([page(4097)])).fetches.length, 2);
	});

	it("the invisible characters that pad a newsletter's first line aren't shown, and aren't text", async () => {
		const filler = "&#847;&zwnj;&nbsp;&#8199;&shy;&zwj;&#8203;&#xFEFF;".repeat(20);
		const { previews, fetches } = await previewsOf([
			`<div>Sale ends</div><div>${filler}</div><p>Hello</p>`,
			`<div>${filler}</div>${STYLES}<p>After the styles</p>`,
		]);
		assert.deepEqual(previews, ["Sale ends Hello", "After the styles"]);
		assert.equal(fetches[1]?.[0], "2");
	});

	it("no text in 32 KB either: no preview, and no third read", async () => {
		const { previews, fetches } = await previewsOf([STYLES.repeat(8) + "<p>Far</p>"]);
		assert.deepEqual([previews, fetches.length], [[""], 2]);
	});

	it("each part number is read again on its own, encoded HTML too, and a server may send the whole part", async () => {
		const { fetchPreviews } = await import("../src/lib/messageParts.ts");
		const html = (text: string): Buffer => Buffer.from(`${STYLES}<p>${text}</p>`);
		const base64 = Buffer.from(html("Encoded").toString("base64").replace(/.{76}/g, "$&\r\n"));
		const mails = [
			{ uid: 1, part: "1", encoding: "7bit", content: html("Whole") },
			{ uid: 2, part: "2", encoding: "base64", content: base64 },
			{ uid: 3, part: "2", encoding: "7bit", content: html("Gone") },
		];
		const fetches: [part: string, uids: string, maxLength: number][] = [];
		const fetchAll = (uids: string, query: { bodyParts: [{ key: string; maxLength: number }] }): Promise<unknown[]> => {
			const { key, maxLength } = query.bodyParts[0];
			fetches.push([key, uids, maxLength]);
			// Part 1 is sent whole, whatever was asked for. Email 3 is gone by the second read.
			const there = mails.filter((m) => m.part === key && !(m.uid === 3 && maxLength > 4096));
			return Promise.resolve(
				there.map(({ uid, part, content }) => ({
					seq: uid,
					uid,
					bodyParts: new Map([[part, part === "1" ? content : content.subarray(0, maxLength)]]),
				})),
			);
		};
		const msgs = mails.map(({ uid, part, encoding, content }) => ({
			uid,
			bodyStructure: { part, type: "text/html", encoding, size: content.length },
		}));
		const client = { fetchAll } as unknown as Parameters<typeof fetchPreviews>[0];
		const previews = await fetchPreviews(client, msgs);
		assert.deepEqual(
			msgs.map((m) => previews.get(m.uid)),
			["Whole", "Encoded", ""],
		);
		assert.deepEqual(fetches, [
			["1", "1", 4096],
			["1", "1", 32768],
			["2", "2:3", 4096],
			["2", "2:3", 32768],
		]);
	});

	it("nothing is fetched twice when every first read has text", async () => {
		assert.equal((await previewsOf(["<p>One</p>", "<p>Two</p>"])).fetches.length, 1);
	});

	it("hostile HTML of 32 KB is still read in time", async () => {
		const { previewText } = await import("../src/lib/messageParts.ts");
		const start = Date.now();
		for (let i = 0; i < 100; i++) previewText(Buffer.from("<head".repeat(6_500)), { type: "text/html" });
		const took = Date.now() - start;
		assert.ok(took < 1_000, `100 previews took ${took} ms`);
	});
});

describe("one email can't make a result too long to use (R3.0a)", () => {
	const L = LAYOUTS.gmail;
	/** The most characters one message may take in a listing, and one read with a short text. */
	const MOST = { listed: 5_000, read: 40_000 };
	const people = Array.from({ length: 3000 }, (_, i) => `Person ${i} <p${i}@example.com>`);
	const fold = (s: string): string => s.replace(/((?:\S+ ){11}\S+) /g, "$1\r\n ");
	const head = "From: a@example.com\r\nMessage-ID: <long@example.com>\r\n";
	const raws: [name: string, raw: string][] = [
		["subject", `${head}To: me@example.com\r\nSubject: ${fold("words ".repeat(16_000))}\r\n\r\nx`],
		["recipients", `${head}To: ${people.join(",\r\n ")}\r\nCc: ${people.join(",\r\n ")}\r\nSubject: many\r\n\r\nx`],
		["names", `${head}To: ${fold("n ".repeat(20_000))}<me@example.com>\r\nSubject: name\r\n\r\nx`],
		["senders", `From: ${people.join(",\r\n ")}\r\nSubject: senders\r\nDate: ${"soon ".repeat(5_000)}\r\n\r\nx`],
		[
			"files",
			`${head}Subject: files\r\n${mime("mixed", Array<string>(900).fill(`Content-Type: image/x; name=${"n".repeat(300)}.exe\r\n\r\nx`))}`,
		],
	];
	let imap: MockImapServer;
	let mcp: Client;
	before(async () => {
		imap = await startImap("gmail");
		const { port } = imap.address();
		for (const [, raw] of raws) await appendRaw(port, L.archive, raw, []);
		mcp = await connectMcp(envFor(port));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	it("in a listing, in both formats, and in a conversation", async () => {
		const listed = await call(mcp, "list_emails", { folder: L.archive });
		assert.equal(listed.messages.length, raws.length);
		for (const m of listed.messages) assert.ok(JSON.stringify(m).length < MOST.listed, `UID ${m.uid}`);
		const byUid = new Map(listed.messages.map((m) => [m.uid, m]));
		assert.match(byUid.get(1)?.subject ?? "", /^(words ){83}wo…$/);
		assert.match(byUid.get(2)?.to ?? "", /^Person 0 <p0@example\.com>, .*, Person 19 <p19@example\.com> \+2980$/);
		assert.match(byUid.get(3)?.to ?? "", /^(n ){100}… <me@example\.com>$/);
		assert.match(byUid.get(4)?.from ?? "", / \+2980$/);

		const compact = await call(mcp, "list_emails", { folder: L.archive, format: "compact" });
		for (const line of compact.lines ?? []) assert.ok(line.length < MOST.listed, line.slice(0, 80));
		const thread = await call(mcp, "get_thread", { folder: L.archive, uid: 1 });
		assert.ok(thread.messages.length > 0);
		for (const m of thread.messages) assert.ok(JSON.stringify(m).length < MOST.listed, `UID ${m.uid}`);
	});

	it("in get_email, which says how many addresses and attachments it doesn't show", async () => {
		const emails = [];
		for (const [i, [name]] of raws.entries()) {
			const email = await call(mcp, "get_email", { folder: L.archive, uid: i + 1, max_chars: 100 });
			assert.ok(JSON.stringify(email).length < MOST.read, `${name}: ${JSON.stringify(email).length}`);
			emails.push(email);
		}
		const [subject, recipients, , , files] = emails;
		assert.equal(subject?.subject?.length, 2001);
		assert.match(recipients?.to ?? "", /, Person 99 <p99@example\.com> \+2900$/);
		assert.match(recipients?.cc ?? "", /, Person 99 <p99@example\.com> \+2900$/);
		assert.equal(files?.attachments?.length, 100);
		assert.equal(files?.attachments_not_listed, 800);
		assert.match(files?.attachments?.[0]?.filename ?? "", /^n{200}…n{51}\.exe$/, "the ending is still seen");
	});

	it("ordinary lengths are shown whole", async () => {
		const { port } = imap.address();
		const to = people.slice(0, 20).join(", ");
		const subject = "s".repeat(500);
		await appendRaw(port, L.archive, `From: a@example.com\r\nTo: ${to}\r\nSubject: ${subject}\r\n\r\nx`, []);
		const listed = (await call(mcp, "list_emails", { folder: L.archive, limit: 1 })).messages[0];
		assert.equal(listed?.to, to);
		assert.equal(listed?.subject, subject);
		const email = await call(mcp, "get_email", { folder: L.archive, uid: listed?.uid });
		assert.equal(
			email.to,
			people
				.slice(0, 20)
				.map((p) => p.replace(/^(.*) </, '"$1" <'))
				.join(", "),
		);
		assert.equal(email.subject, subject);
	});
});

/** A plugin whose LIST gives \\Noselect in upper case for the folder Upper, else in lower case: the mock knows one spelling. */
const flagsAsWritten: MockPlugin = (server) => {
	const original = server.getCommandHandler("LIST") as CommandHandler;
	server.setCommandHandler("LIST", (connection, parsed, data, callback) => {
		const { send } = connection;
		connection.send = (response, ...rest) => {
			const [flags, , path] = response.attributes ?? [];
			for (const flag of Array.isArray(flags) ? flags : []) {
				if (flag.value === "\\Noselect") flag.value = /Upper/.test(JSON.stringify(path)) ? "\\NOSELECT" : "\\noselect";
			}
			return send.call(connection, response, ...rest);
		};
		try {
			return original(connection, parsed, data, callback);
		} finally {
			connection.send = send;
		}
	});
};

describe("arguments and folder flags read exactly (FIX-LOWS)", () => {
	let server: MockImapServer;
	let mcp: Client;
	before(async () => {
		server = hoodiecrow({
			storage: {
				INBOX: { messages: [{ raw: "Subject: h\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>" }] },
				"": {
					separator: "/",
					folders: {
						// Trash by name, so only the flag keeps it from being found.
						Trash: { flags: ["\\noselect"], folders: { Bin: {} } },
						Upper: { flags: ["\\NOSELECT"], folders: { Leaf: {} } },
					},
				},
			},
			plugins: [flagsAsWritten],
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(server.address().port));
	});
	after(async () => {
		await mcp?.close();
		await new Promise<void>((resolve) => server.close(resolve));
	});

	it("a year before 1900 is refused, in since_date and before_date: 0050 is not read as 1950", async () => {
		for (const key of ["since_date", "before_date"])
			for (const tool of ["list_emails", "search_emails"] as const)
				for (const date of ["0000-01-01", "0050-01-01", "0099-12-31", "1899-12-31"])
					assert.equal(
						(await call(mcp, tool, { [key]: date })).error,
						`Error: ${key} must be a date from 1900-01-01 on`,
						`${tool} ${date}`,
					);
		const res = await call(mcp, "list_emails", { since_date: "1900-01-01" });
		assert.equal(res.messages.length, 1, JSON.stringify(res));
		assert.equal(
			(await call(mcp, "list_emails", { since_date: "0050-02-30" })).error,
			"Error: since_date must be a date in YYYY-MM-DD format",
		);
	});

	it('include_html must be true or false: the text "false" is refused, not read as true', async () => {
		for (const value of ["false", "true", 0, 1])
			assert.equal(
				(await call(mcp, "get_email", { uid: 1, include_html: value })).error,
				"Error: include_html must be true or false",
			);
		assert.match((await call(mcp, "get_email", { uid: 1, include_html: true })).html, /<p>Hi<\/p>/);
		for (const args of [{}, { include_html: false }, { include_html: null }])
			assert.equal((await call(mcp, "get_email", { uid: 1, ...args })).html, undefined);
	});

	it("\\Noselect counts in any letter case: not selectable in list_folders, never the Trash folder", async () => {
		const selectable = Object.fromEntries((await call(mcp, "list_folders")).map((f) => [f.path, f.selectable]));
		assert.deepEqual(selectable, { INBOX: true, Trash: false, "Trash/Bin": true, Upper: false, "Upper/Leaf": true });
		// Only what resolveSpecialFolder reads of a folder and of the config.
		const box = (path: string, ...flags: string[]): ListResponse =>
			({ path, name: path.split("/").at(-1), delimiter: "/", flags: new Set(flags) }) as ListResponse;
		const list = async (): Promise<ListResponse[]> => [box("Trash", "\\noselect"), box("Trash/Bin")];
		const config = { folders: {} } as AccountConfig;
		assert.equal(await resolveSpecialFolder({ list }, config, "trash"), "Trash/Bin");
	});

	it("searchUids: no folder open (imapflow's undefined) is the error a refused SEARCH is, never a list", async () => {
		for (const answer of [undefined, false] as const)
			await assert.rejects(searchUids({ search: async () => answer }, { all: true }, "Box"), {
				message: 'The server refused to search "Box"',
			});
		assert.deepEqual(await searchUids({ search: async () => [] }, { all: true }, "Box"), []);
	});
});

describe("a server that refuses SEARCH", () => {
	it('reports an error instead of "no messages" or "not found"', async (t) => {
		const refuseSearch = (server: MockImapServer): void => {
			server.setCommandHandler("UID SEARCH", (connection, parsed, data, callback) => {
				connection.send(
					{ tag: parsed.tag, command: "NO", attributes: [{ type: "TEXT", value: "Search disabled" }] },
					"UID SEARCH",
					parsed,
					data,
				);
				callback();
			});
		};
		const server = await startImap("plain", [refuseSearch]);
		const mcp = await connectMcp(envFor(server.address().port));
		t.after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => server.close(resolve));
		});
		assert.match(
			(await call(mcp, "list_emails")).error,
			/refused to search "INBOX" \(the server said "Search disabled"\)$/,
		);
		assert.match((await call(mcp, "search_emails", { subject: "x" })).error, /refused to search/);
		assert.match((await call(mcp, "mark_email", { uid: 1, seen: true })).error, /refused to search/);
		assert.match((await call(mcp, "delete_email", { uid: 1 })).error, /refused to search/);
	});
});
