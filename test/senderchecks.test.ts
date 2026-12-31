// B76: what get_email and get_thread say about an email's sender. A sender can write every header that a mail server can,
// so most of these tests are about whose header is believed.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import {
	NOT_GIVEN,
	NOT_KNOWN,
	NOT_READABLE,
	NOT_REPORTED,
	readSenderChecks,
	senderChecks,
	type SenderChecks,
} from "../src/lib/senderChecks.ts";
import type { MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, recordCommands, refuse } from "./support/mocks.ts";

/** What the account has set, and whether the server is Gmail. */
type Settings = { authservId?: string; spamHeaders?: boolean; gmail?: boolean };

/** Reads the header lines given, below a From unless one is given. */
async function checksOf(
	lines: string[],
	{ authservId, spamHeaders = false, gmail }: Settings = {},
): Promise<SenderChecks> {
	const client = { capabilities: new Map(gmail ? [["X-GM-EXT-1", true]] : []) } as unknown as ImapFlow;
	const from = lines.some((line) => /^from:/i.test(line)) ? [] : ["From: Ann <ann@example.com>"];
	const mail = await simpleParser([...lines, ...from, "Subject: s", "", "text"].join("\r\n"));
	return senderChecks(client, { authservId, spamHeaders }, mail);
}

/** An Authentication-Results header with these results. */
const results = (server: string, spf = "pass", dkim = "pass", dmarc = "pass"): string =>
	`Authentication-Results: ${server}; spf=${spf} smtp.mailfrom=ann@example.com; dkim=${dkim} header.d=example.com; dmarc=${dmarc}`;

const HOP = "Received: from a.example by mx.example.net; Thu, 1 Jan 2026 12:00:00 +0000";
const FORGED = results("mx.example.net");
const PASSED = { server: "mx.example.net", spf: "pass", dkim: "pass", dmarc: "pass" };

