// What a result says when a draft gets another UID during a call, when an email names thousands of people or files, and
// when the mail server asks to wait, stops answering or is gone: the faults found while the fixes were carried back to 2.x.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ImapFlow } from "imapflow";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, it, mock } from "node:test";

import { recipientsArg } from "../src/lib/recipients.ts";
import { nameRefusals } from "../src/lib/refusals.ts";
import { markAnswered, markAnsweredById } from "../src/lib/send.ts";
import type { CommandHandler, MockImapServer, MockPlugin } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor, sendEnv } from "./support/mcp.ts";
import {
	appendRaw,
	attachmentRoot,
	type CapturingSmtp,
	inspect,
	LAYOUTS,
	mime,
	refuse,
	stall,
	startImap,
	startSmtp,
} from "./support/mocks.ts";

const { archive, drafts } = LAYOUTS.gmail;

/** What a test runs with (withServers). */
type Servers = { mcp: Client; imap: MockImapServer; port: number; smtp: CapturingSmtp };

/** What withServers starts. */
type ServerOptions = {
	layout?: Parameters<typeof startImap>[0];
	plugins?: (string | MockPlugin)[];
	settings?: Record<string, string>;
	onMessage?: () => unknown;
};

/** Runs `test` with a client on a new mock IMAP server, an SMTP server, and `settings`; closes all of them after it. */
async function withServers(
	{ layout = "gmail", plugins = [], settings = {}, onMessage }: ServerOptions,
	test: (servers: Servers) => Promise<unknown>,
): Promise<void> {
	const imap = await startImap(layout, plugins);
	const smtp = await startSmtp({ onMessage: async () => void (await onMessage?.()) });
	const { port } = imap.address() as AddressInfo;
	const mcp = await connectMcp(envFor(port, { ...sendEnv(smtp), ...settings }));
	try {
		await test({ mcp, imap, port, smtp });
	} finally {
		await mcp.close();
		await new Promise<void>((done) => imap.close(done));
		await new Promise<void>((done) => smtp.server.close(done));
	}
}

/** Puts a message in a folder and gives its UID. */
async function put(port: number, folder: string, raw: string, flags: string[] = []): Promise<number> {
	await appendRaw(port, folder, raw, flags);
	return (await inspect(port, folder)).at(-1)!.uid;
}

/** The first message of Drafts gets UID 50 in a new UIDVALIDITY, as after a folder is rebuilt. */
function renumber(imap: MockImapServer): void {
	const box = imap.getMailbox(drafts) as { uidvalidity: number; uidnext: number; messages: { uid: number }[] };
	box.uidvalidity += 1000;
	box.messages[0]!.uid = 50;
	box.uidnext = 51;
}

const NEW_DRAFT = { to: "a@example.com", subject: "plan", body: "x" };

describe("a draft that gets another UID while a call works on it", () => {
	it("can't be changed under the new UID while it is sent", async () => {
		let meanwhile: { error?: string } | undefined;
		let onMessage: () => Promise<void> = () => Promise.resolve();
		await withServers({ onMessage: () => onMessage() }, async ({ mcp, imap, smtp }) => {
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			onMessage = async () => {
				renumber(imap);
				meanwhile = await call(mcp, "update_draft", { uid: 50, body: "y" });
			};
			const res = await call(mcp, "send_draft", { uid });
			assert.equal(res.sent, true, res.error);
			assert.equal(
				meanwhile?.error,
				"Error: Draft UID 50 is already being sent by another send_draft call; not changing it",
			);
			assert.equal(smtp.received.length, 1);
		});
	});

	it("can't be sent under the new UID while it is replaced", async () => {
		let meanwhile: { error?: string } | undefined;
		const state: { during?: (() => Promise<void>) | undefined } = {};
		const onAppend: MockPlugin = (server) => {
			const append = server.getCommandHandler("APPEND") as CommandHandler;
			server.setCommandHandler("APPEND", (connection, parsed, data, callback) => {
				const go = (): unknown => append(connection, parsed, data, callback);
				const { during } = state;
				state.during = undefined;
				return during ? void during().then(go) : go();
			});
		};
		await withServers({ plugins: [onAppend] }, async ({ mcp, imap, smtp }) => {
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			state.during = async () => {
				renumber(imap);
				meanwhile = await call(mcp, "send_draft", { uid: 50 });
			};
			const res = await call(mcp, "update_draft", { uid, body: "y" });
			assert.equal(res.updated, true, res.error);
			assert.match(
				meanwhile?.error ?? "",
				/^Error: Draft UID 50 is being replaced by another update_draft call; nothing was sent/,
			);
			assert.equal(smtp.received.length, 0);
			assert.equal((await call(mcp, "send_draft", { uid: res.new_uid })).sent, true, "its claims are released");
		});
	});
});

