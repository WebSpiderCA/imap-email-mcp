// B90: SEND_AS, the other addresses an account may send as. End-to-end against the mock IMAP and SMTP servers.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { simpleParser } from "mailparser";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { chooseSender, fromOwner, ownerAddresses, storedSender } from "../src/lib/compose.ts";
import { loadConfig, MAX_SEND_AS, validateConfig } from "../src/lib/config.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, listedTool, sendEnv } from "./support/mcp.ts";
import { appendRaw, type CapturingSmtp, inspect, startImap, startSmtp } from "./support/mocks.ts";

/** One account's config. */
const accountOf = (env: NodeJS.ProcessEnv): AccountConfig => loadConfig(env) as AccountConfig;

const DRAFTS = "[Gmail]/Drafts";

/** The addresses that the tests' account may send as beside me@example.com. */
const SEND_AS = '"Sales, West" <Sales@example.com>, help@example.com';

/** An email in INBOX to the given addresses. */
const received = (id: string, to: string, from = "ann@x.com"): string =>
	`From: ${from}\r\nTo: ${to}\r\nSubject: ${id}\r\nMessage-ID: <${id}@x.com>\r\n\r\nhello\r\n`;

describe("SEND_AS (B90)", () => {
	let imap: MockImapServer;
	let smtp: CapturingSmtp;
	let port: number;
	let mcp: Client;
	let plain: Client;
	let alias: Client;
	/** The received emails' UIDs, by subject. */
	const uids = new Map<string, number>();
	before(async () => {
		imap = await startImap("gmail");
		port = (imap.address() as AddressInfo).port;
		await appendRaw(port, "INBOX", received("to-alias", "bob@x.com, HELP@example.com"));
		await appendRaw(port, "INBOX", received("to-both", "help@example.com, me@example.com"));
		await appendRaw(port, "INBOX", received("to-neither", "list@x.com"));
		for (const { uid, parsed } of await inspect(port, "INBOX")) uids.set(parsed.subject ?? "", uid);
		smtp = await startSmtp();
		const env = envFor(port, { ...sendEnv(smtp), EMAIL_FROM: "Me <me@example.com>" });
		plain = await connectMcp(env);
		mcp = await connectMcp({ ...env, SEND_AS });
		alias = await connectMcp({ ...env, SEND_AS, REPLY_FROM_ALIAS: "true" });
	});
	after(async () => {
		await Promise.all([mcp, plain, alias].map((client) => client?.close()));
		imap?.close();
		await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
	});

	/** The From header and the envelope sender of the email that was sent last. */
	const lastFrom = async (): Promise<[string | undefined, string | false]> => {
		const last = smtp.received.at(-1) as CapturingSmtp["received"][number];
		const { mailFrom } = last.envelope;
		return [(await simpleParser(last.raw)).from?.text, mailFrom && mailFrom.address];
	};

	it("send_email takes from only with SEND_AS", async () => {
		const message = { to: "ann@x.com", subject: "s", body: "b" };
		const sent = smtp.received.length;
		assert.match((await call(plain, "send_email", { ...message, from: "sales@example.com" })).error ?? "", /from/);
		assert.equal(smtp.received.length, sent, "nothing was sent");
		assert.equal((await listedTool(plain, "send_email")).inputSchema.properties?.from, undefined);
		assert.ok((await listedTool(mcp, "send_email")).inputSchema.properties?.from);
		const plainly = await call(plain, "send_email", message);
		assert.deepEqual([plainly.sent, plainly.from], [true, undefined], "one sender only: the result doesn't name it");
		assert.deepEqual(await lastFrom(), ['"Me" <me@example.com>', "me@example.com"]);
	});

	it("the email goes out from the address that was given, in the header and to the server, with the configured name unless from has one", async () => {
		const message = { to: "ann@x.com", subject: "s", body: "b" };
		for (const [from, header, address] of [
			[undefined, '"Me" <me@example.com>', "me@example.com"],
			["  ", '"Me" <me@example.com>', "me@example.com"],
			["SALES@EXAMPLE.COM", '"Sales, West" <Sales@example.com>', "Sales@example.com"],
			["Ann at Sales <sales@example.com>", '"Ann at Sales" <Sales@example.com>', "Sales@example.com"],
			["help@example.com", "help@example.com", "help@example.com"],
			["me@example.com", '"Me" <me@example.com>', "me@example.com"],
			["Boss <me@example.com>", '"Boss" <me@example.com>', "me@example.com"],
			["sales@example.com (Ann)", '"Ann" <Sales@example.com>', "Sales@example.com"],
		] as const) {
			const res = await call(mcp, "send_email", { ...message, ...(from === undefined ? {} : { from }) });
			assert.equal(res.from, address, res.error);
			assert.deepEqual(await lastFrom(), [header, address]);
		}
	});

	it("a from that isn't one of the account's addresses is refused, and the error lists those that are", async () => {
		const sent = smtp.received.length;
		const drafts = (await inspect(port, DRAFTS)).length;
		for (const tool of ["send_email", "create_draft"]) {
			const { error } = await call(mcp, tool, { to: "a@x.com", subject: "s", body: "b", from: "Me <ceo@example.com>" });
			assert.match(error ?? "", /own addresses.*me@example\.com, Sales@example\.com, help@example\.com\. Nothing/);
			for (const from of [
				"sales@example.com, help@example.com",
				"sales@example.com\nhelp@example.com",
				"sales@example.com <ceo@example.com>",
				"sales@example.com help@example.com",
				"team: sales@example.com, help@example.com;",
				"undisclosed:;",
				"team: sales@example.com;",
				"\u017fales@example.com",
				"Sales",
			]) {
				const refused = await call(mcp, tool, { to: "a@x.com", subject: "s", body: "b", from });
				assert.match(refused.error ?? "", /^Error: from/, from);
			}
		}
		assert.equal(smtp.received.length, sent);
		assert.equal((await inspect(port, DRAFTS)).length, drafts);
	});

	it("a draft is saved from the address, keeps it when it is changed, and is sent from it", async () => {
		const made = await call(mcp, "create_draft", {
			to: "a@x.com",
			subject: "d",
			body: "b",
			from: "West <sales@example.com>",
		});
		assert.equal(made.from, "Sales@example.com", made.error);
		const kept = await call(mcp, "update_draft", { uid: made.uid, body: "c" });
		assert.equal(kept.from, "Sales@example.com", kept.error);
		assert.equal(kept.from_changed, undefined);
		assert.equal((await inspect(port, DRAFTS)).at(-1)?.parsed.from?.text, '"West" <Sales@example.com>');
		const other = await call(mcp, "update_draft", { uid: kept.new_uid, from: "help@example.com" });
		assert.equal(other.from, "help@example.com");
		assert.equal(other.from_changed?.to, "help@example.com");
		const sent = await call(mcp, "send_draft", { uid: other.new_uid });
		assert.equal(sent.from, "help@example.com", sent.error);
		assert.deepEqual(await lastFrom(), ["help@example.com", "help@example.com"]);
	});

	it("an address whose domain has other letters is the same one in either form", async (t) => {
		const env = envFor(port, { ...sendEnv(smtp), EMAIL_FROM: "Me <me@xn--mnchen-3ya.example>" });
		const client = await connectMcp({
			...env,
			SEND_AS: "Verkauf <sales@xn--exmple-cua.com>",
			REPLY_FROM_ALIAS: "true",
		});
		t.after(() => client.close());
		const text = { to: "a@x.com", subject: "i", body: "b" };
		for (const [from, address] of [
			["sales@ex\u00e4mple.com", "sales@xn--exmple-cua.com"],
			["me@m\u00fcnchen.example", "me@xn--mnchen-3ya.example"],
		]) {
			const made = await call(client, "create_draft", { ...text, from });
			assert.equal(made.from, address, made.error);
			const kept = await call(client, "update_draft", { uid: made.uid, body: "c" });
			assert.deepEqual([kept.from, kept.from_changed], [address, undefined], kept.error);
			const sent = await call(client, "send_draft", { uid: kept.new_uid });
			assert.equal(sent.from, address, sent.error);
			// The mock SMTP server gives the domain in its letters, whichever form it got.
			assert.equal((await lastFrom())[1], from);
			assert.match(smtp.received.at(-1)?.raw ?? "", new RegExp(`^From: \\S+ <${address}>`, "m"));
		}
	});

	it("a stored draft keeps the capitals of its sender, in the header and to the server", async () => {
		for (const [from, kept] of [
			["SaLes@EXAMPLE.com", "SaLes@example.com"],
			["ME@example.com", "ME@example.com"],
		]) {
			await appendRaw(port, DRAFTS, `From: ${from}\r\nTo: a@x.com\r\nSubject: c\r\n\r\nx\r\n`, ["\\Draft"]);
			const { uid } = (await inspect(port, DRAFTS)).at(-1) ?? {};
			const updated = await call(mcp, "update_draft", { uid, body: "y" });
			assert.deepEqual([updated.from, updated.from_changed], [kept, undefined], updated.error);
			const sent = await call(mcp, "send_draft", { uid: updated.new_uid });
			assert.equal(sent.sent, true, sent.error);
			assert.deepEqual(await lastFrom(), [kept, kept]);
		}
	});

	it("unanswered leaves out what was sent from an address with an accent in its domain", async (t) => {
		const env = envFor(port, { ...sendEnv(smtp), EMAIL_FROM: "me@example.com", SEND_AS: "sales@ex\u00e4mple.com" });
		const client = await connectMcp(env);
		t.after(() => client.close());
		const message = { to: "ann@x.com", subject: "accented sender", body: "b", from: "sales@ex\u00e4mple.com" };
		const sent = await call(client, "send_email", message);
		assert.equal(sent.sent, true, sent.error);
		await appendRaw(port, "Archive", smtp.received.at(-1)?.raw ?? "", []);
		await appendRaw(port, "Archive", received("accented customer", "sales@xn--exmple-cua.com"), []);
		const listed = await call(client, "list_emails", { folder: "Archive", unanswered: true });
		assert.deepEqual(
			listed.messages?.map((m) => m.subject),
			["accented customer"],
			listed.error,
		);
	});

	it("a stored draft's sender keeps its own letters, and the setting's without SEND_AS", async () => {
		await appendRaw(port, DRAFTS, "From: ME@example.com\r\nTo: a@x.com\r\nSubject: o\r\n\r\nx\r\n", ["\\Draft"]);
		const { uid } = (await inspect(port, DRAFTS)).at(-1) as { uid: number };
		assert.equal((await call(plain, "send_draft", { uid })).sent, true);
		assert.equal((await lastFrom())[1], "me@example.com");
		const config = loadConfig({ ...envFor(1), EMAIL_FROM: "me@example.com", SEND_AS: '"Sales Desk"@example.com' });
		for (const [address, sender] of [
			['"SALES Desk"@example.com', '"SALES Desk"@example.com'],
			["SALES Desk@EXAMPLE.com", '"SALES Desk"@example.com'],
			["ME@example.com", "ME@example.com"],
			["other@example.com", undefined],
		] as const)
			assert.equal(storedSender(config as AccountConfig, address), sender, address);
	});

	it("a stored draft from an address that isn't the account's is sent and updated as before", async () => {
		/** Stores such a draft, and gives its UID. */
		const store = async (): Promise<number | undefined> => {
			await appendRaw(port, DRAFTS, "From: old@example.com\r\nTo: a@x.com\r\nSubject: o\r\n\r\nx\r\n", ["\\Draft"]);
			return (await inspect(port, DRAFTS)).at(-1)?.uid;
		};
		const sent = await call(mcp, "send_draft", { uid: await store() });
		assert.equal(sent.from, "me@example.com", sent.error);
		assert.equal((await lastFrom())[1], "me@example.com");
		const updated = await call(mcp, "update_draft", { uid: await store(), body: "y" });
		assert.equal(updated.from, "me@example.com", updated.error);
		assert.equal(updated.from_changed?.to, "me@example.com");
	});

	it("a reply is from the alias that got the original only with REPLY_FROM_ALIAS, and never when the account's own address got it too", async () => {
		const reply = { body: "b", quote_original: false, reply_to_latest: false };
		for (const [client, subject, from] of [
			[mcp, "to-alias", "me@example.com"],
			[alias, "to-alias", "help@example.com"],
			[alias, "to-both", "me@example.com"],
			[alias, "to-neither", "me@example.com"],
		] as const) {
			const res = await call(client, "create_draft", { ...reply, reply_to_uid: uids.get(subject) });
			assert.equal(res.from, from, `${subject}: ${res.error}`);
		}
		const given = await call(alias, "create_draft", {
			...reply,
			reply_to_uid: uids.get("to-alias"),
			from: "sales@example.com",
		});
		assert.equal(given.from, "Sales@example.com");
	});

	it("reply_all doesn't send to an alias, and an alias is one of the owner's addresses", async () => {
		const res = await call(mcp, "create_draft", {
			body: "b",
			reply_to_uid: uids.get("to-alias"),
			reply_all: true,
			reply_to_latest: false,
		});
		assert.equal(res.to, "ann@x.com, bob@x.com", res.error);
		const own = ownerAddresses(accountOf({ IMAP_HOST: "h", IMAP_USER: "me@example.com", IMAP_PASSWORD: "p", SEND_AS }));
		assert.ok(own.has("sales@example.com") && own.has("help@example.com"));
		// A long s, which full Unicode takes for an "s" in upper case, and a Kelvin sign, which it takes for a "K".
		const kate = accountOf({
			IMAP_HOST: "h",
			IMAP_USER: "me@example.com",
			IMAP_PASSWORD: "p",
			SEND_AS: "kate@example.com",
		});
		assert.throws(() => chooseSender(kate, { from: "\u212aate@example.com" }), /own addresses/);
		assert.equal(
			fromOwner({ envelope: { from: [{ address: "\u212aate@example.com" }] } }, ownerAddresses(kate)),
			false,
		);
		assert.equal(fromOwner({ envelope: { from: [{ address: "KATE@example.com" }] } }, ownerAddresses(kate)), true);
	});
});