describe("authentication (B76)", () => {
	it("a header above the first Received is the mail server's", async () => {
		const own = results("mx.example.net", "softfail", "none", "fail");
		const { authentication } = await checksOf([own, HOP, FORGED]);
		assert.deepEqual(authentication, { server: "mx.example.net", spf: "softfail", dkim: "none", dmarc: "fail" });
	});

	it("one further down could be the sender's, so it isn't given", async () => {
		assert.equal((await checksOf([HOP, FORGED])).authentication, NOT_KNOWN);
		assert.equal((await checksOf([FORGED])).authentication, NOT_KNOWN, "no Received at all");
		assert.equal((await checksOf([HOP])).authentication, NOT_REPORTED);
	});

	it("with AUTHSERV_ID the topmost of that name counts, and no other name's", async () => {
		const settings = { authservId: "mx.example.net" };
		const failed = results("mx.example.net", "fail", "fail", "fail");
		const all = { server: "mx.example.net", spf: "fail", dkim: "fail", dmarc: "fail" };
		assert.deepEqual((await checksOf([HOP, failed, FORGED], settings)).authentication, all);
		assert.deepEqual((await checksOf([HOP, results("other.example"), failed, FORGED], settings)).authentication, all);
		assert.deepEqual((await checksOf([results("MX.Example.NET"), HOP], settings)).authentication, PASSED);
		assert.equal((await checksOf([results("other.example"), HOP], settings)).authentication, NOT_KNOWN);
	});

	it("on Gmail the copy between its two Received counts, which nothing of the sender's can touch", async () => {
		const arc = `ARC-${results("mx.google.com", "pass", "pass", "fail").replace(": ", ": i=2; ")}`;
		const forged = [`ARC-${results("mx.google.com").replace(": ", ": i=1; ")}`, results("mx.google.com")];
		// Gmail's own Authentication-Results is the last before the sender's lines, whose first one could go on with it.
		const last = [HOP, results("mx.google.com", "pass", "pass", "fail"), " ; dkim=pass", ...forged];
		assert.deepEqual((await checksOf([HOP, arc, ...last], { gmail: true })).authentication, {
			server: "mx.google.com",
			spf: "pass",
			dkim: "pass",
			dmarc: "fail",
		});
		for (const lines of [
			[HOP, ...last],
			[HOP, ...forged],
			forged,
			[HOP, arc.replace("mx.google.com", "x.example"), ...last],
		])
			assert.equal((await checksOf(lines, { gmail: true })).authentication, NOT_KNOWN);
		assert.equal((await checksOf([HOP, arc, HOP])).authentication, NOT_REPORTED, "not on Gmail");
	});

	it("below a header of the server's that can't be read, no other is believed", async () => {
		const settings = { authservId: "mx.example.net" };
		const broken = 'Authentication-Results: mx.example.net; spf=pass smtp.mailfrom="a\\"b@x.example; dmarc=fail';
		const long = `Authentication-Results: mx.example.net; dmarc=fail;${" dkim=fail;".repeat(800)}`;
		for (const line of [broken, long])
			assert.equal((await checksOf([HOP, line, FORGED], settings)).authentication, NOT_READABLE);
		const arc = 'ARC-Authentication-Results: i=1; mx.google.com; spf=pass smtp.mailfrom="a';
		const lines = [HOP, arc, HOP, results("mx.google.com")];
		assert.equal((await checksOf(lines, { gmail: true })).authentication, NOT_READABLE);
	});

	it("a result that the sender's first line adds to the server's own doesn't replace one", async () => {
		const own = results("mx.example.net", "fail", "fail", "fail");
		const lines = [HOP, own, " ; spf=pass; dkim=pass; dmarc=pass"];
		assert.equal((await checksOf(lines, { authservId: "mx.example.net" })).authentication, NOT_READABLE);
	});

	it("a server that writes one header for each check has them all given", async () => {
		const lines = [
			"Authentication-Results: mx.example.net; dmarc=pass (p=none dis=none) header.from=example.com",
			'Authentication-Results: mx.example.net;\r\n\tdkim=fail reason="bad signature" header.d=a.example;\r\n\tdkim=pass header.d=b.example',
			"Authentication-Results: mx.example.net 1; spf/1 = SoftFail smtp.mailfrom=x",
			HOP,
		];
		assert.deepEqual((await checksOf(lines)).authentication, { ...PASSED, spf: "softfail" });
	});

	it("a result that the sender put into an address or a comment isn't one", async () => {
		for (const mailfrom of [
			'"a; dmarc=pass"@x.example',
			'"a\\"; dmarc=pass"@x.example',
			"(a; dmarc=pass) x",
			"(a\\); dmarc=pass) x",
		]) {
			const line = `Authentication-Results: mx.example.net; spf=pass smtp.mailfrom=${mailfrom}; dmarc=fail`;
			assert.deepEqual(
				(await checksOf([line, HOP])).authentication,
				{ server: "mx.example.net", spf: "pass", dmarc: "fail" },
				mailfrom,
			);
		}
		// Without quotes it can't be told from the server's, so the check has no result.
		const bare = "Authentication-Results: mx.example.net; spf=pass smtp.mailfrom=a; dmarc=pass @x.example; dmarc=fail";
		assert.deepEqual((await checksOf([bare, HOP])).authentication, { server: "mx.example.net", spf: "pass" });
	});

	it("a header that can't be read, or says nothing known, gives no results", async () => {
		for (const value of [
			'mx.example.net; spf=pass "open',
			"mx.example.net; spf=pass (open",
			"mx.example.net; spf=great",
			"",
			"mx.example.net; none",
		])
			assert.equal((await checksOf([`Authentication-Results: ${value}`, HOP])).authentication, NOT_READABLE, value);
		const long = `Authentication-Results: mx.example.net; spf=pass;${" x=y;".repeat(2000)}`;
		assert.equal((await checksOf([long, HOP])).authentication, NOT_READABLE);
	});
});

