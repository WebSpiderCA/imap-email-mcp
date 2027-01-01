// B87: SEND_LIMIT, the most emails that an account sends in an hour.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import { SendLimit } from "../src/lib/sendLimit.ts";
import type { AccountConfig } from "../src/types/index.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { type CapturingSmtp, inspect, startImap, startSmtp } from "./support/mocks.ts";

const HOUR = 3_600_000;

const BASE = { IMAP_HOST: "h", IMAP_USER: "me@example.com", IMAP_PASSWORD: "p" };

/** One account's config, with SEND_LIMIT as given. */
const configOf = (env: Record<string, string> = {}): AccountConfig => loadConfig({ ...BASE, ...env }) as AccountConfig;

describe("SendLimit (B87)", () => {
	it("allows as many as the limit in any hour, and says when the next can go", (t) => {
		t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T10:00:00Z") });
		let now = 1000;
		const limit = new SendLimit(() => now);
		const config = configOf({ SEND_LIMIT: "2" });
		limit.claim(config).sent();
		now += HOUR / 2;
		limit.claim(config).sent();
		assert.throws(
			() => limit.claim(config),
			/has sent 2 emails .* SEND_LIMIT is 2: nothing was sent\. .* in 30 minutes \(2026-12-31T10:30:00\.000Z\)/,
		);
		now += HOUR / 2 - 1;
		assert.throws(() => limit.claim(config), /in 1 minute \(/);
		now += 1;
		// The first is an hour old now; the second still counts.
		limit.claim(config).sent();
		assert.throws(() => limit.claim(config), /in 30 minutes/);
	});

	it("takes one that wasn't sent off the count, once", () => {
		let now = 0;
		const limit = new SendLimit(() => now);
		const config = configOf({ SEND_LIMIT: "2" });
		const { release } = limit.claim(config);
		now = HOUR / 6;
		limit.claim(config).sent();
		release();
		release();
		limit.claim(config).sent();
		// The one that was taken off is the first, so the oldest that counts is 0 minutes old and not 10.
		assert.throws(() => limit.claim(config), /has sent 2 emails .* in 60 minutes/);
	});

	it("counts by the sending login: another account's emails don't count, the same login under another name does", () => {
		const limit = new SendLimit(() => 5);
		limit.claim(configOf({ SEND_LIMIT: "1" })).sent();
		limit.claim(configOf({ SEND_LIMIT: "1", IMAP_USER: "other@example.com" })).sent();
		// A server can take it for another login, with a password of its own.
		limit.claim(configOf({ SEND_LIMIT: "1", IMAP_USER: "ME@example.com" })).sent();
		assert.throws(
			() => limit.claim(configOf({ SEND_LIMIT: "1", IMAP_HOST: "H", EMAIL_FROM: "x@y.com" })),
			/SEND_LIMIT/,
		);
	});

	it("is 30 unless it is set, and 0 is no limit", () => {
		const limit = new SendLimit(() => 5);
		assert.equal(configOf().sendLimit, 30);
		for (let i = 0; i < 30; i++) limit.claim(configOf()).sent();
		assert.throws(() => limit.claim(configOf()), /SEND_LIMIT is 30/);
		for (let i = 0; i < 100; i++) limit.claim(configOf({ SEND_LIMIT: "0" })).sent();
	});

	it("starts the hour when the email is sent, not when its sending begins", () => {
		let now = 0;
		const limit = new SendLimit(() => now);
		const config = configOf({ SEND_LIMIT: "1" });
		const { sent } = limit.claim(config);
		assert.throws(
			() => limit.claim(config),
			/\(1 of them still being sent\).* can be sent an hour after one that is being sent now, or at once if that one can't be sent\./,
		);
		now = HOUR;
		assert.throws(
			() => limit.claim(config),
			/being sent now/,
			"one that is still being sent counts, however long it takes",
		);
		sent();
		now = HOUR + 1;
		assert.throws(() => limit.claim(config), /in 60 minutes/);
		now = 2 * HOUR;
		limit.claim(config);
	});

	it("counts what an account without a limit sends with the same login", () => {
		const limit = new SendLimit(() => 5);
		limit.claim(configOf({ SEND_LIMIT: "0" })).sent();
		assert.throws(() => limit.claim(configOf({ SEND_LIMIT: "1" })), /has sent 1 email/);
		limit.claim(configOf({ SEND_LIMIT: "0" }));
	});

	it("refuses a setting that isn't a number of emails", () => {
		for (const [value, problem] of [
			["-1", 'SEND_LIMIT must be 0 or a positive whole number (got "-1")'],
			["many", 'SEND_LIMIT must be 0 or a positive whole number (got "many")'],
			["10001", 'SEND_LIMIT must be at most 10000 (got "10001")'],
		] as const)
			assert.deepEqual(validateConfig(configOf({ SEND_LIMIT: value })), [problem]);
		for (const value of [" 5 ", "0", "10000"]) assert.deepEqual(validateConfig(configOf({ SEND_LIMIT: value })), []);
	});
});

describe("send_email and send_draft at SEND_LIMIT (B87)", () => {
	const closers: (() => Promise<unknown>)[] = [];
	after(async () => {
		for (const close of closers.reverse()) await close();
	});

	/** A server with the settings, the IMAP port, and the SMTP server that it sends through. */
	const start = async (env: Record<string, string>, options: Parameters<typeof startSmtp>[0] = {}) => {
		const imap = await startImap("gmail");
		closers.push(() => new Promise<void>((resolve) => imap.close(resolve)));
		const smtp: CapturingSmtp = await startSmtp(options);
		closers.push(() => new Promise<void>((resolve) => smtp.server.close(() => resolve())));
		const { port } = imap.address() as AddressInfo;
		const mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), EMAIL_FROM: "me@example.com", ...env }));
		closers.push(() => mcp.close());
		return { mcp, smtp, port };
	};

	const mail = { to: "a@x.com, b@x.com", subject: "s", body: "b" };

	it("both count together, an email to several people counts once, and a draft that is refused stays", async () => {
		const { mcp, smtp, port } = await start({ SEND_LIMIT: "2" });
		assert.equal((await call(mcp, "send_email", mail)).sent, true);
		const { uid } = await call(mcp, "create_draft", mail);
		assert.equal((await call(mcp, "send_draft", { uid })).sent, true);
		const { uid: next } = await call(mcp, "create_draft", mail);
		assert.match(
			(await call(mcp, "send_email", mail)).error ?? "",
			/^Error: This account's sending login has sent 2 emails/,
		);
		const refused = await call(mcp, "send_draft", { uid: next });
		assert.match(refused.error ?? "", /nothing was sent\. The next one can be sent in 60 minutes/);
		assert.equal(smtp.received.length, 2);
		const left = (await inspect(port, "[Gmail]/Drafts")).find((m) => m.uid === next);
		assert.deepEqual(left?.flags.includes("\\Deleted"), false);
		// It can be sent later: the refusal didn't mark it as sent, or as unknown.
		assert.match((await call(mcp, "send_draft", { uid: next })).error ?? "", /has sent 2 emails/);
	});

	it("calls at the same time share the limit", async () => {
		const { mcp, smtp } = await start({ SEND_LIMIT: "3" });
		const results = await Promise.all(Array.from({ length: 6 }, () => call(mcp, "send_email", mail)));
		assert.equal(results.filter((r) => r.sent).length, 3);
		assert.equal(smtp.received.length, 3);
	});

	it("an email that the server refuses doesn't count", async () => {
		let isRefusing = true;
		const { mcp } = await start({ SEND_LIMIT: "1" }, { rejectData: () => isRefusing });
		for (let i = 0; i < 3; i++) assert.doesNotMatch((await call(mcp, "send_email", mail)).error ?? "", /SEND_LIMIT/);
		isRefusing = false;
		assert.equal((await call(mcp, "send_email", mail)).sent, true);
		assert.match((await call(mcp, "send_email", mail)).error ?? "", /has sent 1 email within .*SEND_LIMIT/);
	});

	it("one that may have been sent counts", async () => {
		/** Ends every connection once the whole message is there, so that no answer comes. */
		const hangUp = (): void => {
			for (const connection of smtp.server.connections as Set<{ _socket: { destroy: () => void } }>)
				connection._socket.destroy();
		};
		const { mcp, smtp } = await start({ SEND_LIMIT: "1" }, { onMessage: hangUp });
		assert.match((await call(mcp, "send_email", mail)).error ?? "", /unknown whether it was sent/);
		assert.match((await call(mcp, "send_email", mail)).error ?? "", /SEND_LIMIT/);
	});
});