describe("an email with thousands of people or files", () => {
	const MANY = Array.from({ length: 3000 }, (_, i) => `person${i}@example.com`);

	it("the results of a draft and a send say how many more there are, and leave no one out of the draft", async () => {
		await withServers({}, async ({ mcp, port, smtp }) => {
			const uid = await put(
				port,
				drafts,
				`From: me@example.com\r\nTo: ${MANY.join(",\r\n ")}\r\nSubject: many\r\n\r\nx\r\n`,
				["\\Draft"],
			);
			const res = await call(mcp, "update_draft", { uid, subject: "many 2" });
			assert.match(res.to ?? "", /^person0@example\.com, .* \+2900$/, res.error);
			const saved = (await inspect(port, drafts)).find((m) => m.uid === res.new_uid);
			assert.equal([saved?.parsed.to ?? []].flat().flatMap((list) => list.value).length, MANY.length);
			const sent = await call(mcp, "send_draft", { uid: res.new_uid });
			assert.deepEqual([sent.accepted.length, sent.accepted_not_listed, sent.rejected], [100, 2900, []], sent.error);
			assert.equal((smtp.received[0]?.envelope.rcptTo || []).length, MANY.length);
			assert.ok(JSON.stringify([res, sent]).length < 12_000);
			const few = await call(mcp, "send_email", NEW_DRAFT);
			assert.deepEqual(few.accepted, ["a@example.com"]);
			assert.ok(!("accepted_not_listed" in few));
		});
	});

	it("a sender's very long file name is shortened in every result, and the end that says its type stays", async () => {
		const { dir } = attachmentRoot();
		await withServers({ settings: { ATTACHMENT_DIR: dir } }, async ({ mcp, port }) => {
			const name = `${"n".repeat(3000)}.pdf`;
			const part = `Content-Type: application/pdf; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\n\r\nPDF`;
			const raw = (count: number): string =>
				"From: Ann <ann@example.com>\r\nTo: me@example.com\r\nSubject: files\r\n" +
				mime("mixed", ["Content-Type: text/plain\r\n\r\nsee", ...Array.from({ length: count }, () => part)]);
			const uid = await put(port, drafts, raw(120), ["\\Draft"]);
			const res = await call(mcp, "update_draft", { uid, subject: "s" });
			assert.deepEqual([res.kept_attachments?.length, res.kept_attachments_not_listed], [100, 20], res.error);
			assert.match(res.kept_attachments?.[0]?.filename ?? "", /^n+…n+\.pdf$/);
			assert.equal(
				(await inspect(port, drafts)).at(-1)!.parsed.attachments.length,
				120,
				"all of them are in the draft",
			);
			const from = await put(port, archive, raw(2));
			const [saved] = await call(mcp, "download_attachment", { uid: from, folder: archive, index: 0 });
			assert.match(saved?.filename ?? "", /^n+…n+\.pdf$/);
			const forward = await call(mcp, "create_draft", {
				forward_uid: from,
				forward_folder: archive,
				to: "b@example.com",
			});
			assert.deepEqual(
				forward.forwarded_attachments?.map((a) => a.filename),
				[saved?.filename, saved?.filename],
				forward.error,
			);
			assert.ok(JSON.stringify([res, saved, forward]).length < 60_000);
		});
	});

	it("a reply to a very long subject: the result shows its start", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const uid = await put(port, archive, `From: ann@example.com\r\nSubject: ${"long ".repeat(2000)}\r\n\r\nx\r\n`);
			const res = await call(mcp, "create_draft", { reply_to_uid: uid, reply_to_folder: archive, body: "b" });
			assert.match(res.subject ?? "", /^Re: long .*…$/, res.error);
			assert.ok(res.subject.length <= 2001);
		});
	});

	it("download_attachment on an email with thousands of files answers in 201 lines", async () => {
		const { dir } = attachmentRoot();
		const part = {
			type: "application/pdf",
			encoding: "7bit",
			size: 3,
			disposition: "attachment",
			dispositionParameters: { filename: "a.pdf" },
		};
		const { fetchOne } = ImapFlow.prototype;
		const patch = mock.method(
			ImapFlow.prototype,
			"fetchOne",
			function (this: ImapFlow, ...args: Parameters<typeof fetchOne>) {
				const [, query] = args;
				if (!query.bodyStructure) return fetchOne.apply(this, args);
				const childNodes = Array.from({ length: 5000 }, (_, i) => ({ ...part, part: `${i + 1}` }));
				const row = { uid: 1, bodyStructure: { type: "multipart/mixed", childNodes } };
				return Promise.resolve(row) as unknown as ReturnType<typeof fetchOne>;
			},
		);
		try {
			await withServers({ settings: { ATTACHMENT_DIR: dir, MAX_RECEIVED_BYTES: "1" } }, async ({ mcp }) => {
				const res = await call(mcp, "download_attachment", { uid: 1 });
				assert.equal(res.length, 201);
				assert.match(res.at(-1)?.failed ?? "", /^not attempted: 4800 more; at most 100 are tried per call/);
			});
		} finally {
			patch.mock.restore();
		}
	});

	it("download_attachment on an email with thousands of files answers in 201 lines too when received/ is gone", async () => {
		const { dir } = attachmentRoot();
		const part = {
			type: "application/pdf",
			encoding: "7bit",
			size: 3,
			disposition: "attachment",
			dispositionParameters: { filename: "a.pdf" },
		};
		const { fetchOne } = ImapFlow.prototype;
		let gone = (): void => {};
		const patch = mock.method(
			ImapFlow.prototype,
			"fetchOne",
			function (this: ImapFlow, ...args: Parameters<typeof fetchOne>) {
				const [, query] = args;
				if (!query.bodyStructure) return fetchOne.apply(this, args);
				gone();
				const childNodes = Array.from({ length: 5000 }, (_, i) => ({ ...part, part: `${i + 1}` }));
				const row = { uid: 1, bodyStructure: { type: "multipart/mixed", childNodes } };
				return Promise.resolve(row) as unknown as ReturnType<typeof fetchOne>;
			},
		);
		try {
			await withServers({ settings: { ATTACHMENT_DIR: dir, MAX_RECEIVED_BYTES: "1" } }, async ({ mcp }) => {
				gone = () => rmSync(join(dir, "received"), { recursive: true });
				const res = await call(mcp, "download_attachment", { uid: 1 });
				assert.equal(res.length, 201);
				assert.match(res.at(-1)?.failed ?? "", /^not attempted: 4800 more; /);
				assert.equal(res.at(-1)?.failed ?? "", `not attempted: 4800 more; ${res[0]?.failed}`);
			});
		} finally {
			patch.mock.restore();
		}
	});
});