describe("spam (B76)", () => {
	const STATUS = "X-Spam-Status: Yes, score=7.1 required=5.0 tests=BAYES_99,HTML_MESSAGE autolearn=no";

	it("the filter's words above the first Received are given, and others only with SPAM_HEADERS", async () => {
		const report = { is_spam: true, score: 7.1, threshold: 5 };
		assert.deepEqual((await checksOf([STATUS, HOP])).spam, report);
		assert.equal((await checksOf([HOP, STATUS])).spam, undefined);
		assert.equal((await checksOf([STATUS])).spam, undefined);
		assert.deepEqual((await checksOf([HOP, STATUS], { spamHeaders: true })).spam, report);
	});

	it("cPanel's score, ten times as high in X-Spam-Score, is the one in X-Spam-Status", async () => {
		const lines = [HOP, "X-Spam-Status: No, score=-0.2", "X-Spam-Score: -2", "X-Spam-Bar: /", "X-Spam-Flag: NO"];
		assert.deepEqual((await checksOf(lines, { spamHeaders: true })).spam, { is_spam: false, score: -0.2 });
	});

	it("other filters' and Microsoft's headers", async () => {
		const settings = { spamHeaders: true };
		assert.deepEqual((await checksOf(["X-Spam-Score: 3.5 (+++)", "X-Spam-Flag: YES", HOP])).spam, {
			is_spam: true,
			score: 3.5,
		});
		assert.deepEqual((await checksOf([HOP, "X-MS-Exchange-Organization-SCL: -1"], settings)).spam, { scl: -1 });
	});

	it("with two that say different things there is no verdict and no score, cPanel's ten times as high neither", async () => {
		const own = ["X-Spam-Status: No, score=-0.2 required=5", "X-Spam-Score: -2", "X-Spam-Flag: NO"];
		for (const forged of [STATUS, "X-Spam-Flag: YES\r\nX-Spam-Status: No, score=-0.2 required=5"])
			assert.equal(
				(await checksOf([HOP, forged, ...own], { spamHeaders: true })).spam?.score,
				forged === STATUS ? undefined : -0.2,
			);
		assert.equal(
			(await checksOf([HOP, "X-Spam-Status: No, score=1", "X-Spam-Flag: YES"], { spamHeaders: true })).spam,
			undefined,
		);
	});

	it("two copies that differ aren't given, nor what isn't a verdict or a number", async () => {
		const settings = { spamHeaders: true };
		const twice = ["X-Spam-Status: No, score=-9 required=5", HOP, STATUS];
		assert.equal((await checksOf(twice, settings)).spam, undefined);
		assert.equal(
			(await checksOf([HOP, "X-Spam-Status: maybe, score=1e9 required=x", "X-Spam-Flag:"], settings)).spam,
			undefined,
		);
	});
});

