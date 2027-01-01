// Emails that are gone, and folders that are made anew, between two commands of one call (B118, B126, B139): what is listed and
// counted then. Each call is made once whole before, so that only what happened in between makes the difference.
import { createServer, type AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadConfig } from "../src/lib/config.ts";
import { withImap } from "../src/lib/imapClient.ts";
import { countSenders } from "../src/lib/senderStats.ts";
import { checkSmtp } from "../src/lib/smtpClient.ts";
import type { AccountConfig } from "../src/types/index.ts";
import type { CommandHandler, MockFolder, MockImapServer, MockMessage, MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { hoodiecrow } from "./support/mocks.ts";

/** An email from this address that arrived on this day of June 2026; `type` and `body` are its content. */
const mail = (from: string, day: number, id = `${from}-${day}`, type = "text/plain", body = "x"): MockMessage => ({
	raw: `From: ${from}@example.com\r\nSubject: plan\r\nMessage-ID: <${id}@example.com>\r\nDate: Mon, 01 Jun 2026 08:00:00 +0000\r\nContent-Type: ${type}\r\n\r\n${body}`,
	internaldate: `${String(day).padStart(2, "0")}-Jun-2026 09:00:00 +0000`,
});

/**
 * Makes a plugin that does something to the mailbox just before the server answers a command for the nth time.
 *
 * @param command The command.
 * @param nth Which time, from 1.
 * @param act What is done.
 * @return The plugin.
 */
const before =
	(command: string, nth: number, act: (server: MockImapServer) => void): MockPlugin =>
	(server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		let count = 0;
		server.setCommandHandler(command, (...args) => {
			if (++count === nth) act(server);
			return original(...args);
		});
	};

/** Takes an email out of a folder. */
const take =
	(folder: string, uid: number) =>
	(server: MockImapServer): void => {
		const box = server.getMailbox(folder);
		assert.ok(
			box.messages.some((m) => m.uid === uid),
			"there is one to take",
		);
		box.messages = box.messages.filter((m) => m.uid !== uid);
	};

/** Makes a folder anew: its emails are numbered the other way round. */
const rebuild = (folder: string) => (server: MockImapServer) => {
	const box = server.getMailbox(folder);
	const uids = box.messages.map((m) => m.uid);
	box.messages.reverse().forEach((m, i) => (m.uid = uids[i] as number));
	box.uidvalidity = Number(box.uidvalidity) + 1000;
};

/** Starts a mock with these folders, and gives its port. */
async function started(
	t: TestContext,
	{ INBOX = [], ...others }: Record<string, MockMessage[]>,
	plugins: MockPlugin[] = [],
): Promise<number> {
	const folders: Record<string, MockFolder> = Object.fromEntries(
		Object.entries(others).map(([name, messages]) => [name, { messages }]),
	);
	const server = hoodiecrow({
		// A copy of each, since the plugins change them.
		storage: structuredClone({ INBOX: { messages: INBOX }, "": { separator: "/", folders } }),
		plugins,
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise<void>((resolve) => server.close(resolve)));
	return server.address().port;
}

/** Connects a client to such a mock. */
async function connected(...given: Parameters<typeof started>): Promise<Client> {
	const mcp = await connectMcp(envFor(await started(...given)));
	given[0].after(() => mcp.close());
	return mcp;
}

/** Where each listed email is, as "folder uid". */
const placesOf = (messages: { folder?: string; uid: number }[]): string[] =>
	messages.map(({ folder = "INBOX", uid }) => `${folder} ${uid}`);

describe("an email that is gone, or a folder made anew, during a call", () => {
	it("get_thread doesn't list or count an email that is gone before its preview", async (t) => {
		const answer = mail("bob", 2);
		answer.raw = `In-Reply-To: <ann-1@example.com>\r\n${answer.raw}`;
		const INBOX = [mail("ann", 1), answer];
		const read = (mcp: Client): Promise<string[]> =>
			call(mcp, "get_thread", { uid: 1 }).then((r) => [String(r.total), ...placesOf(r.messages)]);
		assert.deepEqual(await read(await connected(t, { INBOX })), ["2", "INBOX 1", "INBOX 2"]);
		let examined = 0;
		await read(await connected(t, { INBOX }, [countOf("EXAMINE", () => examined++)]));
		const gone = await connected(t, { INBOX }, [before("EXAMINE", examined, take("INBOX", 2))]);
		assert.deepEqual(await read(gone), ["1", "INBOX 1"]);
	});

	it("an email without a text is looked for too", async (t) => {
		const INBOX = [mail("ann", 1), mail("bob", 2, "file", "application/pdf", "JVBERg==")];
		const whole = await call(await connected(t, { INBOX }), "list_emails");
		assert.deepEqual([whole.total_matches, placesOf(whole.messages)], [2, ["INBOX 2", "INBOX 1"]]);
		const mcp = await connected(t, { INBOX }, [before("UID FETCH", 2, take("INBOX", 2))]);
		const listed = await call(mcp, "list_emails");
		assert.deepEqual([listed.total_matches, placesOf(listed.messages)], [1, ["INBOX 1"]]);
	});

	for (const tool of ["search_emails", "get_thread"] as const) {
		it(`${tool}: a copy in another folder stands in for an email that is gone from its own`, async (t) => {
			const folders = { INBOX: [mail("ann", 1, "same")], Archive: [mail("ann", 2, "same")] };
			const read = async (mcp: Client): Promise<string[]> => {
				const args = tool === "get_thread" ? { uid: 1 } : { text: "plan", all_folders: true };
				const { messages, ...rest } = await call(mcp, tool, args);
				return [`${rest.total_matches ?? rest.total} ${rest.duplicates_skipped}`, ...placesOf(messages)];
			};
			// get_thread looks in INBOX and Sent alone here.
			const given = tool === "get_thread" ? { INBOX: folders.INBOX, Sent: folders.Archive } : folders;
			const other = tool === "get_thread" ? "Sent" : "Archive";
			let examined = 0;
			const whole = await connected(t, given, [countOf("EXAMINE", () => examined++)]);
			const [counts, ...listed] = await read(whole);
			assert.deepEqual([counts, listed], [tool === "get_thread" ? "1 undefined" : "2 1", ["INBOX 1"]]);
			const taken = await connected(t, given, [before("EXAMINE", examined, take("INBOX", 1))]);
			assert.deepEqual(await read(taken), ["1 undefined", `${other} 1`]);
			const both = await connected(t, given, [
				before("EXAMINE", examined, (server) => {
					take("INBOX", 1)(server);
					take(other, 1)(server);
				}),
			]);
			assert.deepEqual(await read(both), ["0 undefined"]);
		});
	}

	it("get_thread: a copy stands in for the email that was asked for, also when another email has its Message-ID", async (t) => {
		const other = mail("bob", 2, "same");
		other.raw = String(other.raw).replace("plan", "other");
		const later = { ...other, internaldate: "03-Jun-2026 09:00:00 +0000" };
		for (const INBOX of [
			[mail("ann", 1, "same"), later],
			[mail("ann", 1, "same"), { ...other, internaldate: "01-Jun-2026 10:00:00 +0000" }],
		]) {
			const folders = { INBOX, Sent: [other] };
			const read = async (mcp: Client): Promise<string[]> => {
				const { total, messages } = await call(mcp, "get_thread", { folder: "Sent", uid: 1 });
				assert.ok(messages.every((m) => m.duplicate_message_id));
				return [String(total), ...placesOf(messages)];
			};
			let examined = 0;
			const whole = await connected(t, folders, [countOf("EXAMINE", () => examined++)]);
			assert.deepEqual(await read(whole), ["2", "INBOX 1", "Sent 1"]);
			// Before the first of the folders is opened for the previews.
			const gone = await connected(t, folders, [before("EXAMINE", examined - 1, take("Sent", 1))]);
			assert.deepEqual(await read(gone), ["2", "INBOX 1", "INBOX 2"]);
		}
	});

	it("sender_stats: an email that is gone takes nothing from the limit", async (t) => {
		const folders = { INBOX: [mail("ann", 1), mail("bob", 2), mail("cid", 3)], Archive: [mail("dan", 4)] };
		const count = async (limit: number, folder?: string): Promise<unknown[]> => {
			const port = await started(t, folders, [before("UID FETCH", 1, take("INBOX", 3))]);
			const config = { ...(loadConfig(envFor(port)) as AccountConfig), senderScanLimit: limit };
			const r = await withImap(config, (client) =>
				countSenders(client, config, { all: true }, { folder, group: "address" }),
			);
			return [
				r.total_matches,
				r.scanned,
				r.folders_not_scanned,
				r.senders
					.map(({ sender }) => sender[0])
					.sort()
					.join(""),
			];
		};
		assert.deepEqual(await count(3), [3, undefined, undefined, "abd"]);
		assert.deepEqual(await count(2, "INBOX"), [2, undefined, undefined, "ab"]);
		assert.deepEqual(await count(2), [undefined, 2, ["Archive"], "ab"]);
		assert.deepEqual(await count(1, "INBOX"), [undefined, 1, undefined, "b"]);
	});

	for (const [tool, args] of [
		["get_thread", { uid: 1, previews: false }],
		["get_thread", { uid: 1 }],
		["list_emails", { include_text: true }],
	] as const) {
		it(`${tool} with ${JSON.stringify(args)} fails when a folder is made anew meanwhile`, async (t) => {
			const INBOX = [mail("ann", 1), mail("bob", 2)];
			let examined = 0;
			const whole = await call(await connected(t, { INBOX }, [countOf("EXAMINE", () => examined++)]), tool, args);
			assert.equal(whole.error, undefined);
			const mcp = await connected(t, { INBOX }, [before("EXAMINE", examined, rebuild("INBOX"))]);
			assert.match(
				(await call(mcp, tool, args)).error,
				/The folder "INBOX" was rebuilt on the mail server during this call: call again/,
			);
		});
	}

	it("check_account leaves no SMTP connection open when the server doesn't answer QUIT", async (t) => {
		let isOpen = false;
		const server = createServer((socket) => {
			isOpen = true;
			socket.on("error", () => {}).on("close", () => (isOpen = false));
			socket.write("220 hello ESMTP\r\n");
			socket.on("data", (data) => {
				if (/^EHLO/.test(String(data))) socket.write("250 AUTH PLAIN\r\n");
				if (/^AUTH/.test(String(data))) socket.write("235 welcome\r\n");
			});
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
		const { port } = server.address() as AddressInfo;
		const config = loadConfig({ ...envFor(1), ...sendEnv({ port }) }) as AccountConfig;
		assert.deepEqual(await checkSmtp(config, 60_000), { encryption: "none", isLoggedIn: true });
		for (let i = 0; i < 40 && isOpen; i++) await new Promise((resolve) => setTimeout(resolve, 25));
		assert.equal(isOpen, false);
	});
});

/** Makes a plugin that calls `tell` each time that the server gets a command. */
function countOf(command: string, tell: () => void): MockPlugin {
	return (server) => {
		const original = server.getCommandHandler(command) as CommandHandler;
		server.setCommandHandler(command, (...args) => {
			tell();
			return original(...args);
		});
	};
}