it("two servers in one process that save into one received/ at once stay under MAX_RECEIVED_BYTES together", async () => {
	const { base, dir } = attachmentRoot();
	mkdirSync(join(dir, "received"), { recursive: true });
	const settings = { ATTACHMENT_DIR: dir, MAX_RECEIVED_BYTES: "15" };
	await withServers({ settings }, async ({ mcp, port }) => {
		const second = await connectMcp(envFor(port, settings));
		try {
			const body = mime("mixed", [
				"Content-Type: text/plain\r\n\r\nsee",
				'Content-Type: application/octet-stream; name="b.bin"\r\nContent-Disposition: attachment; filename="b.bin"\r\n\r\n0123456789',
			]);
			const uid = await put(port, archive, `From: ann@example.com\r\nSubject: file\r\n${body}`);
			const args = { uid, folder: archive };
			const saves = await Promise.all([mcp, second].map((client) => call(client, "download_attachment", args)));
			const [one, two] = saves.map(([save]) => save);
			assert.deepEqual([one, two].map((r) => r?.saved_as).filter(Boolean), ["received/b.bin"]);
			assert.match(one?.refused ?? two?.refused ?? "", /MAX_RECEIVED_BYTES/);
			const held = readdirSync(join(dir, "received")).map((name) => statSync(join(dir, "received", name)).size);
			assert.deepEqual(held, [10]);
		} finally {
			await second.close();
		}
	});
	rmSync(base, { recursive: true, force: true });
});

describe("update_draft on a draft without a sender", () => {
	it("says that it has one now", async () => {
		await withServers({}, async ({ mcp, port }) => {
			for (const from of ["", "From: Nobody\r\n"]) {
				const uid = await put(port, drafts, `${from}To: a@example.com\r\nSubject: s\r\n\r\nx\r\n`, ["\\Draft"]);
				const res = await call(mcp, "update_draft", { uid, subject: "t" });
				assert.deepEqual(res.from_changed, { from: null, to: "me@example.com" }, res.error);
			}
		});
	});
});

describe("send_draft when something goes wrong around the send", () => {
	it("answers soon after the send when the IMAP server falls silent, and the draft is not sent again", async () => {
		const state = { stalled: false };
		const settings = { IMAP_CONNECTION_TIMEOUT: "400" };
		const onMessage = () => (state.stalled = true);
		await withServers({ plugins: [stall(["APPEND"], state)], settings, onMessage }, async ({ mcp, smtp }) => {
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			const start = Date.now();
			// IMAP_SOCKET_TIMEOUT is 5 minutes here.
			const res = await call(mcp, "send_draft", { uid });
			assert.ok(Date.now() - start < 8000, `answered after ${Date.now() - start} ms`);
			assert.deepEqual([res.sent, res.partial], [true, true], res.error);
			assert.match(res.sent_copy, /did not answer in time .*so the copy may or may not be in Sent$/);
			state.stalled = false;
			assert.match((await call(mcp, "send_draft", { uid })).error ?? "", /was already sent by this server/);
			assert.equal(smtp.received.length, 1);
		});
	});

	it("a new draft whose header would be over 1 MiB is refused, and nothing is saved", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const subject = "x".repeat(1_200_000);
			const text =
				/^Error: The draft's subject and addresses are too long for an email \(.+\), so nothing was saved or changed$/;
			assert.match((await call(mcp, "create_draft", { ...NEW_DRAFT, subject })).error ?? "", text);
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			assert.match((await call(mcp, "update_draft", { uid, subject })).error ?? "", text);
			assert.deepEqual(
				(await inspect(port, drafts)).map((m) => m.uid),
				[uid],
			);
		});
	});

	it("a draft with over 1 MiB of headers: the error says what still works", async () => {
		await withServers({}, async ({ mcp, port, smtp }) => {
			const raw = `From: me@example.com\r\nTo: a@example.com\r\nX-Long: ${"x ".repeat(600_000)}\r\nSubject: s\r\n\r\nx\r\n`;
			await appendRaw(port, drafts, raw, ["\\Draft"]);
			const uid = (await call(mcp, "list_drafts")).messages[0]?.uid;
			assert.match(
				(await call(mcp, "send_draft", { uid })).error ?? "",
				/^Error: This email has too many parts, or too long a header, to be read/,
			);
			assert.equal(smtp.received.length, 0);
		});
	});

	it("the original's \\Answered flag: a value that can't be made text is a failure in the result", async () => {
		const odd: unknown = Object.create(null);
		const rejecting = (): Promise<never> => Promise.reject(odd);
		const client = { mailboxOpen: rejecting, search: rejecting, messageFlagsAdd: rejecting } as unknown as ImapFlow;
		const failed = "failed: an error without a readable message";
		assert.equal(await markAnswered(client, { folder: "INBOX", uid: 1, uidValidity: 1n }), failed);
		const parsed = {
			headers: new Map([["in-reply-to", "<a@example.com>"]]),
			headerLines: [],
			inReplyTo: "<a@example.com>",
		};
		assert.equal(await markAnsweredById(client, parsed as unknown as Parameters<typeof markAnsweredById>[1]), failed);
	});
});

