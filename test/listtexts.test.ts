// B81: list_emails and search_emails with include_text: each listed email's text, all of them within one budget.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { MAX_LISTED_TEXT_BYTES } from "../src/lib/messageTexts.ts";
import type { CommandHandler, MockFolder, MockMessage, MockPlugin } from "./support/hoodiecrow.ts";
import { type AcrossReply, call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow, inspect, recordCommands, refuse } from "./support/mocks.ts";

/** An email of the day `day` with this body; its ID and subject are `name`. */
const mail = (name: string, day: number, body: string): MockMessage => ({
	raw: `From: ann@example.com\r\nSubject: ${name}\r\nMessage-ID: <${name}@example.com>\r\n\r\n${body}`,
	internaldate: new Date(Date.UTC(2026, 0, day)),
});

/** What a reply quotes, which trim cuts. */
const QUOTE = "\r\n\r\nOn Mon, 5 Jan 2026 at 10:00, Bob <bob@example.com> wrote:\r\n> Shall we?";

/** Starts a mock with this INBOX and these folders beside it, and gives its port. */
async function started(
	t: TestContext,
	inbox: MockMessage[],
	folders: Record<string, MockFolder> = {},
	plugins: MockPlugin[] = [],
): Promise<number> {
	const server = hoodiecrow({ storage: { INBOX: { messages: inbox }, "": { separator: "/", folders } }, plugins });
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise<void>((resolve) => server.close(resolve)));
	return server.address().port;
}

/** Connects a client with these settings. */
async function client(t: TestContext, env: Record<string, string>): Promise<Client> {
	const mcp = await connectMcp(env);
	t.after(() => mcp.close());
	return mcp;
}

/** Two accounts, each on its own mock. */
const twoAccounts = (ports: readonly number[]): Record<string, string> =>
	Object.fromEntries(
		ports.flatMap((port, i) =>
			Object.entries({
				NAME: `account${i + 1}`,
				HOST: "127.0.0.1",
				PORT: String(port),
				TLS: "false",
				REQUIRE_TLS: "false",
				USER: "testuser",
				PASSWORD: "testpass",
			}).map(([key, value]) => [`IMAP_${i + 1}_${key}`, value]),
		),
	);

/** A text as a listing gives it: the text, "cut: " and the text, or why there is none. */
const shown = (m: { text?: string; text_truncated?: boolean; text_omitted?: string }): string | undefined =>
	m.text_omitted ?? (m.text_truncated ? `cut: ${m.text}` : m.text);