describe("SEND_AS and REPLY_FROM_ALIAS as settings (B90)", () => {
	const BASE = { IMAP_HOST: "h", IMAP_USER: "me@example.com", IMAP_PASSWORD: "p" };

	/** The settings' problems, as startup reports them; "" for none. */
	const problemsOf = (env: NodeJS.ProcessEnv): string => validateConfig(accountOf({ ...BASE, ...env })).join(" | ");

	it("reads names with commas and at signs, and takes a blank value as unset", () => {
		assert.deepEqual(accountOf({ ...BASE, SEND_AS }).sendAs, [
			{ name: "Sales, West", address: "Sales@example.com" },
			{ name: "", address: "help@example.com" },
		]);
		assert.equal(accountOf({ ...BASE, SEND_AS: "Ann @ Work <ann@x.com>" }).sendAs?.[0]?.address, "ann@x.com");
		assert.equal(accountOf({ ...BASE, SEND_AS: "  " }).sendAs, null);
		assert.equal(problemsOf({ SEND_AS, REPLY_FROM_ALIAS: "true" }), "");
	});

	it("reports a bad entry by its place, never its text", () => {
		const many = Array.from({ length: MAX_SEND_AS + 1 }, (_, i) => `a${i}@x.com`).join(",");
		for (const [value, problem] of [
			["a@x.com, secret", "SEND_AS entry 2 isn't one address"],
			["a@x.com secret@x.com", "SEND_AS entry 1 isn't one address"],
			["team: a@x.com;", "SEND_AS entry 1 isn't one address"],
			["a@xn--exmple-cua.com, A@ex\u00e4mple.com", "SEND_AS entry 2 is there twice"],
			["a@x.com,,b@x.com", "SEND_AS has an empty entry"],
			["a@x.com,", "SEND_AS has an empty entry"],
			['"secret <a@x.com>', "a double quote without its pair"],
			["secret@x.com, SECRET@x.com", "SEND_AS entry 2 is there twice"],
			[many, `SEND_AS has ${MAX_SEND_AS + 1} addresses; the most is ${MAX_SEND_AS}`],
		] as const) {
			const text = problemsOf({ SEND_AS: value });
			assert.equal(accountOf({ ...BASE, SEND_AS: value }).sendAs, null, value);
			assert.ok(text.includes(problem), `${value}: ${text}`);
			assert.doesNotMatch(text, /secret/i);
		}
		assert.match(problemsOf({ REPLY_FROM_ALIAS: "true" }), /REPLY_FROM_ALIAS=true needs SEND_AS/);
		assert.match(problemsOf({ REPLY_FROM_ALIAS: "yes please", SEND_AS }), /REPLY_FROM_ALIAS/);
	});

	it("without SEND_AS every email is from EMAIL_FROM, whatever a reply's original says", () => {
		const config = accountOf({ ...BASE, EMAIL_FROM: "Me <me@example.com>" });
		assert.equal(chooseSender(config, {}), "Me <me@example.com>");
		assert.throws(() => chooseSender(config, { from: "me@example.com" }), /no SEND_AS/);
	});
});