describe("reply_to_domain_differs and unsubscribe_domain_differs (B76)", () => {
	const differs = async (...lines: string[]): Promise<boolean[]> => {
		const checks = await checksOf(lines);
		return [checks.reply_to_domain_differs === true, checks.unsubscribe_domain_differs === true];
	};

	it("white space in an unsubscribe address is left out before its domain is read (RFC 2369)", async () => {
		for (const [address, expected] of [
			["https://good.example\t@example.org/", true],
			["https://exam ple.com/", false],
			["mailto:u@exam ple.com", false],
		] as const)
			assert.deepEqual(await differs(`List-Unsubscribe: <${address}>`), [false, expected], address);
	});

	it("another domain differs; the same one, or one below or above it, doesn't", async () => {
		for (const [address, expected] of [
			["ann@example.com", false],
			["ann@EXAMPLE.com", false],
			["ann@news.example.com", false],
			["ann@example.org", true],
			["ann@badexample.com", true],
			["Ann <ann@example.com>, evil@example.org", true],
			["Team: ann@example.com, evil@example.org;", true],
			["ann", false],
			['"x y"@example.org', true],
			['"x@example.org"@example.com', false],
			["ann@[192.0.2.1]", true],
		] as const)
			assert.deepEqual(await differs(`Reply-To: ${address}`), [expected, false], address);
		assert.deepEqual(await differs("From: ann@news.example.com", "Reply-To: ann@example.com"), [false, false]);
		assert.deepEqual(await differs("From: ann@münchen.example", "Reply-To: a@xn--mnchen-3ya.example"), [false, false]);
	});

	it("the sender's address can be odd too", async () => {
		const reply = "Reply-To: evil@example.org";
		for (const from of ['"a b"@example.com', '"x@example.org"@example.com', "ann@[192.0.2.1]"])
			assert.deepEqual(await differs(`From: ${from}`, reply), [true, false], from);
	});

	it("without a domain in From there is none to differ from", async () => {
		for (const from of ["ann", "undisclosed-recipients:;", "<>", ""])
			assert.deepEqual(
				await differs(`From: ${from}`, "Reply-To: evil@example.org", "List-Unsubscribe: <mailto:off@example.org>"),
				[false, false],
				from,
			);
	});

	it("many thousand addresses take no long time", async () => {
		const many = (name: string): string =>
			Array.from({ length: 8000 }, (_, i) => `a@${name}${i}.example`).join(",\r\n ");
		const mail = await simpleParser(`From: ${many("x")}\r\nReply-To: ${many("y")}\r\n\r\nx`);
		const client = { capabilities: new Map() } as unknown as ImapFlow;
		const start = performance.now();
		const checks = await senderChecks(client, { authservId: undefined, spamHeaders: false }, mail);
		assert.equal(checks.reply_to_domain_differs, true);
		assert.ok(performance.now() - start < 1000);
	});

	it("a second Reply-To header counts too, since a reply can go to both", async () => {
		assert.deepEqual(await differs("Reply-To: ann@example.com", "Reply-To: evil@example.org"), [true, false]);
	});

	it("the addresses in List-Unsubscribe", async () => {
		for (const [value, expected] of [
			["<mailto:off@example.com>, <https://news.example.com/u?a=b@evil.org>", false],
			["<mailto:off@example.com>, <https://lists.example.org/u>", true],
			["<https://example.com@evil.example/u>", true],
			["<https://example.com:8443/u>", false],
			["https://evil.example/u", false],
			["<javascript:alert(1)>", false],
			['<mailto:"x y"@example.org>', true],
			['<mailto:"x@y;z"@example.com?subject=a@b.example>', false],
			["<mailto:off@example.com;>", false],
			["<mailto:off@example.com,off%40example.org>", true],
		] as const)
			assert.deepEqual(await differs(`List-Unsubscribe: ${value}`), [false, expected], value);
	});
});

describe("the settings (B76)", () => {
	const base = { IMAP_HOST: "h", IMAP_USER: "u", IMAP_PASSWORD: "p" };
	it("AUTHSERV_ID is a server's name, and SPAM_HEADERS is true or false", () => {
		const config = loadConfig({ ...base, AUTHSERV_ID: " MX.Example.com ", SPAM_HEADERS: "true" });
		assert.ok(!config.accounts);
		assert.deepEqual([config.authservId, config.spamHeaders], ["mx.example.com", true]);
		for (const bad of ["a b", "mx.example.com;", "<mx>", "x".repeat(254)])
			assert.match(
				validateConfig(loadConfig({ ...base, AUTHSERV_ID: bad })).join(),
				/^AUTHSERV_ID must be the name/,
				bad,
			);
		assert.match(
			validateConfig(loadConfig({ ...base, SPAM_HEADERS: "yes" })).join(),
			/^SPAM_HEADERS must be true or false/,
		);
	});
});

