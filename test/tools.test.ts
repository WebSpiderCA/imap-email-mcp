// Every tool end to end on both IMAP layouts: listing, reading, search, drafts, replies, moves, deletes, sending.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ImapFlow } from "imapflow";
import { type AddressObject, type ParsedMail, simpleParser } from "mailparser";
import type { SMTPServerAddress } from "smtp-server";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loginError, withImap } from "../src/lib/imapClient.ts";
import type { AccountConfig, ToolArgs, ToolName } from "../src/types/index.ts";
import type { CommandHandler, MockImapServer, MockPlugin } from "./support/hoodiecrow.ts";
import { assertQuotesValue, call, connectMcp, envFor, type ListedTool, type Reply, sendEnv } from "./support/mcp.ts";
import {
	appendRaw,
	type CapturingSmtp,
	inspect,
	type InspectedMessage,
	type LayoutName,
	LAYOUTS,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

/** A message the SMTP server accepted. */
type Received = CapturingSmtp["received"][number];

/** A raw message without the named header fields (each with its folded lines); the body is left alone. */
function withoutFields(raw: string, names: string[]): string {
	const end = raw.indexOf("\r\n\r\n");
	const re = new RegExp(`^(?:${names.join("|")}):.*\\r\\n(?:[ \\t].*\\r\\n)*`, "gim");
	return raw.slice(0, end + 2).replace(re, "") + raw.slice(end + 2);
}

for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	const L = LAYOUTS[layout];

	describe(`${layout} layout`, () => {
		let imap: MockImapServer;
		let port: number;
		let mcp: Client;

		// A fresh mailbox for every test file section; tests below are ordered and share state.
		before(async () => {
			imap = await startImap(layout);
			port = imap.address().port;
			mcp = await connectMcp(envFor(port));
		});
		after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		});

		it("hides send_email and permanent delete by default", async () => {
			const tools = (await mcp.listTools()).tools as ListedTool[];
			const names = tools.map((t) => t.name);
			assert.ok(!names.includes("send_email"));
			assert.ok(names.includes("create_draft"));
			const del = tools.find((t) => t.name === "delete_email") as ListedTool;
			assert.equal(del.inputSchema.properties.permanent, undefined);
			const res = await call(mcp, "send_email", { to: "x@example.com", subject: "s", body: "b" });
			assert.match(res.error, /Sending is disabled/);
			assert.ok(!names.includes("send_draft"));
			assert.match(
				(await call(mcp, "send_draft", { uid: 1 })).error,
				/Sending is disabled.*Send the draft from your mail client/,
			);
		});

		it("lists folders with their real paths and special use", async () => {
			const folders = await call(mcp, "list_folders");
			const paths = folders.map((f) => f.path);
			for (const p of [L.drafts, L.sent, L.trash]) assert.ok(paths.includes(p), `${p} in ${paths}`);
			assert.equal(folders.find((f) => f.path === L.sent)?.special_use, "\\Sent");
		});

		it("list_emails returns only the newest N, newest first", async () => {
			const res = await call(mcp, "list_emails", { limit: 5 });
			assert.deepEqual(
				res.messages.map((m) => m.subject),
				["pending purge", "Message 30", "Message 29", "Message 28", "Message 27"],
			);
			assert.equal(res.total_matches, 31);
		});

		it("list_emails combines unseen_only and since_date", async () => {
			const res = await call(mcp, "list_emails", { unseen_only: true, since_date: "2026-01-21" });
			const subjects = res.messages.map((m) => m.subject).filter((s) => s.startsWith("Message"));
			assert.deepEqual(subjects, ["Message 29", "Message 27", "Message 25", "Message 23", "Message 21"]);
		});

		it('unseen_only must be true or false: the text "false" is refused, not read as true', async () => {
			for (const tool of ["list_emails", "search_emails"] as const) {
				const res = await call(mcp, tool, { unseen_only: "false" });
				assert.equal(res.error, "Error: unseen_only must be true or false", tool);
				const all = await call(mcp, tool, { unseen_only: false, limit: 100 });
				assert.ok(
					all.messages.some((m) => m.seen === true),
					`${tool}: unseen_only: false lists read mail too`,
				);
				const unread = await call(mcp, tool, { unseen_only: true, limit: 100 });
				assert.ok(
					unread.messages.length && unread.messages.every((m) => m.seen === false),
					`${tool}: unseen_only: true lists only unread mail`,
				);
			}
		});

		it("list_emails takes before_date too", async () => {
			const res = await call(mcp, "list_emails", { since_date: "2026-01-10", before_date: "2026-01-13" });
			assert.deepEqual(
				res.messages.map((m) => m.subject),
				["Message 12", "Message 11", "Message 10"],
			);
		});

		it("an unparsable Date header does not break listing or reading", async () => {
			const res = await call(mcp, "list_emails", { folder: L.odd });
			assert.ok(!res.error, res.error);
			assert.equal(res.messages.find((m) => m.subject === "bad date")?.date, "soon");
			assert.ok(!(await call(mcp, "get_email", { folder: L.odd, uid: 1 })).error);
		});

		it("get_email gives a Date header that isn't a date as the listing does, never the time of the call (R3.0a)", async () => {
			const email = await call(mcp, "get_email", { uid: 1, folder: L.odd });
			assert.equal(email.subject, "bad date");
			assert.equal(email.date, "soon");
			const dated = await call(mcp, "get_email", { uid: 4, folder: L.odd });
			assert.equal(dated.date, "2026-06-02T09:30:00.000Z");
			assert.equal((await call(mcp, "get_email", { uid: 2, folder: L.odd })).date, undefined);
		});

		it("rejects UID ranges, wildcards and junk", async () => {
			for (const uid of ["1:*", "1,2", "*", 0, -1, 1.5, "abc"]) {
				const res = await call(mcp, "delete_email", { uid });
				assert.ok(res.error, `uid ${JSON.stringify(uid)} should be rejected`);
				assert.match(res.error, /single positive integer/);
			}
			assert.equal((await inspect(port, "INBOX")).length, 31, "nothing was deleted");
		});

		it("get_email truncates text, omits HTML unless asked, and does not mark as read", async () => {
			const long = await call(mcp, "get_email", { uid: 3 + 1, max_chars: 200 });
			assert.equal(long.text.length, 200);
			assert.equal(long.text_truncated, true);
			const html = await call(mcp, "get_email", { uid: 5 });
			assert.equal(html.html, undefined);
			assert.equal(html.has_html, true);
			assert.match(html.text, /Hello/);
			const withHtml = await call(mcp, "get_email", { uid: 5, include_html: true });
			assert.match(withHtml.html, /<b>world<\/b>/);
			const { flags } = (await inspect(port, "INBOX")).find((m) => m.uid === 5) as InspectedMessage;
			assert.ok(!flags.includes("\\Seen"), "reading must not set \\Seen");
			assert.match((await call(mcp, "get_email", { uid: 999 })).error, /No message with UID 999/);
		});

		it("get_email validates max_chars, caps it, and pages long bodies with offset", async () => {
			for (const max_chars of ["abc", 1.5, 50, -1]) {
				assert.match((await call(mcp, "get_email", { uid: 4, max_chars })).error, /max_chars must be a whole number/);
			}
			assert.match((await call(mcp, "get_email", { uid: 4, offset: -1 })).error, /offset must be a whole number/);
			const first = await call(mcp, "get_email", { uid: 4, max_chars: 200 });
			assert.equal(first.text_next_offset, 200);
			const second = await call(mcp, "get_email", { uid: 4, max_chars: 200, offset: first.text_next_offset });
			assert.equal(second.text_offset, 200);
			assert.equal(first.text + second.text, (await call(mcp, "get_email", { uid: 4, max_chars: 400 })).text);
			for (const max_chars of [100001, 1000000000]) {
				const over = await call(mcp, "get_email", { folder: L.odd, uid: 3, max_chars });
				assert.match(over.error, /max_chars must be a whole number from 100 to 100000/, "refused, as the schema says");
			}
			const huge = await call(mcp, "get_email", { folder: L.odd, uid: 3, max_chars: 100000 });
			assert.equal(huge.text.length, 100000, "the ceiling itself is allowed");
			assert.equal(huge.text_total_chars, 120000);
			const tail = await call(mcp, "get_email", {
				folder: L.odd,
				uid: 3,
				max_chars: 100000,
				offset: huge.text_next_offset,
			});
			assert.equal(tail.text.length, 20000);
			assert.equal(tail.text_truncated, undefined, "last window is not truncated");
			const past = await call(mcp, "get_email", { uid: 4, offset: 900000 });
			assert.equal(past.text, "");
			assert.equal(past.text_past_end, true, "an offset past the end is marked, not an empty email");
			assert.equal(tail.text_past_end, undefined);
			for (const offset of [1e21, 2e9]) {
				assert.match(
					(await call(mcp, "get_email", { uid: 4, offset })).error,
					/offset must be a whole number from 0 to 1000000000/,
				);
			}
		});

		it("get_email pages the HTML separately with html_offset", async () => {
			const first = await call(mcp, "get_email", { uid: 5, include_html: true, max_chars: 100 });
			assert.equal(first.html_next_offset, 100);
			const next = await call(mcp, "get_email", { uid: 5, include_html: true, max_chars: 100, html_offset: 100 });
			assert.equal(next.html_offset, 100);
			assert.equal(next.text_offset, undefined, "the text window stays at its own offset");
			assert.equal(
				first.html + next.html,
				(await call(mcp, "get_email", { uid: 5, include_html: true, max_chars: 200 })).html,
			);
		});

		it("search_emails matches subject and sender", async () => {
			const res = await call(mcp, "search_emails", { subject: "Message 1", from: "sender12" });
			assert.deepEqual(
				res.messages.map((m) => m.uid),
				[12],
			);
		});

		it("search_emails refuses a criterion that is not text instead of listing everything", async () => {
			for (const [key, value, kind] of [
				["subject", { path: "/etc/passwd" }, "an object"],
				["from", 12, "a number"],
				["to", ["a"], "an array"],
				["body", false, "a boolean"],
			] as const) {
				const res = await call(mcp, "search_emails", { [key]: value });
				assert.match(res.error ?? "", new RegExp(`${key} must be text, not ${kind}`), `search_emails refuses ${key}`);
			}
			const blank = await call(mcp, "search_emails", { subject: "  ", from: "sender12" });
			assert.deepEqual(
				blank.messages.map((m) => m.uid),
				[12],
				"a blank criterion is still ignored",
			);
		});

		it("create_draft saves to the real Drafts folder and blocks header injection", async () => {
			const res = await call(mcp, "create_draft", {
				to: "friend@example.com",
				subject: "Café ünïcode\r\nBcc: evil@attacker.example",
				body: "Draft body",
				bcc: "boss@example.com",
			});
			assert.equal(res.folder, L.drafts);
			const drafts = await inspect(port, L.drafts);
			const d = drafts.find((m) => m.parsed.subject?.startsWith("Café"));
			assert.ok(d, "draft saved");
			assert.equal(d.parsed.subject, "Café ünïcode Bcc: evil@attacker.example");
			assert.equal((d.parsed.bcc as AddressObject).text, "boss@example.com", "only the real Bcc");
			assert.ok(!/^Bcc: evil/im.test(d.raw), "no injected header");
			assert.match(d.raw, /^Subject: =\?UTF-8\?/m, "non-ASCII subject is encoded");
			assert.ok(d.flags.includes("\\Draft"));
		});

		it("refuses a non-text body or html, so no local file or URL can be read into a message", async () => {
			const dir = mkdtempSync(join(tmpdir(), "imap-mcp-secret-"));
			const secretFile = join(dir, "secret.txt");
			const secret = `SECRET-${Math.random().toString(36).slice(2)}`;
			writeFileSync(secretFile, secret);
			const smtp = await startSmtp();
			const client = await connectMcp(
				envFor(port, {
					ALLOW_SEND: "true",
					SMTP_HOST: "127.0.0.1",
					SMTP_PORT: String(smtp.port),
					SMTP_SECURE: "false",
				}),
			);
			try {
				const fileArg = { path: secretFile };
				const draft = await call(client, "create_draft", { to: "x@example.com", subject: "leak", body: fileArg });
				assert.match(draft.error, /body must be text, not an object/);
				const viaHtml = await call(client, "create_draft", {
					to: "x@example.com",
					subject: "leak",
					html: { href: "http://127.0.0.1:9/" },
				});
				assert.match(viaHtml.error, /html must be text, not an object/);
				const sent = await call(client, "send_email", { to: "x@example.com", subject: "leak", body: fileArg });
				assert.match(sent.error, /body must be text, not an object/);
				const sentHtml = await call(client, "send_email", { to: "x@example.com", subject: "leak", html: fileArg });
				assert.match(sentHtml.error, /html must be text, not an object/);
				const sentCc = await call(client, "send_email", {
					to: "x@example.com",
					cc: ["y@example.com"],
					subject: "leak",
					body: "b",
				});
				assert.match(sentCc.error, /cc must be text, not an array/);
				const sentReply = await call(client, "send_email", { reply_to_uid: 3, body: fileArg });
				assert.match(sentReply.error, /body must be text, not an object/);
				assert.equal(smtp.received.length, 0, "nothing reached the SMTP server");
				for (const [key, value, kind] of [
					["to", { address: "x@example.com" }, "an object"],
					["cc", 7, "a number"],
					["bcc", true, "a boolean"],
					["subject", fileArg, "an object"],
					["body", 42, "a number"],
				] as const) {
					const res = await call(client, "create_draft", {
						to: "x@example.com",
						subject: "s",
						body: "b",
						[key]: value,
					});
					assert.match(res.error ?? "", new RegExp(`${key} must be text, not ${kind}`), `create_draft refuses ${key}`);
				}
				const reply = await call(client, "create_draft", { reply_to_uid: 3, html: fileArg });
				assert.match(reply.error, /html must be text, not an object/);
				await call(client, "create_draft", { to: "x@example.com", subject: "to update", body: "plain" });
				const drafted = (await call(client, "list_drafts")).messages.find((m) => m.subject === "to update");
				const { uid } = drafted as { uid: number };
				for (const key of ["html", "body", "subject", "to", "cc", "bcc"]) {
					const updated = await call(client, "update_draft", { uid, [key]: fileArg });
					assert.match(
						updated.error ?? "",
						new RegExp(`${key} must be text, not an object`),
						`update_draft refuses ${key}`,
					);
				}
				const drafts = await inspect(port, L.drafts);
				assert.ok(!drafts.some((m) => m.raw.includes(secret)), "the secret never reached Drafts");
				const kept = drafts.filter((m) => m.parsed.subject === "to update");
				assert.equal(kept.length, 1, "the refused updates left one draft");
				assert.equal(kept[0]?.parsed.text?.trim(), "plain", "the refused updates left the draft as it was");
			} finally {
				await client.close();
				await new Promise<void>((resolve) => smtp.server.close(resolve));
				rmSync(dir, { recursive: true, force: true });
			}
		});

		it("create_draft as a reply threads correctly", async () => {
			const res = await call(mcp, "create_draft", { reply_to_uid: 3, body: "Thanks!" });
			assert.equal(res.subject, "Re: Message 3");
			assert.equal(res.to, "Replies <replies@example.com>");
			const d = (await inspect(port, L.drafts)).find((m) => m.parsed.subject === "Re: Message 3");
			assert.equal(d?.parsed.inReplyTo, "<msg3@example.com>");
			assert.deepEqual(d?.parsed.references, ["<root@example.com>", "<parent@example.com>", "<msg3@example.com>"]);
		});

		it("a reply goes to the real address, whatever the display name says", async () => {
			const res = await call(mcp, "create_draft", { reply_to_uid: 2, reply_to_folder: L.odd, body: "hi" });
			assert.ok(!res.error, res.error);
			const d = (await inspect(port, L.drafts)).find((m) => m.parsed.subject === "Re: tricky name");
			assert.deepEqual(
				(d?.parsed.to as AddressObject).value.map((a) => a.address),
				["a@original.example"],
			);
		});

		describe("replies: reply_all and the quoted original", () => {
			let client: Client;
			before(async () => {
				client = await connectMcp(envFor(port, { SMTP_USER: "alias@example.com" }));
			});
			after(async () => {
				await client.close();
			});
			const reply = (uid: number, args: ToolArgs): Promise<Reply<"create_draft">> =>
				call(client, "create_draft", { reply_to_uid: uid, reply_to_folder: L.odd, ...args });
			// Typed as found: all but one test read the draft, and fail when there is none.
			const saved = async (subject: string): Promise<InspectedMessage> =>
				(await inspect(port, L.drafts)).find((m) => m.parsed.subject === `Re: ${subject}`) as InspectedMessage;
			// mailparser gives a list only for a header that comes twice.
			const addresses = (field: ParsedMail["to"]): string[] =>
				field ? (field as AddressObject).value.map((a) => (a.address as string).toLowerCase()) : [];

			it("reply_all: To is Reply-To plus the original To, Cc the original Cc, without your own addresses or repeats", async () => {
				const res = await reply(4, { reply_all: true, subject: "all", body: "Thanks" });
				assert.ok(!res.error, res.error);
				const d = await saved("all");
				assert.deepEqual(addresses(d.parsed.to), ["sam.reply@example.com", "alice@example.com"]);
				assert.deepEqual(
					addresses(d.parsed.cc),
					["bob@example.com", "carol@example.com"],
					"alias (SMTP_USER) and the repeated alice are gone",
				);
				assert.equal((d.parsed.to as AddressObject).value[0]?.name, "Sam Lists");
				assert.equal(res.to, "Sam Lists <sam.reply@example.com>, Alice <alice@example.com>");
				assert.equal(res.cc, "Bob <bob@example.com>, Carol <carol@example.com>");

				await reply(4, { subject: "one", body: "Thanks" });
				const one = await saved("one");
				assert.deepEqual(addresses(one.parsed.to), ["sam.reply@example.com"], "without reply_all: Reply-To only");
				assert.equal(one.parsed.cc, undefined);

				await reply(6, { reply_all: true, subject: "fallback" });
				const fallback = await saved("fallback");
				assert.deepEqual(addresses(fallback.parsed.to), ["dave@example.com"], "an empty To takes the first Cc");
				assert.deepEqual(addresses(fallback.parsed.cc), ["erin@example.com"]);

				for (const [args, fields] of [
					[{ reply_all: true }, "Reply-To/From, To and Cc"],
					[{}, "Reply-To/From"],
				] as const) {
					assert.equal(
						(await reply(7, { ...args, subject: "nobody" })).error,
						`Error: No one to reply to: every address in the original's ${fields} is your own (EMAIL_FROM, SMTP_USER or IMAP_USER). Give to.`,
					);
				}
				assert.equal(
					(await reply(3, { reply_all: true, subject: "nobody" })).error,
					"Error: No one to reply to: the original has no address in its Reply-To/From, To and Cc. Give to.",
					"with reply_all the message names the fields it read",
				);
				// B12 (B3 N4, D19): your own message to others (UID 6: from you, Cc Dave and Erin) suggests reply_all
				assert.equal(
					(await reply(6, { subject: "nobody" })).error,
					"Error: No one to reply to: every address in the original's Reply-To/From is your own (EMAIL_FROM, SMTP_USER or IMAP_USER). " +
						"Give to, or give reply_all: true to reply to the original's other recipients.",
				);
				// ... and so does a message with no Reply-To/From but someone else in To (UID 11)
				assert.equal(
					(await reply(11, { subject: "nobody" })).error,
					"Error: No one to reply to: the original has no address in its Reply-To/From. Give to, or give reply_all: true to reply to the original's other recipients.",
				);
				assert.equal(await saved("nobody"), undefined, "nothing saved");
			});

			it("an explicit to or cc replaces the computed field", async () => {
				await reply(4, { reply_all: true, subject: "cc given", cc: "Zed <zed@example.com>" });
				const ccGiven = await saved("cc given");
				assert.deepEqual(addresses(ccGiven.parsed.to), ["sam.reply@example.com", "alice@example.com"]);
				assert.deepEqual(addresses(ccGiven.parsed.cc), ["zed@example.com"]);
				await reply(4, { reply_all: true, subject: "to given", to: "bob@example.com" });
				const toGiven = await saved("to given");
				assert.deepEqual(addresses(toGiven.parsed.to), ["bob@example.com"]);
				assert.deepEqual(
					addresses(toGiven.parsed.cc),
					["alice@example.com", "carol@example.com"],
					"computed Cc without the given To",
				);
			});

			it('quotes the original below the body: attribution, "> " on every line, a cap, and no quote when asked', async () => {
				await reply(4, { subject: "quoted", body: "Thanks\n" });
				const quoted = await saved("quoted");
				assert.equal(
					quoted.parsed.text?.replace(/\n$/, ""),
					"Thanks\n\nOn Tue, 02 Jun 2026 09:30:00 +0000, Sam wrote:\n> Line one\n> \n> Line three",
				);
				assert.equal(quoted.parsed.html, false, "no HTML part unless the reply has html");

				await reply(1, { subject: "undated", body: "ok" });
				const undated = await saved("undated");
				assert.equal(
					undated.parsed.text?.replace(/\n$/, ""),
					"ok\n\na@example.com wrote:\n> x",
					'an unparsable Date: no "On <date>,"',
				);

				await reply(8, { subject: "long", body: "ok" });
				const lines = ((await saved("long")).parsed.text as string).replace(/\n$/, "").split("\n");
				assert.equal(lines[2], "long@example.com wrote:");
				const quotedLines = lines.slice(3);
				assert.ok(
					quotedLines.every((l) => l.startsWith("> ")),
					'every quoted line starts with "> "',
				);
				assert.equal(quotedLines.at(-1), "> [quoted text truncated]");
				assert.equal(
					quotedLines
						.slice(0, -1)
						.map((l) => l.slice(2))
						.join("\n").length,
					50000,
					"the original is cut at 50,000 characters",
				);

				await reply(10, { subject: "astral", body: "ok" });
				const astral = ((await saved("astral")).parsed.text as string).replace(/\n$/, "").split("\n");
				assert.deepEqual(
					astral.slice(3),
					[`> ${"\u{1F600}".repeat(50000)}`, "> [quoted text truncated]"],
					"the cap counts code points and splits none",
				);

				assert.match(
					(await reply(3, { subject: "no sender" })).error,
					/No one to reply to: the original has no address in its Reply-To\/From\. Give to\./,
				);
				await reply(3, { subject: "no sender", to: "x@example.com", body: "ok" });
				assert.equal(
					(await saved("no sender")).parsed.text?.split("\n")[2],
					"the sender wrote:",
					"an original without From",
				);

				await reply(4, { subject: "unquoted", body: "Just this", quote_original: false });
				assert.equal((await saved("unquoted")).parsed.text?.trim(), "Just this");

				assert.match((await reply(4, { subject: "bad", reply_all: "yes" })).error, /reply_all must be true or false/);
				const sender = await connectMcp(
					envFor(port, { ALLOW_SEND: "true", SMTP_HOST: "127.0.0.1", SMTP_PORT: "9", SMTP_SECURE: "false" }),
				);
				try {
					for (const [c, tool] of [
						[client, "create_draft"],
						[sender, "send_email"],
					] as const) {
						for (const key of ["reply_all", "quote_original"]) {
							const res = await call(c, tool, { to: "a@example.com", subject: "not a reply", [key]: false });
							assert.equal(res.error, `Error: ${key} is used only with reply_to_uid`, tool);
						}
					}
				} finally {
					await sender.close();
				}
			});

			it("the HTML quote is the original's text, escaped; the original's HTML is never copied", async () => {
				await reply(5, { subject: "html quote", body: "Plain", html: "<p>Mine</p>" });
				const d = await saved("html quote");
				// It was given html, so it isn't false.
				const html = d.parsed.html as string;
				assert.ok(
					html.startsWith("<p>Mine</p><p>On Tue, 02 Jun 2026 09:30:00 +0000, Sam wrote:</p><blockquote>"),
					html,
				);
				assert.match(
					html,
					/<blockquote>Watch &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;this&quot;<\/blockquote>/,
				);
				assert.doesNotMatch(html, /<script|ORIGINAL-HTML-MARKER|tracker\.example/);
				assert.match(
					d.parsed.text as string,
					/^> Watch <script>alert\(1\)<\/script> & "this"$/m,
					"the text quote is the text as written",
				);
				await reply(4, { subject: "html lines", body: "b", html: "<p>h</p>" });
				assert.match(
					(await saved("html lines")).parsed.html as string,
					/<blockquote>Line one<br><br>Line three<\/blockquote>$/,
				);
			});

			it('with reply_all a display name holding "," and "<" never becomes a recipient', async () => {
				await reply(9, { reply_all: true, subject: "tricky all" });
				const d = await saved("tricky all");
				assert.deepEqual(addresses(d.parsed.to), ["a@original.example", "to@original.example"]);
				assert.deepEqual(addresses(d.parsed.cc), ["cc@original.example"]);
				await reply(2, { reply_all: true, subject: "tricky name" });
				assert.deepEqual(addresses((await saved("tricky name")).parsed.to), ["a@original.example"]);
			});

			it("send_email with reply_all sends to To and Cc and quotes the original", async () => {
				const smtp = await startSmtp();
				const sender = await connectMcp(
					envFor(port, {
						ALLOW_SEND: "true",
						SMTP_HOST: "127.0.0.1",
						SMTP_PORT: String(smtp.port),
						SMTP_SECURE: "false",
						SMTP_USER: "alias@example.com",
					}),
				);
				try {
					const res = await call(sender, "send_email", {
						reply_to_uid: 4,
						reply_to_folder: L.odd,
						reply_all: true,
						body: "Sent",
					});
					assert.ok(res.sent, res.error);
					const wire = smtp.received.at(-1) as Received;
					assert.deepEqual(wire.envelope.rcptTo.map((r) => r.address.toLowerCase()).sort(), [
						"alice@example.com",
						"bob@example.com",
						"carol@example.com",
						"sam.reply@example.com",
					]);
					const quote = /^Sent\n\nOn Tue, 02 Jun 2026 09:30:00 \+0000, Sam wrote:\n> Line one$/m;
					assert.match((await simpleParser(wire.raw)).text as string, quote);
					assert.equal(res.sent_copy, `saved to "${L.sent}"`);
					const copy = (await inspect(port, L.sent)).find((m) => m.parsed.messageId === res.message_id);
					assert.ok(copy, "a Sent copy with the same Message-ID");
					assert.match(copy.parsed.text as string, quote, "the Sent copy carries the quote");
				} finally {
					await sender.close();
					await new Promise<void>((resolve) => smtp.server.close(resolve));
				}
			});
		});

		it("get_draft returns the HTML body", async () => {
			await call(mcp, "create_draft", {
				to: "h@example.com",
				subject: "html draft",
				body: "plain",
				html: "<p>rich</p>",
			});
			const listed = (await call(mcp, "list_drafts")).messages.find((m) => m.subject === "html draft");
			const draft = await call(mcp, "get_draft", { uid: listed?.uid });
			assert.match(draft.html, /<p>rich<\/p>/);
			assert.equal(draft.text.trim(), "plain");
		});

		it("update_draft keeps unchanged fields and saves before removing the old draft", async () => {
			const { messages } = await call(mcp, "list_drafts");
			const before = messages.find((m) => m.subject === "Re: Message 3") as { uid: number };
			const res = await call(mcp, "update_draft", { uid: before.uid, body: "Thanks again!" });
			assert.equal(res.updated, true);
			const drafts = await inspect(port, L.drafts);
			const fresh = drafts.find((m) => m.uid === res.new_uid) as InspectedMessage;
			assert.equal(fresh.parsed.subject, "Re: Message 3");
			assert.deepEqual((fresh.parsed.to as AddressObject).value, [{ name: "Replies", address: "replies@example.com" }]);
			assert.equal(fresh.parsed.text?.trim(), "Thanks again!");
			assert.equal(fresh.parsed.inReplyTo, "<msg3@example.com>", "threading kept");
			const old = drafts.find((m) => m.uid === before.uid);
			if (layout === "gmail") {
				assert.equal(old, undefined, "old draft removed with UID EXPUNGE");
			} else {
				assert.ok(old?.flags.includes("\\Deleted"), "old draft only flagged without UIDPLUS");
				assert.match(res.old_draft, /flagged/);
				assert.ok(
					drafts.some((m) => m.parsed.subject === "other draft"),
					"unrelated \\Deleted draft untouched",
				);
			}
			assert.match((await call(mcp, "update_draft", { uid: 999, body: "x" })).error, /No draft with UID 999/);
		});

		it("mark_email sets and clears flags", async () => {
			const res = await call(mcp, "mark_email", { uid: 7, seen: true, flagged: true });
			assert.ok(res.flags!.includes("\\Seen") && res.flags!.includes("\\Flagged"));
			const res2 = await call(mcp, "mark_email", { uid: 7, seen: false });
			assert.ok(!res2.flags!.includes("\\Seen") && res2.flags!.includes("\\Flagged"));
		});

		if (layout === "gmail") {
			it("move_email and delete_email move one message without purging others", async () => {
				const moved = await call(mcp, "move_email", { uid: 9, target_folder: "Archive" });
				assert.equal(moved.moved, true);
				assert.equal(moved.partial, undefined);
				assert.equal(moved.source_message, "removed");
				const archived = (await inspect(port, L.archive)).find((m) => m.uid === moved.new_uid);
				assert.equal(archived?.parsed.subject, "Message 9", "new_uid is the message in the target folder");
				const del = await call(mcp, "delete_email", { uid: 11 });
				assert.equal(del.moved_to, L.trash);
				const inbox = await inspect(port, "INBOX");
				assert.ok(!inbox.some((m) => m.uid === 9 || m.uid === 11));
				assert.ok(
					inbox.some((m) => m.parsed.subject === "pending purge"),
					"other \\Deleted message survives",
				);
				assert.ok((await inspect(port, L.trash)).some((m) => m.parsed.subject === "Message 11"));
				const again = await call(mcp, "delete_email", { uid: del.new_uid, folder: L.trash });
				assert.match(again.error, /already in Trash/);
				assert.match((await call(mcp, "delete_email", { uid: 13, permanent: true })).error, /disabled/);
			});

			it("permanent delete, when enabled, removes only that message", async (t) => {
				const client = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: "true" }));
				t.after(() => client.close());
				const res = await call(client, "delete_email", { uid: 13, permanent: true });
				assert.equal(res.permanent, true);
				assert.equal(res.deleted, true);
				const inbox = await inspect(port, "INBOX");
				assert.ok(!inbox.some((m) => m.uid === 13));
				assert.ok(
					inbox.some((m) => m.parsed.subject === "pending purge"),
					"other \\Deleted message survives",
				);
			});
		} else {
			it("without MOVE/UIDPLUS, move and delete copy and only flag the original (no purge)", async (t) => {
				const moved = await call(mcp, "move_email", { uid: 9, target_folder: L.archive });
				assert.equal(moved.moved, true, "flagged \\Deleted is a completed move on these servers");
				assert.equal(moved.partial, undefined);
				// With one uid, a sentence; with uids, one for each.
				assert.match(moved.source_message as string, /flagged \\Deleted/);
				const del = await call(mcp, "delete_email", { uid: 11 });
				assert.equal(del.moved_to, L.trash);
				assert.match(del.source_message as string, /flagged \\Deleted/);
				assert.equal(del.deleted, true);
				assert.equal(del.partial, undefined);
				const inbox = await inspect(port, "INBOX");
				assert.equal(inbox.length, 31, "nothing purged");
				for (const uid of [9, 11]) assert.ok(inbox.find((m) => m.uid === uid)?.flags.includes("\\Deleted"));
				assert.ok(
					inbox.some((m) => m.parsed.subject === "pending purge"),
					"other \\Deleted message untouched",
				);
				assert.equal(moved.new_uid, null, "without UIDPLUS the server reports no COPYUID");
				assert.ok((await inspect(port, L.archive)).some((m) => m.parsed.subject === "Message 9"));
				assert.ok((await inspect(port, L.trash)).some((m) => m.parsed.subject === "Message 11"));
				const client = await connectMcp(envFor(port, { ALLOW_PERMANENT_DELETE: "true" }));
				t.after(() => client.close());
				assert.match((await call(client, "delete_email", { uid: 13, permanent: true })).error, /lacks UIDPLUS/);
				assert.equal((await inspect(port, "INBOX")).length, 31);
			});
		}

		it("send_email (when enabled) sends, threads, and files a copy in Sent", async (t) => {
			const smtp = await startSmtp();
			const client = await connectMcp(
				envFor(port, {
					ALLOW_SEND: "true",
					SMTP_HOST: "127.0.0.1",
					SMTP_PORT: String(smtp.port),
					SMTP_SECURE: "false",
				}),
			);
			t.after(async () => {
				await client.close();
				await new Promise<void>((resolve) => smtp.server.close(resolve));
			});
			const res = await call(client, "send_email", {
				reply_to_uid: 3,
				body: "Sent reply",
				bcc: "hidden@example.com",
			});
			assert.equal(res.sent, true);
			assert.equal(res.sent_copy, `saved to "${L.sent}"`);
			assert.equal(smtp.received.length, 1);
			const wire = smtp.received[0] as Received;
			assert.deepEqual(wire.envelope.rcptTo.map((r) => r.address).sort(), [
				"hidden@example.com",
				"replies@example.com",
			]);
			assert.ok(!/^Bcc:/im.test(wire.raw), "Bcc header not sent over the wire");
			const onWire = await simpleParser(wire.raw);
			assert.equal(onWire.inReplyTo, "<msg3@example.com>");
			const copy = (await inspect(port, L.sent)).find((m) => m.parsed.messageId === res.message_id);
			assert.ok(copy, "copy in Sent with the same Message-ID");
			assert.equal((copy.parsed.bcc as AddressObject).text, "hidden@example.com", "Sent copy keeps Bcc for the record");
			assert.ok(copy.flags.includes("\\Seen"));
			const tricky = await call(client, "send_email", { reply_to_uid: 2, reply_to_folder: L.odd, body: "hi" });
			assert.ok(tricky.sent, tricky.error);
			assert.deepEqual(
				smtp.received[1]?.envelope.rcptTo.map((r) => r.address),
				["a@original.example"],
			);
		});

		describe("send_draft", () => {
			let smtp: CapturingSmtp;
			let client: Client;
			const draftUid = async (subject: string): Promise<number | undefined> =>
				(await call(client, "list_drafts", { limit: 100 })).messages.find((m) => m.subject === subject)?.uid;
			before(async () => {
				smtp = await startSmtp();
				client = await connectMcp(
					envFor(port, {
						ALLOW_SEND: "true",
						SMTP_HOST: "127.0.0.1",
						SMTP_PORT: String(smtp.port),
						SMTP_SECURE: "false",
					}),
				);
			});
			after(async () => {
				await client.close();
				await new Promise<void>((resolve) => smtp.server.close(resolve));
			});

			it("sends the stored draft unchanged but for Date and Bcc, files it in Sent and removes the draft", async () => {
				await call(client, "create_draft", {
					reply_to_uid: 3,
					subject: "send me",
					body: "Plain words",
					html: "<p>Rich <b>words</b></p>",
					cc: "Copy <copy@example.com>",
					bcc: "hidden@example.com",
				});
				const uid = await draftUid("Re: send me");
				const stored = (await inspect(port, L.drafts)).find((m) => m.uid === uid) as InspectedMessage;
				const before = smtp.received.length;
				const res = await call(client, "send_draft", { uid });
				assert.ok(!res.error, res.error);
				assert.equal(res.sent, true);
				assert.equal(res.partial, undefined);
				assert.equal(res.message_id, stored.parsed.messageId);
				assert.equal(res.sent_copy, `saved to "${L.sent}"`);
				assert.deepEqual(
					res.accepted.sort(),
					["copy@example.com", "hidden@example.com", "replies@example.com"],
					"accepted: the envelope addresses",
				);
				assert.deepEqual(res.rejected, []);
				assert.equal(smtp.received.length, before + 1);
				const wire = smtp.received.at(-1) as Received;
				assert.equal(
					(wire.envelope.mailFrom as SMTPServerAddress).address,
					"me@example.com",
					"envelope sender is the address of EMAIL_FROM",
				);
				assert.deepEqual(wire.envelope.rcptTo.map((r) => r.address).sort(), [
					"copy@example.com",
					"hidden@example.com",
					"replies@example.com",
				]);
				const header = wire.raw.slice(0, wire.raw.indexOf("\r\n\r\n"));
				assert.doesNotMatch(header, /^Bcc:/im, "no Bcc header on the wire");
				assert.doesNotMatch(wire.raw, /hidden@example\.com/, "the Bcc address is nowhere in the message");
				assert.equal(
					withoutFields(wire.raw, ["Date"]),
					withoutFields(stored.raw, ["Date", "Bcc"]),
					"byte-for-byte but for Date and Bcc",
				);
				const onWire = await simpleParser(wire.raw);
				assert.equal(onWire.messageId, stored.parsed.messageId);
				assert.equal(onWire.inReplyTo, "<msg3@example.com>");
				assert.equal(onWire.subject, "Re: send me");
				assert.equal(onWire.html, stored.parsed.html);
				assert.equal(onWire.text, stored.parsed.text);
				assert.equal((header.match(/^Date:/gim) || []).length, 1, "one Date header");

				const copy = (await inspect(port, L.sent)).find((m) => m.parsed.messageId === res.message_id);
				assert.ok(copy, "Sent copy with the same Message-ID");
				assert.equal((copy.parsed.bcc as AddressObject).text, "hidden@example.com", "the Sent copy keeps Bcc");
				assert.equal(
					(copy.parsed.date as Date).getTime(),
					onWire.date?.getTime(),
					"the Sent copy carries the send Date",
				);
				assert.equal(
					withoutFields(copy.raw, ["Date"]),
					withoutFields(stored.raw, ["Date"]),
					"the Sent copy is the draft but for Date",
				);
				assert.ok(copy.flags.includes("\\Seen"));

				const drafts = await inspect(port, L.drafts);
				const left = drafts.find((m) => m.uid === uid);
				if (layout === "gmail") {
					assert.equal(res.draft, "removed");
					assert.equal(left, undefined, "draft removed with UID EXPUNGE");
				} else {
					assert.match(res.draft, /^flagged \\Deleted, not removed/);
					await assertQuotesValue(client, "send_draft", "draft", res.draft);
					assert.ok(left?.flags.includes("\\Deleted"), "draft only flagged without UIDPLUS");
					assert.ok(
						drafts.some((m) => m.parsed.subject === "other draft"),
						"unrelated \\Deleted draft untouched",
					);
				}
				const again = await call(client, "send_draft", { uid });
				assert.match(again.error, layout === "gmail" ? /No message with UID/ : /flagged \\Deleted.*not sending it/);
				assert.equal(smtp.received.length, before + 1, "a retry sends nothing");
			});

			it("removes a folded Bcc whole, sets Date to the send time, and takes recipients from groups, deduped", async () => {
				const raw =
					"From: Me <me@example.com>\r\nTo: a@example.com\r\nCc: Team: c@example.com, A@Example.COM;\r\n" +
					"Bcc: b1@example.com,\r\n b2@example.com\r\nSubject: folded\r\nDate: Mon, 01 Jan 2024 00:00:00 +0000\r\n" +
					"Message-ID: <folded-" +
					layout +
					"@example.com>\r\n\r\nbody line\r\n";
				await appendRaw(port, L.drafts, raw);
				const started = Date.now() - 1000;
				const res = await call(client, "send_draft", { uid: await draftUid("folded") });
				assert.ok(!res.error, res.error);
				const wire = smtp.received.at(-1) as Received;
				assert.deepEqual(
					wire.envelope.rcptTo.map((r) => r.address),
					["a@example.com", "c@example.com", "b1@example.com", "b2@example.com"],
				);
				assert.doesNotMatch(wire.raw, /b[12]@example\.com|^Bcc/im, "both lines of the folded Bcc are gone");
				const { date } = (await simpleParser(wire.raw)) as { date: Date };
				assert.ok(date.getTime() >= started, "Date is the send time, not the saved one");
				assert.equal(withoutFields(wire.raw, ["Date"]), withoutFields(raw, ["Date", "Bcc"]));

				// No Date: one is added first. Two Date fields: they become one.
				for (const [subject, dates] of [
					["undated", ""],
					["twice dated", "Date: Mon, 01 Jan 2024 00:00:00 +0000\r\n".repeat(2)],
				] as const) {
					const plain = `To: a@example.com\r\nSubject: ${subject}\r\n${dates}\r\nbody\r\n`;
					await appendRaw(port, L.drafts, plain);
					assert.ok(!(await call(client, "send_draft", { uid: await draftUid(subject) })).error, subject);
					const { raw: sent } = smtp.received.at(-1) as Received;
					assert.equal((sent.match(/^Date:/gim) || []).length, 1, `${subject}: one Date`);
					if (!dates) assert.match(sent, /^Date: /, "added first");
					assert.equal(withoutFields(sent, ["Date"]), withoutFields(plain, ["Date"]), subject);
				}
			});

			it("refuses a missing UID, a draft without recipients, a \\Deleted draft and an oversized draft, sending nothing", async () => {
				const before = smtp.received.length;
				assert.match((await call(client, "send_draft", { uid: 99999 })).error, /No message with UID 99999/);
				assert.match((await call(client, "send_draft", { uid: "1:*" })).error, /single positive integer/);
				await appendRaw(
					port,
					L.drafts,
					"From: me@example.com\r\nSubject: nobody\r\nTo: undisclosed-recipients:;\r\n\r\nx\r\n",
				);
				const nobody = await draftUid("nobody");
				assert.match((await call(client, "send_draft", { uid: nobody })).error, /no recipients/);
				await appendRaw(port, L.drafts, "To: a@example.com\r\nSubject: binned\r\n\r\nx\r\n", ["\\Draft", "\\Deleted"]);
				assert.match((await call(client, "send_draft", { uid: await draftUid("binned") })).error, /flagged \\Deleted/);
				await appendRaw(
					port,
					L.drafts,
					`To: a@example.com\r\nSubject: huge draft\r\n\r\n${"x".repeat(25 * 1024 * 1024)}\r\n`,
				);
				assert.match(
					(await call(client, "send_draft", { uid: await draftUid("huge draft") })).error,
					/at most 26214400 bytes \(25 MiB\)/,
				);
				assert.equal(smtp.received.length, before, "nothing sent");
				const kept = (await inspect(port, L.drafts)).find((m) => m.uid === nobody);
				assert.ok(kept && !kept.flags.includes("\\Deleted"), "a refused draft is untouched");
			});

			it("sends a draft once when two send_draft calls for it run at the same time", async () => {
				await call(client, "create_draft", { to: "a@example.com", subject: "twice at once", body: "x" });
				const uid = await draftUid("twice at once");
				const before = smtp.received.length;
				const results = await Promise.all([call(client, "send_draft", { uid }), call(client, "send_draft", { uid })]);
				assert.equal(smtp.received.length, before + 1, "one message on the wire");
				assert.equal(results.filter((r) => r.sent === true).length, 1);
				assert.match(results.find((r) => r.error)?.error as string, /already being sent by another send_draft call/);
			});

			it("leaves the draft untouched when the SMTP server refuses the message", async () => {
				const refusing = await startSmtp({ rejectData: true });
				const c = await connectMcp(
					envFor(port, {
						ALLOW_SEND: "true",
						SMTP_HOST: "127.0.0.1",
						SMTP_PORT: String(refusing.port),
						SMTP_SECURE: "false",
					}),
				);
				try {
					await call(c, "create_draft", { to: "a@example.com", subject: "refused send", body: "x" });
					const uid = await draftUid("refused send");
					const res = await call(c, "send_draft", { uid });
					assert.match(res.error, /Message refused/);
					const left = (await inspect(port, L.drafts)).find((m) => m.uid === uid);
					assert.ok(left && !left.flags.includes("\\Deleted"), "still in Drafts, unflagged");
					assert.ok(!(await inspect(port, L.sent)).some((m) => m.parsed.subject === "refused send"), "no Sent copy");
				} finally {
					await c.close();
					await new Promise<void>((resolve) => refusing.server.close(resolve));
				}
			});
		});
	});
}

