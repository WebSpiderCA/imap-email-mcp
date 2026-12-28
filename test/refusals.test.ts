// The mail server's own words in an error when it refuses a command (B101), against a mock server that refuses.

import type { ImapFlow } from "imapflow";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isRefusal, nameRefusals, serverSaid } from "../src/lib/refusals.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { refuse, startImap } from "./support/mocks.ts";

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
	} as unknown as ImapFlow & { exec: (command: string) => Promise<unknown> };
	nameRefusals(client, { user: "me", pass: "pw-Secret" });
	return client;
};

describe("a refused command's error has the mail server's words (B101)", () => {
	// Gmail's words when another program removes an email from the folder during the read.
	const GMAIL = "Some messages could not be FETCHed (Failure)";

	it('a refused read says so, and that reading again usually works; never "Command failed"', async (t) => {
		let isRefusing = true;
		const imap = await startImap("gmail", [refuse("UID FETCH", () => isRefusing, GMAIL)]);
		t.after(() => imap.close());
		const mcp = await connectMcp(envFor(imap.address().port));
		t.after(() => mcp.close());
		const expected = `Error: The mail server refused to give the emails asked for (it said "${GMAIL}"). An email may have been moved or deleted at that moment; reading again usually works`;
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
		assert.match(error, /it said "no \[password\] here"/);
	});

	it("a BAD to a read doesn't advise reading again, and another command is named", async () => {
		await assert.rejects(clientOf(refusal("Syntax", "BAD")).exec("UID FETCH"), {
			message: 'The mail server refused to give the emails asked for (it said "Syntax")',
		});
		await assert.rejects(clientOf(refusal("Not now")).exec("LIST"), {
			message: 'The mail server refused the command LIST (it said "Not now")',
		});
		await assert.rejects(clientOf(refusal()).exec("LIST"), { message: "The mail server refused the command LIST" });
	});

	it("the words are one line, at most 300 characters, without the password or a double quote", async () => {
		const client = clientOf(refusal('a "b"\r\npw-Secret'), refusal("x".repeat(400)));
		await assert.rejects(client.exec("UID STORE"));
		assert.equal(serverSaid(client, "STORE"), ` (it said "a 'b' [password]")`);
		await assert.rejects(client.exec("UID STORE"));
		assert.equal(serverSaid(client, "STORE"), ` (it said "${"x".repeat(300)}...")`);
	});

	it("an earlier refusal's words are never given for a later command that went well, or that gave none", async () => {
		const client = clientOf(refusal("first"), {}, refusal("second"), refusal());
		await assert.rejects(client.exec("UID COPY"));
		assert.equal(serverSaid(client, "MOVE", "COPY"), ' (it said "first")');
		await client.exec("UID COPY");
		assert.equal(serverSaid(client, "COPY"), "");
		await assert.rejects(client.exec("EXAMINE"));
		assert.equal(serverSaid(client, "SELECT"), ' (it said "second")');
		await assert.rejects(client.exec("SELECT"));
		assert.equal(serverSaid(client, "SELECT"), "");
	});

	it("a lost connection isn't a refusal, and its error stays as it is", async () => {
		const lost = Object.assign(new Error("Connection not available"), { code: "NoConnection" });
		const client = clientOf(lost);
		await assert.rejects(client.exec("UID STORE"), { message: "Connection not available" });
		assert.equal(serverSaid(client, "STORE"), "");
		assert.equal(isRefusal(lost), false);
		assert.equal(serverSaid({}, "STORE"), "", "a client that was never connected");
	});
});