describe("a mail server that asks to wait", () => {
	const THROTTLED = "Request is throttled. Suggested Backoff Time: 60000 milliseconds";
	/** A client whose next command the server throttles, as imapflow gives it. */
	const throttled = (): { exec: (command: string) => Promise<unknown> } => {
		const error = Object.assign(new Error("Command failed"), {
			code: "ETHROTTLE",
			responseStatus: "BAD",
			responseText: `${THROTTLED} pw-Secret`,
		});
		const operations = ["messageCopy", "messageDelete", "messageFlagsAdd", "messageFlagsRemove", "search"];
		const refusing = operations.map((name) => [name, (): Promise<boolean> => Promise.resolve(false)]);
		const client = { exec: (): Promise<unknown> => Promise.reject(error), ...Object.fromEntries(refusing) };
		nameRefusals(client as unknown as ImapFlow, { user: "me", pass: "pw-Secret" });
		return client;
	};

	it("the error says so, for a read and any other command, without the password", async () => {
		for (const command of ["UID FETCH", "SELECT", "APPEND"]) {
			await assert.rejects(throttled().exec(command), {
				message: `The mail server asks to wait before the next command (the server said "${THROTTLED} [password]"): try again in a few minutes`,
			});
		}
	});

	/** A plugin whose server answers `command` as Microsoft 365 does an account that sends commands too fast. */
	const busy =
		(command: string, pause: number = 1): MockPlugin =>
		(server) => {
			server.setCommandHandler(command, (connection, parsed, data, callback) => {
				const value = `Request is throttled. Suggested Backoff Time: ${pause} milliseconds`;
				connection.send(
					{ tag: parsed.tag, command: "BAD", attributes: [{ type: "TEXT", value }] },
					"BUSY",
					parsed,
					data,
				);
				callback();
			});
		};
	const SAID = '(the server said "Request is throttled. Suggested Backoff Time: 1 milliseconds")';
	const ASKS = `The mail server asks to wait before the next command ${SAID}`;

	it("mark_email says that the server asks to wait, also when it refused something else before", async () => {
		/** A plugin whose server refuses the first STORE with words, and asks to wait at the next. */
		const refusedThenBusy: MockPlugin = (server) => {
			busy("UID STORE")(server);
			const wait = server.getCommandHandler("UID STORE") as CommandHandler;
			let calls = 0;
			server.setCommandHandler("UID STORE", (connection, parsed, data, callback) => {
				if (calls++ % 2) return wait(connection, parsed, data, callback);
				connection.send(
					{ tag: parsed.tag, command: "NO", attributes: [{ type: "TEXT", value: "not allowed" }] },
					"REFUSE",
					parsed,
					data,
				);
				callback();
			});
		};
		await withServers({ plugins: [refusedThenBusy] }, async ({ mcp }) => {
			const asks = `${ASKS}: try again in a few minutes`;
			// Both changes of one email, then the only change of two.
			const one = await call(mcp, "mark_email", { uid: 1, seen: true, flagged: false });
			assert.deepEqual([one.not_updated, one.reason], [[1], asks], one.error);
			const both = await call(mcp, "mark_email", { uids: [1, 2], seen: true, flagged: false });
			assert.deepEqual([both.not_updated, both.not_attempted, both.reason], [[1], [2], asks], both.error);
			const many = await call(mcp, "mark_email", { uids: [1, 2, 3], seen: true });
			assert.deepEqual([many.not_updated, many.not_attempted, many.reason], [[1, 2], [3], asks], many.error);
		});
	});

	it("a change that imapflow gives as refused: nothing was changed, and the result says to try again", async () => {
		await withServers({ plugins: [busy("UID STORE")] }, async ({ mcp, port }) => {
			const res = await call(mcp, "mark_email", { uid: 1, seen: true, flagged: false });
			assert.deepEqual([res.not_updated, res.reason], [[1], `${ASKS}: try again in a few minutes`], res.error);
			const list = await call(mcp, "mark_email", { uids: [1, 2, 3], seen: true });
			assert.deepEqual(
				[list.updated, list.not_updated, list.not_attempted, list.reason],
				[[], [1], [2, 3], res.reason],
				list.error,
			);
			assert.deepEqual((await inspect(port, "INBOX"))[0]?.flags, []);
		});
		for (const [layout, command] of [
			["gmail", "UID MOVE"],
			["plain", "UID COPY"],
		] as const) {
			const { archive: target } = LAYOUTS[layout];
			await withServers({ layout, plugins: [busy(command)] }, async ({ mcp, port }) => {
				const was = (await inspect(port, "INBOX")).length;
				const { error } = await call(mcp, "move_email", { uid: 1, target_folder: target });
				assert.equal(error, `Error: ${ASKS}, so UID 1 was not moved: try again in a few minutes`);
				const list = await call(mcp, "move_email", { uids: [1, 2], target_folder: target });
				assert.deepEqual(
					[list.moved, list.failed, list.not_attempted],
					[[], { 1: error?.slice("Error: ".length) }, [2]],
					list.error,
				);
				assert.equal((await inspect(port, "INBOX")).length, was);
				assert.equal((await inspect(port, target)).length, 0);
			});
		}
	});

	it("a search", async () => {
		await withServers({ plugins: [busy("UID SEARCH")] }, async ({ mcp }) => {
			const { error } = await call(mcp, "search_emails", { text: "x" });
			assert.equal(error, `Error: ${ASKS}: try again in a few minutes`);
		});
	});

	it("after a send there is no advice to try again, which could send it twice, and the answer comes soon", async () => {
		const settings = { IMAP_CONNECTION_TIMEOUT: "1000" };
		for (const command of ["UID STORE", "APPEND"]) {
			await withServers(
				{ plugins: [busy(command, 60_000)], settings: { ...settings, SMTP_SAVE_SENT: "true" } },
				async ({ mcp }) => {
					const start = performance.now();
					const res = await call(mcp, "send_email", { to: "ann@x.com", body: "b", reply_to_uid: 1 });
					assert.equal(res.sent, true, res.error);
					assert.ok(performance.now() - start < 8000, "soon");
					assert.match(JSON.stringify(res), /The mail server asks to wait before the next command/);
					assert.ok(!JSON.stringify(res).includes("try again"), JSON.stringify(res));
				},
			);
		}
	});

	it("a sent draft that could not be removed: the answer comes soon", async () => {
		const settings = { IMAP_CONNECTION_TIMEOUT: "1000" };
		await withServers({ plugins: [busy("UID EXPUNGE", 60_000)], settings }, async ({ mcp }) => {
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			const start = performance.now();
			const res = await call(mcp, "send_draft", { uid });
			assert.equal(res.sent, true, res.error);
			assert.ok(performance.now() - start < 8000, "soon");
			assert.match(
				res.draft,
				/^flagged \\Deleted, not removed \(the server asked to wait, and said "Request is throttled/,
			);
		});
	});

	it("a login", async () => {
		const imap = await startImap("gmail", [busy("LOGIN"), busy("AUTHENTICATE PLAIN")]);
		const mcp = await connectMcp(envFor((imap.address() as AddressInfo).port));
		try {
			assert.equal(
				(await call(mcp, "list_folders")).error,
				`Error: The mail server asks to wait before the next login ${SAID}: try again in a few minutes`,
			);
		} finally {
			await mcp.close();
			await new Promise<void>((done) => imap.close(done));
		}
	});

	it("a copy, or a new version, that is made before the server asks: the old one is not said to be refused", async () => {
		const LEFT = `the server asked to wait and did not flag`;
		await withServers({ layout: "plain", plugins: [busy("UID STORE")] }, async ({ mcp }) => {
			const res = await call(mcp, "move_email", { uid: 1, target_folder: LAYOUTS.plain.archive });
			assert.equal(res.partial, true, res.error);
			assert.equal(
				res.source_message,
				`still in the source folder: copied, but ${LEFT} the original as deleted ${SAID} (do not retry)`,
			);
		});
		await withServers({ plugins: [busy("UID STORE")] }, async ({ mcp }) => {
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			const res = await call(mcp, "update_draft", { uid, body: "y" });
			assert.equal(
				res.old_draft,
				`still in Drafts: the new version was saved, but ${LEFT} the old one ${SAID} (do not retry)`,
				res.error,
			);
			const sent = await call(mcp, "send_draft", { uid: res.new_uid });
			assert.deepEqual([sent.sent, sent.partial], [true, true], sent.error);
			assert.ok(
				sent.draft.startsWith(`not removed: ${LEFT} it as deleted ${SAID} (do not retry: it was sent;`),
				sent.draft,
			);
		});
	});

	it("many moves on a server without MOVE: once it asks to wait, no other email is copied", async () => {
		const { archive: target } = LAYOUTS.plain;
		for (const [plugins, left] of [
			[[busy("UID STORE")], true],
			[["UIDPLUS", busy("UID EXPUNGE")], false],
		] as [(string | MockPlugin)[], boolean][]) {
			await withServers({ layout: "plain", plugins }, async ({ mcp, port }) => {
				const res = await call(mcp, "move_email", { uids: [1, 2, 3], target_folder: target });
				assert.deepEqual(
					[res.moved, res.partial_uids, res.not_attempted],
					[left ? [] : [1], left ? [1] : undefined, [2, 3]],
					res.error,
				);
				const said = (res.source_message as unknown as Record<number, string>)[1] ?? "";
				assert.match(said, /Request is throttled.*; try the ones in not_attempted again in a few minutes$/);
				assert.equal((await inspect(port, target)).length, 1);
			});
		}
	});

	it("a login after a send: no advice to try again", async () => {
		let logins = 0;
		/** A plugin whose server lets the first login in, and asks to wait before any other. */
		const busyLater: MockPlugin = (server) => {
			for (const command of ["LOGIN", "AUTHENTICATE PLAIN"]) {
				const original = server.getCommandHandler(command) as CommandHandler;
				busy(command)(server);
				const refuse = server.getCommandHandler(command) as CommandHandler;
				server.setCommandHandler(command, (...args) => (logins++ ? refuse : original)(...args));
			}
		};
		await withServers({ plugins: [busyLater], settings: { SMTP_SAVE_SENT: "true" } }, async ({ mcp, smtp }) => {
			const res = await call(mcp, "send_email", { to: "ann@x.com", body: "b", reply_to_uid: 1 });
			assert.equal(res.sent, true, res.error);
			assert.equal(smtp.received.length, 1);
			assert.equal(res.sent_copy, `failed: The mail server asks to wait before the next login ${SAID}`);
			assert.ok(!JSON.stringify(res).includes("try again"), JSON.stringify(res));
		});
	});

	it("a folder that could not be opened for it is not said to be refused, nor its name wrong", async () => {
		const { mailboxOpen } = ImapFlow.prototype;
		const patch = mock.method(
			ImapFlow.prototype,
			"mailboxOpen",
			function (this: ImapFlow, ...args: Parameters<typeof mailboxOpen>) {
				if (args[0] !== archive) return mailboxOpen.apply(this, args);
				return Promise.reject(Object.assign(new Error("asks to wait"), { code: "ETHROTTLE", responseStatus: "BAD" }));
			},
		);
		try {
			await withServers({}, async ({ mcp }) => {
				assert.equal((await call(mcp, "list_emails", { folder: archive })).error, "Error: asks to wait");
			});
		} finally {
			patch.mock.restore();
		}
	});
});

describe("a connection lost once a copy was made", () => {
	/** A plugin whose server does what `command` asks and closes the connection in place of its answer. */
	const doThenDrop =
		(command: string): MockPlugin =>
		(server) => {
			const original = server.getCommandHandler(command) as CommandHandler;
			server.setCommandHandler(command, (connection, parsed, data, callback) => {
				connection.send = () => connection.socket.destroy();
				return original(connection, parsed, data, callback);
			});
		};
	const MAY_BE_LEFT =
		"may still be in the source folder: copied, but the connection was lost while the original was being removed (do not retry)";
	const { archive: target, trash } = LAYOUTS.plain;

	for (const [what, plugins, isGone] of [
		["expunged", ["UIDPLUS", doThenDrop("UID EXPUNGE")], true],
		["flagged, with UIDPLUS", ["UIDPLUS", doThenDrop("UID STORE")], false],
		["flagged, without UIDPLUS", [doThenDrop("UID STORE")], false],
	] as [string, (string | MockPlugin)[], boolean][]) {
		it(`as the original is ${what}: partial, never "the server refused"`, async () => {
			for (const isList of [false, true]) {
				for (const isMove of [true, false]) {
					const imap = await startImap("plain", plugins);
					const { port } = imap.address() as AddressInfo;
					const mcp = await connectMcp(envFor(port));
					try {
						const uids = isList ? { uids: [5, 7] } : { uid: 5 };
						const res = isMove
							? await call(mcp, "move_email", { ...uids, target_folder: target })
							: await call(mcp, "delete_email", uids);
						const shown = res as unknown as Record<string, unknown> & { error?: string };
						assert.equal(shown.partial, true, shown.error);
						const said = shown.source_message;
						assert.equal(isList ? (said as Record<number, string>)[5] : said, MAY_BE_LEFT);
						if (isList) {
							assert.deepEqual(
								[shown.moved, shown.partial_uids, shown.not_attempted, shown.failed],
								[[], [5], [7], undefined],
							);
						} else assert.equal(shown.moved ?? shown.deleted, false);
						const copies = await inspect(port, isMove ? target : trash);
						assert.deepEqual(
							copies.map((m) => m.parsed.subject),
							["Message 5"],
							"one copy",
						);
						assert.equal(!(await inspect(port, "INBOX")).some((m) => m.uid === 5), isGone);
					} finally {
						await mcp.close();
						await new Promise<void>((done) => imap.close(done));
					}
				}
			}
		});
	}

	it("a sent draft that was being removed: it may still be there, and it is not sent again", async () => {
		await withServers({ plugins: [doThenDrop("UID EXPUNGE")] }, async ({ mcp, port, smtp }) => {
			const { uid } = await call(mcp, "create_draft", NEW_DRAFT);
			const res = await call(mcp, "send_draft", { uid });
			assert.deepEqual([res.sent, res.partial], [true, true], res.error);
			assert.match(
				res.draft,
				/^may still be in Drafts: the connection was lost while it was being removed \(do not retry: it was sent; /,
			);
			assert.deepEqual(await inspect(port, drafts), [], "the server had removed it");
			assert.equal(smtp.received.length, 1);
		});
	});
});

describe("recipients: what an address and a name are", () => {
	it("not an address: no domain, white space inside, a group without a name, a quote that isn't a part of a name", () => {
		for (const to of [
			"ann@x.com, Bob <bob>",
			"Ann <ann@x.com> Bob <bob>",
			"Ann <ann@x.com> <bob>, cat@x.com",
			'team: Ann <ann@x.com> "Bob" <bob>;',
			"Ann <ann@x.com> <bob",
			"Ann <@a.com,@b.com:ann@x.com> <bob>",
			"Ann <ann@x.com> (see <bob>",
			"Ann <ann@x.com> (oops, <bob>",
			"ann@x.com (oops: <bob>",
			"Ann < @a.com,@b.com:ann@x.com> <bob>",
			"ann @ x.com bob @ y.com",
			"ann@[x y]",
			"'ann@x.com'",
			":;",
			'"":;',
			'5 " <ann@x.com>, 6" <bob@x.com>',
			'Ann "bob@x.com" cat@x.com',
		]) {
			assert.throws(
				() => recipientsArg({ to }, "to"),
				/can't be read as a recipient, so nothing was saved or sent/,
				to,
			);
		}
	});

	it("a quoted string inside a name, and single quotes in an address", async () => {
		await withServers({}, async ({ mcp, smtp }) => {
			const to = `Ann "boss@x.com" <ann@x.com>, John "j@x.com" Van Doe <john@x.com>, 'cat'@x.com, dan @ x.com`;
			const res = await call(mcp, "send_email", { to, subject: "names", body: "b" });
			assert.deepEqual(res.accepted, ["ann@x.com", "john@x.com", "'cat'@x.com", "dan@x.com"], res.error);
			assert.equal(smtp.received.length, 1);
		});
	});

	it("a group that names no one is shown and kept next to addresses", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const to = "undisclosed-recipients:;, ann@x.com";
			const made = await call(mcp, "create_draft", { to, subject: "mixed", body: "b" });
			assert.equal(made.to, to, made.error);
			const raw = "To: undisclosed-recipients:;\r\nCc: ann@x.com\r\nSubject: g\r\n\r\nx\r\n";
			const uid = await put(port, drafts, raw, ["\\Draft"]);
			const res = await call(mcp, "update_draft", { uid, body: "y" });
			assert.deepEqual([res.to, res.cc], ["undisclosed-recipients:;", "ann@x.com"], res.error);
			const saved = (await inspect(port, drafts)).find((m) => m.uid === res.new_uid)?.raw ?? "";
			assert.match(saved, /^To: "?undisclosed-recipients"?:;\r?$/m);
		});
	});
});