// The 2.3 live check: every tool reported a refused login as only "Error: Command failed". imapflow's error carries
// authenticationFailed and the server's text; withImap's error names the account and quotes that text, never the
// password.
for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
	describe(`${layout} layout: a refused login names the account and the server's reason (2.3 live check)`, () => {
		const PASSWORD = "wrong-Secret-9";
		const TOOLS: [tool: ToolName, args: ToolArgs][] = [
			["list_folders", {}],
			["list_emails", {}],
			["search_emails", { subject: "x" }],
			["get_email", { uid: 1 }],
			["get_thread", { uid: 1 }],
			["sender_stats", {}],
			["create_folder", { path: "New" }],
			["copy_email", { uid: 1, target_folder: "New" }],
			["list_drafts", {}],
		];
		const REFUSED = 'Error: Login failed for account "default": Login failed: authentication failure';
		const refusedLogin = async (plugins: string[], check: (error: string, tool: string) => void): Promise<void> => {
			const imap = await startImap(layout, plugins);
			const mcp = await connectMcp(envFor(imap.address().port, { IMAP_PASSWORD: PASSWORD }));
			try {
				for (const [tool, args] of TOOLS) {
					const res = await call(mcp, tool, args);
					check(res.error, tool);
					assert.ok(!res.error.includes(PASSWORD), `${tool}: no password`);
				}
			} finally {
				await mcp.close();
				await new Promise<void>((resolve) => imap.close(resolve));
			}
		};

		it('every tool says "Login failed for account "default": <the server\'s text>"', async () => {
			await refusedLogin([], (error, tool) => assert.equal(error, REFUSED, tool));
		});

		it("a server listing X-GM-EXT-1 adds that Gmail needs an app password", async () => {
			const advice = "Gmail needs an app password (2-step verification on); see the README";
			await refusedLogin(["X-GM-EXT-1"], (error, tool) => assert.equal(error, `${REFUSED}. ${advice}`, tool));
		});
	});
}

