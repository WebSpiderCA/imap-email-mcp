// The recipients a call gives: each one is in the message and in the result, or the call is refused (3.0's audit).
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import addressparser from "nodemailer/lib/addressparser";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildRaw, ownAddresses } from "../src/lib/compose.ts";
import { loadConfig } from "../src/lib/config.ts";
import { InputError } from "../src/lib/errors.ts";
import { quotedSender, recipientsArg, senderAddress } from "../src/lib/recipients.ts";
import { sendMessage } from "../src/lib/smtpClient.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { appendRaw, type CapturingSmtp, encodedWord, inspect, LAYOUTS, startImap, startSmtp } from "./support/mocks.ts";

const { drafts } = LAYOUTS.gmail;

/** The addresses in a result's field, or none without the field. */
const addressesIn = (text: string | undefined): string[] =>
	addressparser(text ?? "", { flatten: true }).map((a) => a.address);

describe("the recipients of a draft and a send", () => {
	let imap: MockImapServer;
	let port: number;
	let smtp: CapturingSmtp;
	let mcp: Client;

	before(async () => {
		imap = await startImap("gmail");
		({ port } = imap.address() as AddressInfo);
		smtp = await startSmtp();
		mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), SEND_LIMIT: "0" }));
	});
	after(async () => {
		await mcp.close();
		await new Promise<void>((done) => imap.close(done));
		await new Promise<void>((done) => smtp.server.close(done));
	});

	/** The last message the SMTP server took: whom it was sent to. */
	const sentTo = (): string[] => {
		const { envelope } = smtp.received.at(-1) as CapturingSmtp["received"][number];
		return envelope.rcptTo.map((r) => r.address);
	};
	const sendDraft = async (uid: number | null): Promise<string[]> => {
		const res = await call(mcp, "send_draft", { uid });
		assert.equal(res.sent, true, res.error);
		return sentTo();
	};

	it("refuses an entry that can't be read, names it, and saves and sends nothing", async () => {
		const kept = await call(mcp, "create_draft", { to: "bob@example.com", subject: "kept", body: "b" });
		const before = (await inspect(port, drafts)).map((m) => m.uid);
		const boss = "boss@example.com";
		for (const [args, entry] of [
			[{ to: boss, cc: "ann@x.com bob@x.com" }, "ann@x.com bob@x.com"],
			[{ to: boss, bcc: "ann@x.com bob@x.com" }, "ann@x.com bob@x.com"],
			[{ to: "Ann <ann@x.com> bob@x.com, cat@x.com" }, "Ann <ann@x.com> bob@x.com"],
			[{ to: "Ann <ann@x.com> Bob <bob@x.com>" }, "bob@x.com"],
			[{ to: "bob@x.com Ann <ann@x.com>" }, "bob@x.com"],
			[{ to: '"Ann <ann@x.com>, "Bob <bob@x.com>' }, "ann@x.com"],
			[{ to: '"ann@x.com, bob@x.com"' }, '"ann@x.com, bob@x.com"'],
			[{ to: 'Ann <"ann@x.com">' }, "Ann"],
			// A quoted local part is an address too.
			[{ to: 'Ann <ann@x.com> <"b b"@x.com>' }, '"b b"@x.com'],
			[{ to: '"bob"@x.com <ann@x.com>' }, '"bob"@x.com'],
			// The same letters in another case, or with other quotes, can be someone else.
			[{ to: "Ann <ann@x.com> ANN <ANN@x.com>" }, "ANN@x.com"],
			[{ to: '<"a\\"b"@x.com> <ab@x.com>' }, "ab@x.com"],
			[{ to: 'Ann <"ann"@x.com> Bob <"bob"@x.com>' }, '"bob"@x.com'],
			[{ to: "ann@x.com (bob@x.com)" }, "bob@x.com"],
			[{ to: "Bob, cat@x.com" }, "Bob"],
			[{ to: "Bob\nCat <cat@x.com>" }, "Bob"],
			[{ to: "team: ann@x.com, Bob;" }, "Bob"],
			[{ to: ".a@x.com, cat@x.com" }, ".a@x.com"],
			[{ to: "bob@, cat@x.com" }, "bob@"],
			[{ to: "@x.com, cat@x.com" }, "@x.com"],
			// nodemailer 11 reads two people, or text it can't place, in these.
			[{ to: "Ann <ann@x.com> <ann@x.com>" }, "Ann <ann@x.com> <ann@x.com>"],
			[{ to: "Ann @ Work <ann@x.com>" }, "Ann @ Work <ann@x.com>"],
			[{ to: "ann@x.com Lee" }, "ann@x.com Lee"],
			[{ to: "ann@x.com (Lee" }, "ann@x.com (Lee"],
			// Half a pair of quotes would become the address's first letter.
			[{ to: "Ann 'ann@x.com" }, "'ann@x.com"],
			[{ to: "Ann ''ann@x.com" }, "''ann@x.com"],
			[{ to: "'ann@x.com \u200b" }, "'ann@x.com"],
			[{ to: "Ann 'a 'ann@x.com" }, "'ann@x.com"],
			[{ to: "Ann 'ann'@x.com" }, "'ann'@x.com"],
			[{ to: "Ann 'ann@x.com, Bob <'ann@x.com>" }, "'ann@x.com"],
			[{ to: "ann@x.com，bob@x.com" }, "ann@x.com，bob@x.com"],
			[{ to: boss, cc: "," }, ","],
		] as const) {
			const text = `can't be read as a recipient, so nothing was saved or sent.`;
			for (const [tool, more] of [
				["send_email", { subject: "s", body: "b" }],
				["create_draft", { subject: "s", body: "b" }],
				["update_draft", { uid: kept.uid }],
			] as const) {
				const { error } = await call(mcp, tool, { ...more, ...args });
				const field = "bcc" in args ? "bcc" : "cc" in args ? "cc" : "to";
				// nodemailer takes some of these whole as a name.
				const given = (args as Record<string, string>)[field];
				const isNamed = [entry, given].some((name) =>
					error?.startsWith(`Error: ${field}: ${JSON.stringify(name)} ${text}`),
				);
				assert.ok(isNamed, `${tool}: ${error}`);
			}
		}
		assert.equal(smtp.received.length, 0, "nothing was sent");
		assert.deepEqual(
			(await inspect(port, drafts)).map((m) => m.uid),
			before,
			"no draft was saved or replaced",
		);
	});

	it("a stored draft's recipient without an address, or with more than one reading, is refused and named, until its field is given again", async () => {
		const sent = smtp.received.length;
		for (const [cc, name] of [
			["Bob, cat@x.com", "Bob"],
			["ann@x.com bob@x.com, cat@x.com", "ann@x.com bob@x.com"],
			["Team: Bob, cat@x.com;", "Bob"],
			["Bob @ Work <bob@x.com>, cat@x.com", "Bob @ Work <bob@x.com>"],
			["dan@x.com <bob@x.com>, cat@x.com", "dan@x.com <bob@x.com>"],
			["<bob@x.com> <dan@x.com>, cat@x.com", "<bob@x.com> <dan@x.com>"],
			["Ann 'ann@x.com, cat@x.com", "'ann@x.com"],
			["cat@x.com\r\nCc: Ann\r\n 'ann'@x.com", "'ann'@x.com"],
		] as const) {
			const raw = `From: me@example.com\r\nTo: ann@x.com\r\nCc: ${cc}\r\nSubject: typed\r\n\r\nx\r\n`;
			await appendRaw(port, drafts, raw, ["\\Draft"]);
			const uid = (await inspect(port, drafts)).at(-1)?.uid;
			const text = `Error: Draft UID ${uid} has "${name}" in cc, which can't be read as a recipient; `;
			if (name.includes("<")) {
				// Shown whole, in quotes, so that no address is picked out of it.
				const shown = `"${name}", cat@x.com`;
				assert.equal((await call(mcp, "get_draft", { uid })).cc, shown);
				assert.equal((await call(mcp, "get_email", { uid, folder: drafts })).cc, shown);
			}
			assert.ok((await call(mcp, "send_draft", { uid })).error?.startsWith(`${text}nothing was sent.`));
			assert.ok(
				(await call(mcp, "update_draft", { uid, body: "y" })).error?.startsWith(`${text}the draft is unchanged.`),
			);
			assert.equal(smtp.received.length, sent);
			const res = await call(mcp, "update_draft", { uid, cc: "bob@x.com, cat@x.com" });
			assert.deepEqual([res.to, res.cc], ["ann@x.com", "bob@x.com, cat@x.com"], res.error);
		}
	});

	it("a stored draft's recipient that a quote out of place hides is refused, not lost, and a quoted name is just a name", async () => {
		const sent = smtp.received.length;
		/** The UID of a draft with this Cc, as another mail program saved it. */
		const stored = async (cc: string): Promise<number> => {
			const raw = `From: me@example.com\r\nTo: cat@x.com\r\nCc: ${cc}\r\nSubject: quotes\r\n\r\nx\r\n`;
			await appendRaw(port, drafts, raw, ["\\Draft"]);
			return (await inspect(port, drafts)).at(-1)?.uid as number;
		};
		for (const cc of [
			'5" pipes <ann@x.com>, 6" pipes <bob@x.com>',
			'5" pipes ann@x.com, 6" pipes <bob@x.com>',
			'5" pipes <ann@x.com> 6" pipes <bob@x.com>',
			'5" pipes <ann@x.com>,\r\n 6" pipes <bob@x.com>',
			'5" pipes <ann@x.com> (x), 6" pipes <bob@x.com>',
			'5" pipes <"ann"@x.com>, 6" pipes <bob@x.com>',
			'5" pipes "ann x"@x.com 6" pipes <bob@x.com>',
			'5" pipes <"ann x" @x.com>, 6" pipes <bob@x.com>',
			'5" "ann"@x.com',
			'"Ann" <ann@x.com>\r\nCc: 5" pipes <bob@x.com>, 6" pipes <dan@x.com>',
			'5" pipes (c <ann@x.com>), 6" pipes <bob@x.com>',
			'5\\" pipes <ann@x.com>, (c 6" pipes <bob@x.com>, cat@x.com',
			'5" pipes =?utf-8?Q?ann?=@x.com, 6" pipes <bob@x.com>',
			'5"x 6" monitor <bob@x.com>',
			'5)" pipes <ann@x.com>, 6" pipes <bob@x.com>',
			'"Ann ann@y.com" <ann@x.com>\r\nCc: 5"x 6" monitor <bob@x.com>',
			'"ann"x@y.com',
			'"ann"x (c) @y.com',
			'J."Ann <ann@x.com>" <bob@x.com>',
		]) {
			const uid = await stored(cc);
			const { error } = await call(mcp, "update_draft", { uid, body: "y" });
			assert.ok(
				error?.includes(" in cc, which can't be read as a recipient; the draft is unchanged."),
				`${cc}: ${error}`,
			);
			const send = await call(mcp, "send_draft", { uid });
			assert.ok(
				send.error?.includes(" in cc, which can't be read as a recipient; nothing was sent."),
				`${cc}: ${send.error}`,
			);
		}
		assert.equal(smtp.received.length, sent);
		for (const cc of [
			'"Ann <ann@x.com>, East" <east@x.com>',
			'"Team <ann@x.com>; Bob" <team@x.com>, "5\\" pipes" <bob@x.com>',
			'"Ann" <ann@x.com> (or bob@x.com)',
			"Ann 'ann@x.com' <ann@x.com>, 'cat@x.com, \"Lee 'bob@x.com\" <'bob@x.com>",
			'"Ann" <ann@x.com> (or "bob@x.com" (or cat@y.com) dan@x.com)',
			'Dr. "Ann <ann@y.com>" <ann@x.com>',
			'"A"."B" <ann@x.com>, (c)"Bob" <bob@x.com>, "C" ."D" <cat@x.com>, (c) . "E" <dan@x.com>',
			'"Ann ann@y.com""East" <ann@x.com>, bob@x.com <bob@x.com>',
			'"Ann ann@y.com"Lee <ann@x.com>, <@a.com,@b.com:bob@x.com>',
			'"bob@x.com" <bob@x.com>, Ann :) <ann@x.com> (or cat@y.com), HOME\\Dan <dan@x.com>',
			'"Bob" <bob@x.com>, ann@x.com <ann@x.com>, "a@b": cat@x.com;, "c@d":;, dan@[IPv6:::1]',
			'"Ann ann@y.com" "East" <ann@x.com>, "b b"@x.com',
			'"Ann" <ann@x.com>, =?utf-8?Q?Caf=C3=A9?= <bob@x.com>',
		]) {
			const res = await call(mcp, "update_draft", { uid: await stored(cc), body: "y" });
			assert.equal(res.updated, true, `${cc}: ${res.error}`);
		}
		// What create_draft takes, update_draft keeps.
		const made = await call(mcp, "create_draft", {
			to: '"Ann <ann@x.com>, East" <east@x.com>',
			subject: "kept",
			body: "x",
		});
		const kept = await call(mcp, "update_draft", { uid: made.uid, body: "y" });
		assert.deepEqual([kept.updated, kept.to], [true, made.to], kept.error);
	});

	it("refuses a double quote out of place, and says how to write such a name", async () => {
		const before = [smtp.received.length, (await inspect(port, drafts)).length];
		for (const to of [
			'"Ann <ann@x.com>, bob@x.com',
			'5" pipes <ann@x.com>, 6" pipes <bob@x.com>',
			'["ann@x.com","bob@x.com"]',
			'\\"ann@x.com\\"',
			'"ann"x .a @y.com',
			'"ann"x (c) . @y.com',
			'5" pipes <bob@x.com>',
			'5"x 6" monitor <bob@x.com>',
			'5" pipes <"ann x"@x.com>, 6" pipes <bob@x.com>',
			'5ann@z.com, 5" "ann"@x.com',
			'"ann"x @y.com',
			'"ann"x (c) @y.com',
			'ann@x"y"z.com',
		]) {
			for (const tool of ["send_email", "create_draft"]) {
				const { error } = await call(mcp, tool, { to, subject: "x", body: "y" });
				assert.ok(
					error?.includes(" has a double quote out of place, so nothing was saved or sent. "),
					`${to}: ${error}`,
				);
			}
		}
		assert.deepEqual([smtp.received.length, (await inspect(port, drafts)).length], before);
		const res = await call(mcp, "send_email", { to: '"5\\" pipes" <bob@x.com>', subject: "x", body: "y" });
		assert.deepEqual(res.accepted, ["bob@x.com"], res.error);
	});

	it("takes a name that repeats the address in other letters, and a quoted name that holds another one", async () => {
		const to =
			"Ann@X.com <ann@x.com>, 'Hal@X.com' <hal@x.com>, Ida Ida@X.com <ida@x.com>, " +
			'"bob@x.com" <bob@y.com>, "Cat, or dan@x.com" <cat@x.com>, "e,f"@x.com, "gus"@x.com';
		const res = await call(mcp, "send_email", { to, subject: "names", body: "b" });
		const all = ["ann@x.com", "hal@x.com", "ida@x.com", "bob@y.com", "cat@x.com", '"e,f"@x.com', "gus@x.com"];
		assert.deepEqual(res.accepted, all, res.error);
		assert.deepEqual(sentTo(), res.accepted);
		const name = "Copy of SALES@x.com <sales@x.com>";
		const quoted = await call(mcp, "create_draft", { to: `"${name}" <desk@x.com>`, subject: "quoted", body: "b" });
		assert.equal(quoted.to, `"${name}" <desk@x.com>`, quoted.error);
		// The test's SMTP server takes no address with a blank in it.
		const draft = await call(mcp, "create_draft", { to: '"a\\ b"@x.com', subject: "escaped", body: "b" });
		assert.equal(draft.to, '"a b"@x.com', draft.error);
	});

	it("takes brackets that hold nothing, or stand in quotes, a comment or a name", () => {
		for (const [to, addresses] of [
			["Ann <ann@x.com>, I <3 you <bob@x.com>", ["ann@x.com", "bob@x.com"]],
			["ann@x.com\n\u00a0\n<'bob@x.com>", ["ann@x.com", "'bob@x.com"]],
			['Ann <> <ann@x.com>, "Bob <b>" <bob@x.com> (<c>), a > b <cat@x.com>', ["ann@x.com", "bob@x.com", "cat@x.com"]],
			["team: Ann <ann@x.com>; Bob <bob@x.com>", ["ann@x.com", "bob@x.com"]],
			["Ann <@a.com,@b.com:ann@x.com>, Bob <bob@x.com>", ["ann@x.com", "bob@x.com"]],
			["Ann < @a.com,@b.com:ann@x.com>, Bob <bob@x.com>", ["ann@x.com", "bob@x.com"]],
			['Ann <"ann"@x.com>, Bob <bob@x.com>', ["ann@x.com", "bob@x.com"]],
			["'ann@x.com, Team: 'bob'@x.com;, Cat <'cat@x.com>", ["'ann@x.com", "'bob'@x.com", "'cat@x.com"]],
			["Ann 'ann@x.com' <ann@x.com>", ["ann@x.com"]],
			['team: "Lee,\r\n Ann" <ann@x.com>, bob@x.com;', ["ann@x.com", "bob@x.com"]],
			['Ann <ann@x.com>, "Lee,\r\n Bob" <bob@x.com>\n"Cat\n" <cat@x.com>', ["ann@x.com", "bob@x.com", "cat@x.com"]],
		] as const)
			assert.deepEqual(
				recipientsArg({ to }, "to")?.map((r) => (typeof r === "string" ? r : r.address)),
				addresses,
			);
	});

	it("still refuses what a quoted name over two lines could hide", () => {
		for (const to of [
			'"Ann <ann@x.com>\n"Bob <bob@x.com>',
			'"Ann ann@x.com\n" <bob@x.com>',
			'5" pipes <ann@x.com>\n6" pipes <bob@x.com>',
			'Ann "Lee\n" <ann@x.com>',
		])
			assert.throws(() => recipientsArg({ to }, "to"), InputError, to);
	});

	it("reads a long run of quotes in one pass", () => {
		const long = performance.now();
		assert.throws(() => recipientsArg({ to: `"a${"\n".repeat(100_000)}`.repeat(3) }, "to"), InputError);
		assert.ok(performance.now() - long < 2000);
		const start = performance.now();
		assert.throws(() => recipientsArg({ to: '\\"'.repeat(100_000) }, "to"), /has a double quote out of place/);
		const name = '"\\"" '.repeat(50_000); // quotes that are all in place
		assert.throws(() => recipientsArg({ to: name }, "to"), /can't be read as a recipient/);
		assert.equal(recipientsArg({ to: `${name}<ann@x.com>` }, "to")?.length, 1);
		const comments = `ann@x.com ${"(x ".repeat(100_000)}`; // without an end
		assert.throws(() => recipientsArg({ to: comments }, "to"), /can't be read as a recipient/);
		assert.ok(performance.now() - start < 2000);
	});

	it("a message with a recipient that nodemailer would leave out is refused, not sent to the others", async () => {
		const config = loadConfig(envFor(port, sendEnv(smtp))) as AccountConfig;
		const before = smtp.received.length;
		const good = { name: "Ann", address: "ann@example.com" };
		for (const address of ["bob@x.com@y.com", "bob@x..com", '"b<b"@x.com']) {
			const error = {
				name: "InputError",
				message: /isn't an address that an email can go to, so nothing was saved or sent/,
			};
			for (const field of ["to", "cc", "bcc"]) {
				const mail = { from: "me@example.com", to: [good], [field]: [good, { name: "", address }], text: "x" };
				await assert.rejects(buildRaw(mail, { keepBcc: true }), error, address);
				await assert.rejects(sendMessage(config, mail), error, address);
			}
			const envelope = { from: "me@example.com", to: [good.address, address] };
			// A stored draft's: send_draft takes no recipients.
			const stored = { name: "InputError", message: /nothing was saved or sent\. Give update_draft that field again/ };
			await assert.rejects(sendMessage(config, { raw: "Subject: x\r\n\r\nx", envelope }), stored, address);
		}
		assert.equal(smtp.received.length, before);
	});

	it("EMAIL_FROM keeps the quotes and brackets that belong to its name", () => {
		for (const [from, quoted] of [
			['Service "R&D <East>" @ Work <me@example.com>', '"Service R&D <East> @ Work" <me@example.com>'],
			['Service "D\\"Angelo" @ Work <me@example.com>', '"Service D\\"Angelo @ Work" <me@example.com>'],
			['O"Brien @ Work<me@example.com>', '"O\\"Brien @ Work" <me@example.com>'],
			['O"Brien @ Work <me@example.com> (O"Brien)', '"O\\"Brien @ Work" <me@example.com>'],
			['O"Brien @ Work <"me"@example.com>', '"O\\"Brien @ Work" <"me"@example.com>'],
			["Ann <one@example.com> @ Work <me@example.com>", "Ann <one@example.com> @ Work <me@example.com>"],
		] as const)
			assert.equal(quotedSender(from), quoted);
	});

	it("EMAIL_FROM keeps its address when its name has an @", () => {
		for (const [from, address] of [
			["Me @ Work <me@example.com>", "me@example.com"],
			["Me@Example.com <me@example.com>", "me@example.com"],
			["old@example.com <me@example.com>", "me@example.com"],
			['"Me, @ Work" <me@example.com>', "me@example.com"],
			["Doe, John @ Acme <me@example.com>", "me@example.com"],
			["Me @ Work (Contractor) <me@example.com> (mobile)", "me@example.com"],
			['"Me" @ Work <me@example.com>', "me@example.com"],
			['Service "R&D <East>" @ Work <me@example.com>', "me@example.com"],
			['Service "D\\"Angelo" @ Work <me@example.com>', "me@example.com"],
			["one@example.com, Two <two@example.com>", "one@example.com"],
		] as const) {
			const config = loadConfig({ ...envFor(port), EMAIL_FROM: from }) as AccountConfig;
			assert.equal(senderAddress(config.from), address, from);
			assert.ok(ownAddresses(config).has(address), from);
		}
	});

	it("reads a line break as a comma", async () => {
		const args = {
			to: "Ann <ann@x.com>\nBob <bob@x.com>\r\n\r\ncat@x.com,\n",
			cc: "dan@x.com\u2028eve@x.com",
			bcc: "\nfay@x.com",
			subject: "lines",
			body: "b",
		};
		const all = ["ann@x.com", "bob@x.com", "cat@x.com", "dan@x.com", "eve@x.com", "fay@x.com"];
		assert.deepEqual((await call(mcp, "send_email", args)).accepted, all);
		assert.deepEqual(sentTo(), all);
		const draft = await call(mcp, "create_draft", args);
		assert.equal(draft.to, "Ann <ann@x.com>, Bob <bob@x.com>, cat@x.com");
		assert.equal(draft.cc, "dan@x.com, eve@x.com");
		assert.equal(draft.bcc, "fay@x.com");
		assert.deepEqual(await sendDraft(draft.uid), all);
	});

	it("shows in the result who the draft goes to: a new list, one that is kept, and one that is emptied", async () => {
		const draft = await call(mcp, "create_draft", { to: "ann@x.com", cc: "bob@x.com", subject: "u", body: "b" });
		const changed = await call(mcp, "update_draft", {
			uid: draft.uid,
			to: "Cat <cat@x.com>\ndan@x.com",
			bcc: "eve@x.com",
		});
		assert.equal(changed.to, "Cat <cat@x.com>, dan@x.com");
		assert.equal(changed.cc, "bob@x.com");
		assert.equal(changed.bcc, "eve@x.com");
		const emptied = await call(mcp, "update_draft", { uid: changed.new_uid, cc: "" });
		assert.equal(emptied.cc, undefined);
		assert.deepEqual(await sendDraft(emptied.new_uid), ["cat@x.com", "dan@x.com", "eve@x.com"]);
	});

	it("takes a group's members, and a group that names no one", async () => {
		const res = await call(mcp, "create_draft", {
			to: "undisclosed-recipients:;",
			cc: "Team: ann@x.com, Bob <bob@x.com>;",
			bcc: "cat@x.com",
			subject: "groups",
			body: "b",
		});
		assert.equal(res.to, "undisclosed-recipients:;");
		assert.equal(res.cc, "ann@x.com, Bob <bob@x.com>");
		assert.deepEqual(await sendDraft(res.uid), ["ann@x.com", "bob@x.com", "cat@x.com"]);
	});

	it("writes a group that names no one once, also when its name holds an address", async () => {
		const group = '"team@x.com":;';
		const res = await call(mcp, "create_draft", { to: group, cc: "ann@x.com", subject: "group", body: "b" });
		assert.equal(res.to, group, res.error);
		const raw = (await inspect(port, drafts)).find((m) => m.uid === res.uid)?.raw;
		assert.match(String(raw), /^To: "team@x\.com":;\r?$/m);
	});

	it("shows a computed recipient as the draft has it, whatever a sender wrote as the address", async () => {
		const word = encodedWord("ann").replace(/=$/, "=");
		await appendRaw(
			port,
			"Archive",
			`From: Eve <eve@example.com>\r\nReply-To: <${word}@example.com>\r\nTo: me@example.com\r\nSubject: odd reply-to\r\n` +
				"Message-ID: <odd-reply-to@example.com>\r\n\r\nx\r\n",
			[],
		);
		const uid = (await inspect(port, "Archive")).at(-1)?.uid;
		const res = await call(mcp, "create_draft", { reply_to_uid: uid, reply_to_folder: "Archive", body: "b" });
		assert.ok(!res.error, res.error);
		assert.deepEqual(addressesIn(res.to), await sendDraft(res.uid));
	});

	it("the addresses in a result equal those in the envelope and in the saved draft, for any list it takes", async () => {
		const names = ["", "Ann ", '"Smith, John" ', '"other@x.com" ', "Zoé ", '"a \\"b\\" <c@x.com>" ', "A (b) "];
		const locals = ["ann", "o'neil", "a+b", '"x,y"', "jörg", "UP"];
		const domains = ["x.com", "[127.0.0.1]", "sub.x-y.com"];
		const separators = [", ", ",", "\n", "\r\n ", "; ", ",\n"];
		// A fixed sequence (a linear congruential generator), so a failure can be repeated.
		let seed = 7;
		const pick = <T>(list: readonly T[]): T => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return list[Math.floor(seed / 65536) % list.length] as T;
		};
		for (let round = 0; round < 40; round++) {
			const expected: string[] = [];
			const list = (field: string, count: number): string => {
				let text = "";
				for (let i = 0; i < count; i++) {
					const name = pick(names);
					const local = pick(locals);
					// Each address once, so no list depends on which of two is kept.
					const unique = local.endsWith('"') ? `${local.slice(0, -1)}${field}${i}"` : `${local}${field}${i}`;
					const address = `${unique}@${pick(domains)}`;
					expected.push(address);
					text += `${i ? pick(separators) : ""}${name ? `${name}<${address}>` : address}`;
				}
				return text;
			};
			const args = {
				to: list("t", 1 + (round % 4)),
				cc: list("c", round % 3),
				bcc: list("b", round % 2),
				subject: "p",
				body: "b",
			};
			const sent = await call(mcp, "send_email", args);
			assert.deepEqual(sent.accepted, expected, JSON.stringify(args));
			const draft = await call(mcp, "create_draft", args);
			const shown = [draft.to, draft.cc, draft.bcc].flatMap(addressesIn);
			assert.deepEqual(shown, expected, JSON.stringify([args, draft]));
			assert.deepEqual(await sendDraft(draft.uid), expected, JSON.stringify(args));
		}
	});
});