describe("an answer that comes before the client gives up (B111)", () => {
	const HOUR = "Request is throttled. Suggested Backoff Time: 3600000 milliseconds";

	it("a tool that changes email waits 5 s at most, however long the server asks for", async () => {
		await withServers({ layout: "plain", plugins: [refuse("UID STORE", () => true, HOUR)] }, async ({ mcp, port }) => {
			const args = { uid: 5, target_folder: LAYOUTS.plain.archive };
			const before = (await inspect(port, LAYOUTS.plain.archive)).length;
			const reply = await mcp.callTool({ name: "move_email", arguments: args }, undefined, { timeout: 20_000 });
			const { text } = (reply.content as { text: string }[])[0]!;
			const res = JSON.parse(text) as { moved: boolean; partial?: boolean; source_message?: string };
			assert.deepEqual([res.moved, res.partial], [false, true], text);
			assert.match(res.source_message ?? "", /asked to wait.*do not retry/);
			assert.equal((await inspect(port, LAYOUTS.plain.archive)).length, before + 1);
		});
	});

	it("a login and the tries of a FETCH together wait 5 s at most too", async () => {
		const args = { reply_to_uid: 5, body: "b" };
		await Promise.all(
			["LOGIN", "UID FETCH"].map((command) =>
				withServers({ layout: "plain", plugins: [refuse(command, () => true, HOUR)] }, async ({ mcp }) => {
					const at = Date.now();
					const { error } = await call(mcp, "create_draft", args);
					assert.match(error ?? "", /asks to wait/, command);
					assert.ok(Date.now() - at < 9000, `${command}: ${Date.now() - at} ms`);
				}),
			),
		);
	});

	it("create_draft does too", async () => {
		await withServers({ layout: "plain", plugins: [refuse("APPEND", () => true, HOUR)] }, async ({ mcp }) => {
			const reply = await mcp.callTool({ name: "create_draft", arguments: NEW_DRAFT }, undefined, { timeout: 20_000 });
			assert.match((reply.content as { text: string }[])[0]!.text, /asks to wait/);
		});
	});
});