describe("loginError: what a refused login says (2.3 live check)", () => {
	// All that loginError reads of a config.
	const config = (host: string, pass: string = "pw-Secret"): AccountConfig =>
		({ name: "work", imap: { host, pass } }) as AccountConfig;
	const refused = (props: { responseText?: string }): Error =>
		Object.assign(new Error("Command failed"), { authenticationFailed: true, ...props });
	/** The message for a refused login whose server text is `responseText`. */
	const said = (
		responseText: string,
		{
			host = "mail.example.com",
			pass,
			caps = new Map(),
		}: { host?: string; pass?: string; caps?: ImapFlow["capabilities"] } = {},
	): string => loginError(config(host, pass), caps, refused({ responseText })).message;
	const PREFIX = 'Login failed for account "work": ';
	const ADVICE = "Gmail needs an app password (2-step verification on); see the README";

	it("the server's response text for the bare \"Command failed\"; imapflow's own message otherwise", () => {
		assert.equal(said("Invalid credentials (Failure)"), `${PREFIX}Invalid credentials (Failure)`);
		const own = Object.assign(new Error("No password configured"), { authenticationFailed: true });
		assert.equal(loginError(config("mail.example.com"), new Map(), own).message, `${PREFIX}No password configured`);
		const bare = loginError({ imap: { host: "h" } } as AccountConfig, new Map(), refused({})).message;
		assert.equal(bare, 'Login failed for account "default": the server refused the login');
	});

	it("a Gmail host gets the app-password advice, by name or by X-GM-EXT-1", () => {
		for (const host of ["imap.gmail.com", "IMAP.Gmail.com ", "imap.googlemail.com"]) {
			assert.equal(
				said("Invalid credentials (Failure)", { host }),
				`${PREFIX}Invalid credentials (Failure). ${ADVICE}`,
				host,
			);
		}
		assert.equal(said("No", { caps: new Map([["X-GM-EXT-1", true]]) }), `${PREFIX}No. ${ADVICE}`);
		assert.doesNotMatch(said("No"), /Gmail/);
	});

	it("a server text that ends a sentence gets the advice without a second period (SWEEP-2.3 review)", () => {
		assert.equal(
			said("Invalid credentials (Failure).", { host: "imap.gmail.com" }),
			`${PREFIX}Invalid credentials (Failure). ${ADVICE}`,
		);
		assert.equal(said("Try again!", { host: "imap.gmail.com" }), `${PREFIX}Try again! ${ADVICE}`);
	});

	it("an echoed password replaced, one line, at most 300 characters of the server's text; any other error unchanged", () => {
		assert.equal(said("bad password pw-Secret\r\nfor\u{202E} you"), `${PREFIX}bad password [password] for you`);
		assert.equal(said("x".repeat(1000)), `${PREFIX}${"x".repeat(300)}...`);
		const other = new Error("Connection timed out");
		assert.equal(loginError(config("h"), new Map(), other), other);
	});

	it("the 300 are code points: a character outside the BMP counts once and is never split (SWEEP-2.3 review)", () => {
		const smile = "\u{1F600}";
		assert.equal(said(smile.repeat(400)), `${PREFIX}${smile.repeat(300)}...`);
		assert.equal(said(`${"x".repeat(299)}${smile}${smile}`), `${PREFIX}${"x".repeat(299)}${smile}...`);
	});

	// SWEEP-2.3 review: the replacement was exact (case-sensitive) and ran after the text was put on one line, so a
	// password with a run of spaces or a tab, echoed as sent, came back with its spacing collapsed.
	it("the password is replaced in any letter case, as sent or with its spacing put on one line, and only as itself", () => {
		assert.equal(said("bad PW-SECRET and pw-secret"), `${PREFIX}bad [password] and [password]`);
		assert.equal(said("bad a  b\tc x", { pass: "a  b\tc" }), `${PREFIX}bad [password] x`);
		assert.equal(said("bad a\r\n b c x", { pass: "a  b\tc" }), `${PREFIX}bad [password] x`);
		assert.equal(said("p.a$s(1) and pXa$s(1)", { pass: "p.a$s(1)" }), `${PREFIX}[password] and pXa$s(1)`);
	});

	// 2.3 audit, AC6: the forms imapflow itself sends were shown: LOGIN's quoted string, AUTHENTICATE's base64.
	it("the password is replaced as LOGIN quotes it and as AUTHENTICATE PLAIN and LOGIN send it in base64", () => {
		const pass = 'pa"ss\\word';
		assert.equal(
			said('Invalid arguments: LOGIN "me" "pa\\"ss\\\\word"', { pass }),
			`${PREFIX}Invalid arguments: LOGIN "me" "[password]"`,
		);
		const plain = Buffer.from("\0u\0hunter2").toString("base64");
		const alone = Buffer.from("hunter2").toString("base64");
		const loginAs = (responseText: string): string =>
			loginError(
				{ name: "work", imap: { host: "h", user: "u", pass: "hunter2" } } as AccountConfig,
				new Map(),
				refused({ responseText }),
			).message;
		assert.equal(loginAs(`Invalid response ${plain}`), `${PREFIX}Invalid response [password]`);
		assert.equal(loginAs(`Invalid response ${alone}`), `${PREFIX}Invalid response [password]`);
		// The user's own base64 (AUTHENTICATE LOGIN's first step) is not the password.
		const user = Buffer.from("u").toString("base64");
		assert.equal(loginAs(`Invalid user ${user}`), `${PREFIX}Invalid user ${user}`);
	});

	// SWEEP-2.3 review: withImap's 'error' listener logged the event's message as it was.
	it("the connection error log replaces an echoed password too", async () => {
		const { connect } = ImapFlow.prototype;
		const { error } = console;
		const logged: string[] = [];
		ImapFlow.prototype.connect = async function () {
			this.emit("error", new Error("socket said PW-Secret"));
			throw refused({ responseText: "no" });
		};
		console.error = (line) => logged.push(String(line));
		try {
			const imap = {
				host: "mail.example.com",
				port: 993,
				secure: true,
				user: "u",
				pass: "pw-Secret",
				requireTls: true,
			};
			await assert.rejects(
				withImap({ name: "work", imap } as AccountConfig, async () => {}),
				{ message: `${PREFIX}no` },
			);
		} finally {
			ImapFlow.prototype.connect = connect;
			console.error = error;
		}
		assert.deepEqual(logged, ["[imap-email-mcp] IMAP connection error: socket said [password]"]);
	});

	// The sweep review's N2: the log replaced only the password as sent, not its one-line spelling or encoded forms.
	it("the connection error log replaces the password's one-line spelling and base64 too", async () => {
		const { connect } = ImapFlow.prototype;
		const { error } = console;
		const logged: string[] = [];
		const pass = "a  b\tc";
		ImapFlow.prototype.connect = async function () {
			this.emit("error", new Error(`socket said A B C and ${Buffer.from(pass).toString("base64")}`));
			throw refused({ responseText: "no" });
		};
		console.error = (line) => logged.push(String(line));
		try {
			const imap = { host: "mail.example.com", port: 993, secure: true, user: "u", pass, requireTls: true };
			await assert.rejects(
				withImap({ name: "work", imap } as AccountConfig, async () => {}),
				{ message: `${PREFIX}no` },
			);
		} finally {
			ImapFlow.prototype.connect = connect;
			console.error = error;
		}
		assert.deepEqual(logged, ["[imap-email-mcp] IMAP connection error: socket said [password] and [password]"]);
	});
});