describe("include_text in list_emails and search_emails (B81)", () => {
	it("adds each email's text, trimmed unless trim: false, and marks nothing as read", async (t) => {
		const port = await started(t, [mail("one", 1, "First"), mail("two", 2, `Yes.${QUOTE}`)]);
		const mcp = await client(t, envFor(port));
		for (const tool of ["list_emails", "search_emails"] as const) {
			const { messages, text_budget_reached } = await call(mcp, tool, { include_text: true });
			assert.deepEqual(messages.map(shown), ["Yes.\n", "First"], tool);
			assert.ok(messages[0]?.trimmed?.quoted, tool);
			assert.equal(text_budget_reached, undefined, tool);
			const whole = await call(mcp, tool, { include_text: true, trim: false });
			assert.match(String(whole.messages[0]?.text), /^Yes\.[^]*> Shall we\?/, tool);
			const without = await call(mcp, tool, {});
			assert.ok(
				without.messages.every((m) => !("text" in m) && !("trimmed" in m)),
				tool,
			);
		}
		assert.ok((await inspect(port, "INBOX")).every((m) => !m.flags.includes("\\Seen")));
	});

	it("gives a compact listing's texts beside its lines, which stay as they are", async (t) => {
		const inbox = [mail("one", 1, "First\tline\r\nsecond line"), mail("two", 3, "Two")];
		const port = await started(t, inbox, { Archive: { messages: [mail("old", 2, "Old")] } });
		const mcp = await client(t, envFor(port));
		const args = { format: "compact" };
		const listed = await call(mcp, "list_emails", { ...args, include_text: true });
		assert.deepEqual(listed.lines, (await call(mcp, "list_emails", args)).lines);
		assert.deepEqual(
			listed.texts?.map(({ uid, folder, text }) => [uid, folder, text]),
			[
				[2, undefined, "Two"],
				[1, undefined, "First\tline\nsecond line"],
			],
		);
		const everywhere = { ...args, all_folders: true, previews: false };
		const found = await call(mcp, "search_emails", { ...everywhere, include_text: true });
		assert.deepEqual(found.lines, (await call(mcp, "search_emails", everywhere)).lines);
		assert.deepEqual(
			found.texts?.map(({ uid, folder, text }) => [uid, folder, text]),
			[
				[2, "INBOX", "Two"],
				[1, "Archive", "Old"],
				[1, "INBOX", "First\tline\nsecond line"],
			],
		);
		const none = await call(mcp, "list_emails", {
			...args,
			include_text: true,
			unseen_only: true,
			since_date: "2030-01-01",
		});
		assert.deepEqual([none.lines, none.texts], [[], undefined]);
	});

	it("shares MAX_BODY_CHARS, the newest first, and reads only the emails listed", async (t) => {
		const fetches: string[] = [];
		const text = (letter: string): string => letter.repeat(120);
		const port = await started(
			t,
			[mail("a", 1, text("a")), mail("c", 3, text("c")), mail("e", 5, text("e"))],
			{ Archive: { messages: [mail("b", 2, text("b")), mail("d", 4, text("d"))] } },
			[recordCommands(["UID FETCH"], fetches)],
		);
		const mcp = await client(t, envFor(port, { MAX_BODY_CHARS: "300" }));
		const all = await call(mcp, "search_emails", { all_folders: true, include_text: true });
		assert.deepEqual(all.messages.map(shown), [
			text("e"),
			text("d"),
			`cut: ${"c".repeat(60)}`,
			"result limit",
			"result limit",
		]);
		assert.equal(all.text_budget_reached, true);
		fetches.length = 0;
		const two = await call(mcp, "search_emails", { all_folders: true, include_text: true, limit: 2, previews: false });
		assert.deepEqual(two.messages.map(shown), [text("e"), text("d")]);
		assert.equal(two.text_budget_reached, undefined);
		const sources = fetches.filter((f) => /BODY\.PEEK\[\]/i.test(f)).map((f) => /UID FETCH (\S+)/i.exec(f)?.[1]);
		assert.deepEqual(sources, ["3", "2"]);
	});

	it("says why a text is missing, and gives the others", async (t) => {
		const port = await started(
			t,
			[
				mail("fine", 1, "Fine"),
				mail("refused", 2, "x"),
				mail("large", 3, "A long line.\r\n".repeat(MAX_LISTED_TEXT_BYTES / 14 + 1)),
			],
			{},
			[refuse("UID FETCH", (data) => /UID FETCH 1:2 \(.*BODY\.PEEK\[\]/i.test(String(data)))],
		);
		const mcp = await client(t, envFor(port));
		const { messages } = await call(mcp, "list_emails", { include_text: true, previews: false });
		assert.equal(messages[0]?.text_omitted, "too large");
		assert.match(String(messages[1]?.text_omitted), /^failed: ./);
		const one = await call(mcp, "search_emails", { subject: "fine", include_text: true });
		assert.deepEqual(one.messages.map(shown), ["Fine"]);
	});

	it("goes with new_only and mark_checked", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "b81-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const port = await started(t, [mail("one", 1, "First"), mail("two", 2, "Second")]);
		const mcp = await client(t, envFor(port, { IMAP_STATE_DIR: dir }));
		const res = await call(mcp, "list_emails", { new_only: true, mark_checked: true, include_text: true });
		assert.deepEqual([res.messages.map(shown), res.marked_checked_uid], [["Second", "First"], 2]);
	});

	it("shares the budget between accounts, and an account that fails takes nothing from it", async (t) => {
		// More than one batch of ten, so that some texts were read when the connection goes.
		const many = Array.from({ length: 12 }, (_, i) => mail(`m${i}`, i + 1, "0123456789"));
		let dropping = false;
		/** Closes the connection as the second batch of texts is asked for. */
		const drop: MockPlugin = (server) => {
			const fetch = server.getCommandHandler("UID FETCH") as CommandHandler;
			server.setCommandHandler("UID FETCH", (connection, parsed, data, callback) => {
				if (dropping && /UID FETCH 1:2 \(.*BODY\.PEEK\[\]/i.test(String(data))) return connection.socket.destroy();
				return fetch(connection, parsed, data, callback);
			});
		};
		const ports = [await started(t, many, {}, [drop]), await started(t, many)];
		const mcp = await client(t, { ...twoAccounts(ports), MAX_BODY_CHARS: "150" });
		const args = { account: "all", include_text: true, previews: false };
		for (const tool of ["list_emails", "search_emails"] as const) {
			dropping = false;
			const both = (await call(mcp, tool, args)) as unknown as AcrossReply<"list_emails">;
			const texts = both.accounts.map(({ messages }) => messages.map(shown));
			assert.deepEqual(texts[0], Array(12).fill("0123456789"), tool);
			assert.deepEqual(texts[1], [...Array(3).fill("0123456789"), ...Array(9).fill("result limit")], tool);
			assert.deepEqual(
				both.accounts.map((a) => a.text_budget_reached),
				[undefined, true],
				tool,
			);
			dropping = true;
			const one = (await call(mcp, tool, args)) as unknown as AcrossReply<"list_emails">;
			assert.deepEqual(one.accounts_failed, ["account1"], tool);
			assert.deepEqual(one.accounts[1]?.messages.map(shown), Array(12).fill("0123456789"), tool);
		}
	});

	it("refuses trim without include_text, and either when it isn't true or false", async (t) => {
		const mcp = await client(t, envFor(await started(t, [mail("one", 1, "First")])));
		for (const tool of ["list_emails", "search_emails"] as const) {
			assert.match(String((await call(mcp, tool, { trim: false })).error), /trim needs include_text: true/, tool);
			assert.match(String((await call(mcp, tool, { include_text: "yes" })).error), /include_text must be/, tool);
		}
	});
});