describe("a reply to an email whose recipients are written wrong (B112)", () => {
	/** An original with these headers. */
	const original = (headers: string[]): string =>
		`${headers.join("\r\n")}\r\nSubject: q\r\nMessage-ID: <q@example.com>\r\n\r\nhi\r\n`;
	const FROM = "From: Zoe <zoe@example.com>";

	it("is refused when it would leave someone out, and says whom", async () => {
		await withServers({}, async ({ mcp, port, smtp }) => {
			for (const [headers, header, field] of [
				[[FROM, "To: Ann <ann@example.com> Bob <bob@example.com>"], "To", "to"],
				[[FROM, "To: ann@example.com bob@example.com"], "To", "to"],
				[[FROM, "Cc: Ann <ann@example.com> Bob <bob@example.com>"], "Cc", "cc"],
				[[FROM, "To: Ann <ann@example.com> bob@example.com"], "To", "to"],
				[[FROM, "To: Eve, Ann <ann@example.com> Bob <bob@example.com>"], "To", "to"],
				[[FROM, "To: ann@example.com Bob <bob@example.com>"], "To", "to"],
				[[FROM, "To: Ann <ann@example.com>; Bob <bob@example.com>"], "To", "to"],
				[[FROM, "To: ann@example.com, bob@example.com;"], "To", "to"],
				[[FROM, 'To: 5" pipes <ann@example.com>, bob@example.com, 6" pipes <cat@example.com>'], "To", "to"],
			] as const) {
				const uid = await put(port, "INBOX", original([...headers]));
				const args = { reply_to_uid: uid, reply_all: true, reply_to_latest: false, body: "b" };
				for (const tool of ["send_email", "create_draft"] as const) {
					const { error } = await call(mcp, tool, args);
					assert.match(
						error ?? "",
						new RegExp(`original's ${header} has .*leave out "(ann|bob)@example.com".*give ${field} `),
					);
				}
				// The user's own list takes its place, and a reply to the sender alone needs none of them.
				const own = await call(mcp, "send_email", { ...args, [field]: "ann@example.com, bob@example.com" });
				assert.ok(own.accepted?.includes("bob@example.com"), own.error);
				const alone = await call(mcp, "send_email", { ...args, reply_all: false });
				assert.deepEqual(alone.accepted, ["zoe@example.com"], alone.error);
			}
			assert.equal(smtp.received.length, 18);
		});
	});

	it("isn't refused when the call names that person in another field", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const uid = await put(port, "INBOX", original([FROM, "To: Ann <ann@example.com> Bob <bob@example.com>"]));
			const args = { reply_to_uid: uid, reply_all: true, reply_to_latest: false, body: "b" };
			const res = await call(mcp, "send_email", { ...args, cc: "Bob@Example.com" });
			assert.deepEqual(res.accepted, ["zoe@example.com", "ann@example.com", "Bob@example.com"], res.error);
			const both = ["To: Ann <ann@example.com> Bob <bob@example.com>", "Cc: bob@example.com"];
			const inCc = await call(mcp, "send_email", {
				...args,
				reply_to_uid: await put(port, "INBOX", original([FROM, ...both])),
			});
			assert.deepEqual(inCc.accepted, ["zoe@example.com", "ann@example.com", "bob@example.com"], inCc.error);
		});
	});

	it("thousands of names and addresses in one header don't hold up the server", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const to = Array.from({ length: 10_000 }, (_, i) => `a${i}@example.com, Name${i},${i % 20 ? "" : "\r\n"}`).join(
				" ",
			);
			const uid = await put(port, "INBOX", original([FROM, `To: ${to}`]));
			const args = { reply_to_uid: uid, reply_all: true, reply_to_latest: false, body: "b" };
			const at = Date.now();
			const res = await call(mcp, "create_draft", { ...args, to: "zoe@example.com" });
			assert.equal(res.to, "zoe@example.com", res.error);
			assert.ok(Date.now() - at < 4000, `${Date.now() - at} ms`);
		});
	});

	it("the same for a Reply-To, and not for an address of the account's own", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const wrong = await put(port, "INBOX", original([FROM, "Reply-To: Ann <ann@example.com> Bob <bob@example.com>"]));
			const { error } = await call(mcp, "send_email", { reply_to_uid: wrong, reply_to_latest: false, body: "b" });
			assert.match(error ?? "", /original's Reply-To has .*give to /);
			const mine = await put(port, "INBOX", original([FROM, "To: Ann <ann@example.com> Me <me@example.com>"]));
			const args = { reply_to_uid: mine, reply_all: true, reply_to_latest: false, body: "b" };
			const res = await call(mcp, "send_email", args);
			assert.deepEqual(res.accepted, ["zoe@example.com", "ann@example.com"], res.error);
		});
	});

	it("a name without an address gets no made-up one", async () => {
		await withServers({}, async ({ mcp, port }) => {
			const uid = await put(port, "INBOX", original([FROM, "To: Bob <bob>, Eve, cat@example.com"]));
			const args = { reply_to_uid: uid, reply_all: true, reply_to_latest: false, body: "b" };
			const res = await call(mcp, "create_draft", args);
			assert.equal(res.to, "Zoe <zoe@example.com>, cat@example.com", res.error);
		});
	});

	it("names, groups, quotes and comments written right are no reason to refuse", async () => {
		await withServers({}, async ({ mcp, port }) => {
			// Not in quotes, a name that is an address is still a name when its own address follows.
			const old = await put(port, "INBOX", original([FROM, "To: ann@old.example <ann@example.com>"]));
			const plain = await call(mcp, "send_email", {
				reply_to_uid: old,
				reply_all: true,
				reply_to_latest: false,
				body: "b",
			});
			assert.deepEqual(plain.accepted, ["zoe@example.com", "ann@example.com"], plain.error);
			const letters = original([
				FROM,
				"To: J <j@xn--mnchen-3ya.de>, <kim @example.com>, 'dan'@example.com, jörg@example.com",
			]);
			const uidn = await put(port, "INBOX", letters);
			const idn = await call(mcp, "create_draft", {
				reply_to_uid: uidn,
				reply_all: true,
				reply_to_latest: false,
				body: "b",
			});
			assert.equal(idn.error, undefined);
			const to =
				`"Ann, or ann@old.example" <ann@example.com>, team: bob@example.com, Cat <cat@example.com>;, ` +
				"dan@example.com (dan@old.example), =?utf-8?Q?J=C3=BCrg?= <jurg@example.com>";
			const uid = await put(port, "INBOX", original([FROM, `To: ${to}`, "Cc: undisclosed-recipients:;"]));
			const args = { reply_to_uid: uid, reply_all: true, reply_to_latest: false, body: "b" };
			const res = await call(mcp, "send_email", args);
			assert.equal(res.error, undefined);
			assert.ok(["ann", "dan", "jurg"].every((name) => res.accepted?.includes(`${name}@example.com`)));
		});
	});
});

