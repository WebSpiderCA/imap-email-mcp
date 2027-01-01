// The mail server's own words in an error when it refuses a command (B101), against a mock server that refuses.

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ImapFlow } from "imapflow";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	isRefusal,
	messageWithoutAdvice,
	nameRefusals,
	refusalWords,
	serverSaid,
	wasRefused,
} from "../src/lib/refusals.ts";
import type { MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import { type LayoutName, LAYOUTS, refuse, startImap, startSmtp } from "./support/mocks.ts";

/** A refusal as imapflow rejects with it. */
const refusal = (responseText?: string, responseStatus: string = "NO"): Error =>
	Object.assign(new Error("Command failed"), { responseStatus, responseText });

/** A client whose commands end as `answers` say, in turn: an error rejects, anything else resolves. */
const clientOf = (...answers: unknown[]): ImapFlow & { exec: (command: string) => Promise<unknown> } => {
	const client = {
		exec: async (): Promise<unknown> => {
			const answer = answers.shift();
			if (answer instanceof Error) throw answer;
			return answer;
		},
		...Object.fromEntries(
			["messageCopy", "messageDelete", "messageFlagsAdd", "messageFlagsRemove", "search"].map((name) => [
				name,
				async (): Promise<boolean> => false,
			]),
		),
	} as unknown as ImapFlow & { exec: (command: string) => Promise<unknown> };
	nameRefusals(client, { user: "me", pass: "pw-Secret" });
	return client;
};

describe("a refused command's error has the mail server's words (B101)", () => {
	// Gmail's words when another program removes an email from the folder during the read.
	const GMAIL = "Some messages could not be FETCHed (Failure)";

	it('a refused read says so, and that reading again works; never "Command failed"', async (t) => {
		let isRefusing = true;
		const imap = await startImap("gmail", [refuse("UID FETCH", () => isRefusing, GMAIL)]);
		t.after(() => imap.close());
		const mcp = await connectMcp(envFor(imap.address().port));
		t.after(() => mcp.close());
		const expected = `Error: The mail server refused to give the emails asked for (the server said "${GMAIL}"). If an email was moved or deleted at that moment, reading again works`;
		assert.equal((await call(mcp, "list_emails")).error, expected);
		assert.equal((await call(mcp, "get_email", { uid: 1 })).error, expected);
		isRefusing = false;
		assert.ok(!(await call(mcp, "list_emails")).error, "reading again works");
	});

	it("a password in the server's words is replaced", async (t) => {
		const env = envFor(0);
		const imap = await startImap("gmail", [refuse("UID FETCH", undefined, `no ${env.IMAP_PASSWORD} here`)]);
		t.after(() => imap.close());
		const mcp = await connectMcp(envFor(imap.address().port));
		t.after(() => mcp.close());
		const { error } = await call(mcp, "list_emails");
		assert.match(error, /the server said "no \[password\] here"/);
	});

	it("a BAD to a read doesn't advise reading again, and another command is named", async () => {
		await assert.rejects(clientOf(refusal("Syntax", "BAD")).exec("UID FETCH"), {
			message: 'The mail server refused to give the emails asked for (the server said "Syntax")',
		});
		await assert.rejects(clientOf(refusal("Not now")).exec("LIST"), {
			message: 'The mail server refused the command LIST (the server said "Not now")',
		});
		await assert.rejects(clientOf(refusal()).exec("LIST"), { message: "The mail server refused the command LIST" });
	});

	it("the words are one line, at most 300 characters, without the password or a double quote", async () => {
		const client = clientOf(refusal('a "b"\r\npw-Secret'), refusal("x".repeat(400)));
		await assert.rejects(client.exec("UID STORE"));
		assert.equal(serverSaid(client, "STORE"), ` (the server said "a 'b' [password]")`);
		await assert.rejects(client.exec("UID STORE"));
		assert.equal(serverSaid(client, "STORE"), ` (the server said "${"x".repeat(300)}...")`);
	});

	it("an earlier refusal's words are never given for a later command that went well, or that gave none", async () => {
		const client = clientOf(refusal("first"), {}, refusal("second"), refusal());
		await assert.rejects(client.exec("UID COPY"));
		assert.equal(serverSaid(client, "COPY"), ' (the server said "first")');
		assert.equal(serverSaid(client, "STORE"), "", "another command's");
		await client.exec("UID COPY");
		assert.equal(serverSaid(client, "COPY"), "");
		await assert.rejects(client.exec("UID COPY"));
		await assert.rejects(client.exec("UID COPY"));
		assert.equal(serverSaid(client, "COPY"), "");
	});

	it("an operation that gives false without a command has no words of an earlier one", async () => {
		const client = clientOf(refusal("another folder's"), refusal());
		await assert.rejects(client.exec("UID STORE"));
		assert.equal(await client.messageFlagsAdd("1", ["\\Answered"], { uid: true }), false);
		assert.equal(serverSaid(client, "STORE"), "");
		assert.equal(wasRefused(client, "STORE"), false);
		await assert.rejects(client.exec("UID STORE"));
		assert.equal(wasRefused(client, "STORE"), true, "also without words");
	});

	it("each error keeps its own words, also as another error's cause; the advice can be left out", async () => {
		const client = clientOf(refusal("first"), refusal("second"));
		const [first, second] = [
			await client.exec("SELECT").catch((err: unknown) => err),
			await client.exec("UID FETCH").catch((err: unknown) => err),
		];
		assert.equal(refusalWords(first), ' (the server said "first")');
		assert.equal(refusalWords(new Error("wrapped", { cause: second })), ' (the server said "second")');
		assert.match((second as Error).message, /reading again works$/);
		assert.equal(
			messageWithoutAdvice(second),
			'The mail server refused to give the emails asked for (the server said "second")',
		);
		assert.equal(messageWithoutAdvice(new Error("other")), "other");
		assert.equal(refusalWords(undefined), "");
	});

	it("a lost connection isn't a refusal, and its error stays as it is", async () => {
		const lost = Object.assign(new Error("Connection not available"), { code: "NoConnection" });
		const client = clientOf(lost);
		await assert.rejects(client.exec("UID STORE"), { message: "Connection not available" });
		assert.equal(serverSaid(client, "STORE"), "");
		assert.equal(isRefusal(lost), false);
		assert.equal(serverSaid({}, "STORE"), "", "a client that was never connected");
	});

	/** Runs `test` against a new mock of a layout. */
	const on = async (
		layout: LayoutName,
		plugins: (string | MockPlugin)[],
		test: (mcp: Client, port: number) => Promise<void>,
		env: Record<string, string> = {},
	): Promise<void> => {
		const imap = await startImap(layout, plugins);
		const { port } = imap.address();
		const mcp = await connectMcp(envFor(port, env));
		try {
			await test(mcp, port);
		} finally {
			await mcp.close();
			await new Promise<void>((resolve) => imap.close(resolve));
		}
	};
	/** Sets \Deleted on an INBOX email, on a connection of its own. */
	const flagDeleted = async (port: number, uid: number): Promise<void> => {
		const client = new ImapFlow({
			host: "127.0.0.1",
			port,
			secure: false,
			auth: { user: "testuser", pass: "testpass" },
			logger: false,
		});
		await client.connect();
		await client.mailboxOpen("INBOX");
		await client.messageFlagsAdd(String(uid), ["\\Deleted"], { uid: true });
		await client.logout();
	};
	const DRAFT = { to: "a@example.com", subject: "s", body: "x" };

	it("a folder whose LIST is refused has the LIST's words", async () => {
		await on("gmail", [refuse("LIST", undefined, "list refused")], async (mcp) => {
			assert.match(
				(await call(mcp, "get_email", { uid: 1 })).error,
				/^Error: Could not open the folder "INBOX": the mail server refused \(the server said "list refused"\)/,
			);
		});
	});

	it("a COPY refused without words doesn't get the MOVE's", async () => {
		const plugins = [refuse("UID MOVE", undefined, "move said"), refuse("UID COPY", undefined, "")];
		await on("gmail", plugins, async (mcp) => {
			const { error } = await call(mcp, "move_email", { uid: 9, target_folder: "Archive" });
			assert.equal(error, 'Error: Server refused to move or copy UID 9 to "Archive"; nothing changed');
		});
	});

	it("an original that is only flagged, since its EXPUNGE was refused, has those words", async () => {
		const plugins = ["UIDPLUS", refuse("UID EXPUNGE", undefined, "cannot expunge")];
		const FLAGGED = '(the server said "cannot expunge") (your mail client will purge it)';
		await on("plain", plugins, async (mcp) => {
			const moved = await call(mcp, "move_email", { uid: 9, target_folder: LAYOUTS.plain.archive });
			assert.equal(moved.source_message, `flagged \\Deleted in the source folder, not removed ${FLAGGED}`);
			const { uid } = await call(mcp, "create_draft", DRAFT);
			const updated = await call(mcp, "update_draft", { uid, body: "y" });
			assert.equal(updated.old_draft, `flagged \\Deleted, not removed ${FLAGGED}`);
		});
	});

	it("an original that had \\Deleted already, with the flag refused, has those words", async () => {
		let isRefusing = false;
		const plugins = ["UIDPLUS", refuse("UID STORE", () => isRefusing, "no store")];
		await on("plain", plugins, async (mcp, port) => {
			await flagDeleted(port, 9);
			isRefusing = true;
			const moved = await call(mcp, "move_email", { uid: 9, target_folder: LAYOUTS.plain.archive });
			assert.equal(
				moved.source_message,
				'flagged \\Deleted in the source folder, not removed (the server said "no store") (your mail client will purge it)',
			);
		});
	});

	it('a refused EXPUNGE whose flags can\'t be read afterwards: said to be flagged or gone, not "refused to flag"', async () => {
		let isExpunged = false;
		const plugins = [
			"UIDPLUS",
			refuse("UID EXPUNGE", () => (isExpunged = true), "cannot expunge"),
			refuse("UID FETCH", () => isExpunged, "cannot fetch"),
		];
		await on("plain", plugins, async (mcp) => {
			const moved = await call(mcp, "move_email", { uid: 9, target_folder: LAYOUTS.plain.archive });
			assert.equal(
				moved.source_message,
				`flagged \\Deleted in the source folder, or gone from there already: that couldn't be checked (the server said "cannot expunge") (your mail client will purge it if it is there)`,
			);
		});
	});

	it("without UIDPLUS nothing was refused, so there are no words", async () => {
		await on("plain", [], async (mcp) => {
			const moved = await call(mcp, "move_email", { uid: 9, target_folder: LAYOUTS.plain.archive });
			assert.equal(
				moved.source_message,
				"flagged \\Deleted in the source folder, not removed (your mail client will purge it)",
			);
		});
	});

	it("update_draft: Drafts that can't be opened again to remove the old draft", async () => {
		let isRefusing = false;
		await on("gmail", [refuse("SELECT", () => isRefusing, "drafts busy")], async (mcp) => {
			const { uid } = await call(mcp, "create_draft", DRAFT);
			isRefusing = true;
			assert.equal(
				(await call(mcp, "update_draft", { uid, body: "y" })).old_draft,
				'still in Drafts: the new version was saved, but Drafts could not be opened read-write to remove the old one (the server said "drafts busy") (do not retry)',
			);
		});
	});

	it("a permanent delete on Gmail: Trash that can't be opened, and an original that can't be removed", async () => {
		const { trash } = LAYOUTS.gmail;
		const env = { ALLOW_PERMANENT_DELETE: "true" };
		const isTrash = (data: string): boolean => /SELECT .*Trash/i.test(data);
		await on(
			"gmail",
			["X-GM-EXT-1", refuse("SELECT", isTrash, "trash busy")],
			async (mcp) => {
				const res = await call(mcp, "delete_email", { uid: 5, permanent: true });
				assert.equal(
					res.source_message,
					`moved to "${trash}" as UID 1, but not removed there (the server said "trash busy") (do not retry)`,
				);
			},
			env,
		);
		await on(
			"gmail",
			["X-GM-EXT-1", refuse("UID MOVE"), refuse("UID STORE", undefined, "no store")],
			async (mcp) => {
				const res = await call(mcp, "delete_email", { uid: 5, permanent: true });
				assert.equal(
					res.source_message,
					`copied to "${trash}", and still in "INBOX" (the server said "no store") (do not retry)`,
				);
			},
			env,
		);
	});

	it("a sent draft whose original can't be read has no advice to read again", async () => {
		let isSent = false;
		const smtp = await startSmtp();
		smtp.server.onData = ((onData) =>
			function (this: unknown, ...args: Parameters<typeof onData>) {
				isSent = true;
				return onData.apply(this as never, args);
			})(smtp.server.onData);
		try {
			await on(
				"gmail",
				[refuse("UID FETCH", () => isSent, "cannot fetch now")],
				async (mcp) => {
					const { uid } = await call(mcp, "create_draft", { reply_to_uid: 1, body: "x", reply_to_latest: false });
					const res = await call(mcp, "send_draft", { uid });
					assert.equal(res.sent, true, res.error);
					assert.equal(
						res.answered,
						'failed: The mail server refused to give the emails asked for (the server said "cannot fetch now")',
					);
				},
				sendEnv(smtp),
			);
		} finally {
			await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
		}
	});
});