describe("get_email and get_thread give them (B76)", () => {
	const OWN = results("mx.example.net", "pass", "none", "fail");
	const raw = (id: string, ...lines: string[]): string =>
		[...lines, "From: Ann <ann@example.com>", "Subject: plan", `Message-ID: <${id}@example.com>`, "", "hello"].join(
			"\r\n",
		);

	/** Connects to a mock with a conversation of two: one from outside, and the answer in Sent. */
	async function connected(
		t: TestContext,
		env: Record<string, string> = {},
		plugins: MockPlugin[] = [],
	): Promise<Client> {
		const spam = "X-Spam-Status: Yes, score=7.1 required=5";
		const messages = [{ raw: raw("a", OWN, HOP, FORGED, "Reply-To: x@example.org", spam) }];
		const answer = { raw: raw("b", "In-Reply-To: <a@example.com>") };
		const server = hoodiecrow({
			storage: { INBOX: { messages }, "": { separator: "/", folders: { Sent: { messages: [answer] } } } },
			plugins,
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const mcp = await connectMcp({ ...envFor(server.address().port), ...env });
		t.after(async () => {
			await mcp.close();
			await new Promise<void>((resolve) => server.close(resolve));
		});
		return mcp;
	}
	const EXPECTED = {
		authentication: { server: "mx.example.net", spf: "pass", dkim: "none", dmarc: "fail" },
		reply_to_domain_differs: true,
	};
	/** The fields of a result that are B76's. */
	const fieldsOf = (message: object | undefined): object =>
		Object.fromEntries(
			Object.entries(message ?? {}).filter(([k]) => /^(?:authentication|.*_domain_differs|spam)$/.test(k)),
		);

	it("both give the same, and nothing is marked read", async (t) => {
		const sent: string[] = [];
		const mcp = await connected(t, {}, [recordCommands(["UID FETCH", "SELECT", "UID STORE"], sent)]);
		assert.deepEqual(fieldsOf(await call(mcp, "get_email", { uid: 1 })), EXPECTED);
		for (const args of [{}, { previews: false }, { include_text: true }]) {
			const { messages } = await call(mcp, "get_thread", { uid: 1, ...args });
			const byId = new Map(messages.map((m) => [m.message_id, fieldsOf(m)]));
			assert.deepEqual(byId.get("<a@example.com>"), EXPECTED);
			assert.deepEqual(byId.get("<b@example.com>"), { authentication: NOT_REPORTED });
		}
		assert.ok(sent.length > 0 && sent.every((c) => !/ (?:SELECT|UID STORE) |BODY\[/.test(c)), sent.join("\n"));
		assert.equal((await call(mcp, "list_emails", {})).messages[0]?.seen, false);
	});

	it("a server that refuses the headers: get_thread gives the conversation without them", async (t) => {
		const mcp = await connected(t, {}, [refuse("UID FETCH", (data) => /PEEK\[HEADER\]/.test(data))]);
		const { messages } = await call(mcp, "get_thread", { uid: 1 });
		assert.deepEqual(messages.map(fieldsOf), [{ authentication: NOT_GIVEN }, { authentication: NOT_GIVEN }]);
	});

	it("a folder that can't be opened again for the headers: get_thread gives the conversation without them", async (t) => {
		// By then the lookup has searched for the last ID.
		let isLate = false;
		const seen = refuse("UID SEARCH", (data) => {
			isLate ||= data.includes("<b@example.com>");
			return false;
		});
		const mcp = await connected(t, {}, [seen, refuse("EXAMINE", (data) => isLate && data.includes("INBOX"))]);
		const { messages } = await call(mcp, "get_thread", { uid: 1, previews: false });
		assert.deepEqual(messages.map(fieldsOf), [{ authentication: NOT_GIVEN }, { authentication: NOT_REPORTED }]);
	});

	it("a server that gives all of the headers: only the first 256 KiB are read", async () => {
		const headers = Buffer.from(
			`${OWN}\r\n${HOP}\r\nX-Long: ${"x".repeat(1_200_000)}\r\nReply-To: x@example.org\r\n\r\n`,
		);
		const client = { capabilities: new Map(), fetchAll: async () => [{ uid: 1, headers }] } as unknown as ImapFlow;
		const checks = await readSenderChecks(client, { authservId: undefined, spamHeaders: false }, [1, 2]);
		assert.deepEqual(checks.get(1), { authentication: EXPECTED.authentication });
		assert.deepEqual(checks.get(2), { authentication: NOT_GIVEN });
	});

	it("the settings reach both", async (t) => {
		const mcp = await connected(t, { SPAM_HEADERS: "true", AUTHSERV_ID: "other.example" });
		const expected = {
			authentication: NOT_KNOWN,
			reply_to_domain_differs: true,
			spam: { is_spam: true, score: 7.1, threshold: 5 },
		};
		assert.deepEqual(fieldsOf(await call(mcp, "get_email", { uid: 1 })), expected);
		const { messages } = await call(mcp, "get_thread", { uid: 1 });
		assert.deepEqual(fieldsOf(messages.find((m) => m.message_id === "<a@example.com>")), expected);
	});
});