describe("search_emails with all_folders: an email that has just arrived in a second folder (B113)", () => {
	it("is listed by its newest copy's date, as the copy that arrived first", async () => {
		await withServers({}, async ({ mcp, imap, port }) => {
			/** Puts an email in a folder, as if it had arrived on that day of June 2030. */
			const arrive = async (folder: string, subject: string, day: number): Promise<void> => {
				await put(
					port,
					folder,
					`From: l@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\n\r\nb\r\n`,
				);
				const { messages } = imap.getMailbox(folder) as { messages: { internaldate: string }[] };
				messages.at(-1)!.internaldate = `${String(day).padStart(2, "0")}-Jun-2030 12:00:00 +0000`;
			};
			await arrive("INBOX", "twice", 1);
			for (const day of [10, 11, 12]) await arrive(drafts, `other${day}`, day);
			await arrive(archive, "twice", 20);
			const res = await call(mcp, "search_emails", { all_folders: true, from: "l@example.com", limit: 3 });
			assert.deepEqual(
				res.messages?.map((m) => [m.folder, m.subject]),
				[
					["INBOX", "twice"],
					[drafts, "other12"],
					[drafts, "other11"],
				],
				res.error,
			);
			assert.equal(res.duplicates_skipped, 1);
		});
	});
});

describe("mark_email when the flags can't be read after the change (B114)", () => {
	it("says that the email was marked, if it was still there", async () => {
		const plugins = [refuse("UID FETCH", () => true, "no reading now")];
		await withServers({ plugins }, async ({ mcp, imap }) => {
			const res = await call(mcp, "mark_email", { uid: 1, seen: true });
			assert.deepEqual([res.error, res.uid, res.flags, res.not_updated], [undefined, 1, null, undefined]);
			assert.match(
				res.flags_error ?? "",
				/^not read after the change, so the email may have been gone before it: .*no reading now/,
			);
			const { messages } = imap.getMailbox("INBOX") as { messages: { flags: string[] }[] };
			assert.ok(messages[0]!.flags.includes("\\Seen"));
		});
	});
});