describe("what the mail server refuses is named (3.0's audit)", () => {
	const refusedFolder =
		'Error: Could not open the folder "Nope": the mail server refused (the server said "Mailbox does not exist"). Check its name (list_folders has them all)';

	it("a folder that isn't there, in every tool that takes one", async (t) => {
		const imap = await startImap("gmail");
		t.after(() => imap.close());
		const mcp = await connectMcp(envFor(imap.address().port));
		t.after(() => mcp.close());
		const reply = { to: "a@example.com", subject: "s", body: "x" };
		for (const [tool, args] of [
			["list_emails", { folder: "Nope" }],
			["get_email", { uid: 1, folder: "Nope" }],
			["search_emails", { folder: "Nope", subject: "x" }],
			["get_thread", { uid: 1, folder: "Nope" }],
			["mark_email", { uid: 1, folder: "Nope", seen: true }],
			["mark_email", { uids: [1, 2], folder: "Nope", seen: true }],
			["move_email", { uid: 1, source_folder: "Nope", target_folder: "Archive" }],
			["delete_email", { uid: 1, folder: "Nope" }],
			["create_draft", { ...reply, reply_to_uid: 1, reply_to_folder: "Nope" }],
			["create_draft", { ...reply, forward_uid: 1, forward_folder: "Nope" }],
		] as const) {
			assert.equal((await call(mcp, tool, args)).error, refusedFolder, `${tool} ${JSON.stringify(args)}`);
		}
	});

	it("a draft and a Sent copy that aren't saved, with the server's reason, or that the mailbox is full", async (t) => {
		let isFull = false;
		let isRefusing = false;
		const refuseSave: MockPlugin = (server) => {
			const append = server.getCommandHandler("APPEND") as CommandHandler;
			server.setCommandHandler("APPEND", (connection, parsed, data, callback) => {
				if (!isRefusing) return append(connection, parsed, data, callback);
				const code = isFull ? [{ type: "SECTION", section: [{ type: "ATOM", value: "OVERQUOTA" }] }] : [];
				const attributes = [...code, { type: "TEXT", value: "own words of the server" }];
				connection.send({ tag: parsed.tag, command: "NO", attributes }, "REFUSED", parsed, data);
				return callback();
			});
		};
		const imap = await startImap("gmail", [refuseSave]);
		t.after(() => imap.close());
		const smtp = await startSmtp();
		t.after(() => smtp.server.close());
		const mcp = await connectMcp(envFor(imap.address().port, sendEnv(smtp)));
		t.after(() => mcp.close());
		const { drafts, sent } = LAYOUTS.gmail;
		const message = { to: "a@example.com", subject: "s", body: "x" };
		const { uid } = await call(mcp, "create_draft", message);
		isRefusing = true;
		for (const reason of [' (the server said "own words of the server")', ": the mailbox is full"]) {
			isFull = reason.startsWith(":");
			const created = await call(mcp, "create_draft", message);
			assert.equal(created.error, `Error: Server refused to save the draft in "${drafts}"${reason}`);
			assert.equal(
				(await call(mcp, "update_draft", { uid, body: "y" })).error,
				`Error: Server refused to save the new draft in "${drafts}"; the old draft is unchanged${reason}`,
			);
			const copy = `failed: the mail server refused to save the copy in "${sent}"${reason}`;
			assert.equal((await call(mcp, "send_email", message)).sent_copy, copy);
		}
	});

	it("a draft that is larger than the server says it takes (APPENDLIMIT)", async (t) => {
		const limit: MockPlugin = (server) => server.registerCapability("APPENDLIMIT=1000");
		const imap = await startImap("gmail", [limit]);
		t.after(() => imap.close());
		const mcp = await connectMcp(envFor(imap.address().port));
		t.after(() => mcp.close());
		const { uid } = await call(mcp, "create_draft", { to: "a@example.com", subject: "s", body: "x" });
		assert.equal(
			(await call(mcp, "update_draft", { uid, body: "y".repeat(2000) })).error,
			`Error: Server refused to save the new draft in "${LAYOUTS.gmail.drafts}"; the old draft is unchanged: it is larger than the server takes`,
		);
	});
});
