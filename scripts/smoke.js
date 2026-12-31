/**
 * IMAP Email MCP Server (Enterprise Fork): the live smoke test (B89). It starts the built server as a client does, and tries every
 * tool against one real mailbox. Run by hand before a release, never in CI: `npm run build`, then `npm run smoke`, with the
 * account's settings in the environment as the server takes them, and:
 *
 * - `SMOKE_ACCOUNT`: the account's name; `default` when only one is configured. Without it nothing is done.
 * - `SMOKE_SEND=true`: also sends two emails, to the account's own address only.
 * - `SMOKE_KEEP_FOLDERS=true`: leaves the two empty test folders instead of deleting them at the end.
 * - `IMAP_MCP_ENTRY`: another copy of the server than dist/index.js.
 * - `SMOKE_WAIT_MS`: the pause between two looks for a sent email, for this script's own tests.
 *
 * It changes only what it made itself: two folders with emails that it wrote, and its own drafts and sent emails. Those go to Trash
 * at the end. What the server answers is what is being tried, so no answer alone decides what is changed: that a folder, a draft or
 * an email is the test's own is seen on a connection of the test's own first. It prints no address, no folder's name but its own two, and nothing of an email.
 *
 * @license MIT
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ACCOUNT_SETTINGS, findAccounts, SERVER_WIDE_SETTINGS } from "../src/lib/accounts.ts";
import { AUDITED_TOOLS } from "../src/lib/auditLog.ts";
import { loadConfig, validateConfig } from "../src/lib/config.ts";
import { resolvePasswords } from "../src/lib/credentials.ts";
import { resolveSpecialFolder, searchUids, withImap } from "../src/lib/imapClient.ts";
import { MAX_BULK } from "../src/lib/validation.ts";

/** The server that is tried. */
const ENTRY = resolve(process.env.IMAP_MCP_ENTRY || fileURLToPath(new URL("../dist/index.js", import.meta.url)));

/** The name of the account when only one is configured. */
const SINGLE_ACCOUNT = "default";

/** What the names of the test folders start with; the time follows. */
const FOLDER_PREFIX = "imap-email-mcp-smoke-";

/** The account's settings that would keep the test from its own emails or tools, and are left out. */
const LEFT_OUT = ["IGNORE_SENDERS", "HIDE_AUTOMATED", "MOVE_TARGETS", "SIGNATURE_FILE", "PDF_TEXT", "IMAP_TOOLS"];

/** How many emails the test sends. The server's own limit is set to it, so a fault here can't send more. */
const SENDS = 2;

/** How often the mail server is asked again for an email that isn't there yet, and the pause before each, in milliseconds. */
const TRIES = 20;
const PAUSE_MS = Number(process.env.SMOKE_WAIT_MS) || 3000;

/** How the output calls the account's folders that the clean-up looks in, whatever their names are. */
const PLACE_NAMES = [
	["drafts", "Drafts"],
	["sent", "Sent"],
];

/** The most characters of an error that are printed. */
const MAX_ERROR = 160;

/** The sender and the recipient of the emails that the test writes into its folder: names that no one can have (RFC 2606). */
const ALICE = "Alice <alice@smoke.example>";
const BOB = "bob@smoke.example";

/** A red dot, as a PNG. */
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

/**
 * Make an error's text fit to be shown: without addresses, quoted strings and what is in parentheses.
 *
 * @param error What was thrown.
 * @return The rest of its first line, cut to MAX_ERROR characters.
 */
export function hideContent(error) {
	const text = error instanceof Error ? error.message : String(error);
	return text
		.replace(/[^\s<>"]+@[^\s<>"]+/g, "<address>")
		.replace(/"[^"]*"/g, '"…"')
		.replace(/\([^)]*(?:\)|$)/g, "(…)")
		.split("\n", 1)[0]
		.slice(0, MAX_ERROR);
}

/**
 * Find the settings of the account that the owner named.
 *
 * @param env The environment.
 * @return The account's settings by their single-account names. Throws when SMOKE_ACCOUNT is missing or names none.
 */
export function getAccountSettings(env) {
	const name = env.SMOKE_ACCOUNT?.trim();
	if (!name) {
		throw new Error(
			"SMOKE_ACCOUNT is not set. This test writes into a real mailbox: name the account that it may use, or " +
				`"${SINGLE_ACCOUNT}" when only one is configured.`,
		);
	}
	const found = findAccounts(env, env.IMAP_ACCOUNTS_FILE);
	if (found.problems?.length) throw new Error(found.problems.join("\n"));
	const settings = found.way === "single" ? { [SINGLE_ACCOUNT]: env } : {};
	for (const account of found.accounts ?? []) settings[account.name] = account.env;
	if (!Object.hasOwn(settings, name)) throw new Error("SMOKE_ACCOUNT names no account that is configured.");
	return Object.fromEntries(
		Object.keys(ACCOUNT_SETTINGS)
			.filter((key) => settings[name][key] !== undefined && !LEFT_OUT.includes(key))
			.map((key) => [key, String(settings[name][key])]),
	);
}

/**
 * Make the server's environment: this process's without any setting of the server, the account's settings, and the test's own.
 *
 * @param env The environment.
 * @param folder The test's folder on this computer, with attachments/, state/ and audit/ in it.
 * @param isSending Whether the test may send.
 * @return The whole environment. Permanent delete is off in it, and at most SENDS emails can be sent.
 */
export function getServerEnv(env, folder, isSending) {
	const settings = getAccountSettings(env);
	// In any case of its letters: on Windows a variable is found by all of them.
	const isSetting = (key) =>
		Object.hasOwn(ACCOUNT_SETTINGS, key.toUpperCase()) ||
		SERVER_WIDE_SETTINGS.includes(key.toUpperCase()) ||
		/^(?:IMAP_\d+_|SMOKE_)/i.test(key);
	return {
		...Object.fromEntries(Object.entries(env).filter(([key]) => !isSetting(key))),
		...settings,
		ALLOW_SEND: String(isSending),
		ALLOW_PERMANENT_DELETE: "false",
		SEND_LIMIT: String(SENDS),
		ATTACHMENT_DIR: join(folder, "attachments"),
		IMAP_STATE_DIR: join(folder, "state"),
		AUDIT_LOG_DIR: join(folder, "audit"),
	};
}

/**
 * Write the test's emails.
 *
 * @param mark The word that is in every subject of this run.
 * @return Each email's source, by a short name.
 */
function writeEmails(mark) {
	const write = (name, lines, body) =>
		Buffer.from(
			[
				`From: ${ALICE}`,
				`To: ${BOB}`,
				`Subject: ${name === "answer" ? "Re: " : ""}${mark} ${name === "answer" ? "plain" : name}`,
				`Message-ID: <${mark}.${name}@smoke.example>`,
				`Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
				"MIME-Version: 1.0",
				...lines,
				"",
				...body,
				"",
			].join("\r\n"),
		);
	const part = (headers, ...body) => [`--${mark}`, ...headers, "", ...body];
	const multipart = (kind) => [`Content-Type: multipart/${kind}; boundary="${mark}"`];
	const plain = ["Content-Type: text/plain; charset=utf-8"];
	return {
		plain: write("plain", plain, ["The first email of the smoke test."]),
		answer: write("answer", [...plain, `In-Reply-To: <${mark}.plain@smoke.example>`], ["The answer to it."]),
		newsletter: write("newsletter", [...plain, "List-Unsubscribe: <https://smoke.example/stop>"], ["News."]),
		files: write("files", multipart("mixed"), [
			...part(["Content-Type: text/html; charset=utf-8"], '<p>A dot: <img src="cid:dot" alt="dot"></p>'),
			...part(
				["Content-Type: text/csv; name=table.csv", "Content-Disposition: attachment; filename=table.csv"],
				"fruit,count",
				"apple,3",
			),
			...part(
				[
					"Content-Type: image/png; name=dot.png",
					"Content-Transfer-Encoding: base64",
					"Content-Disposition: inline; filename=dot.png",
					"Content-ID: <dot>",
				],
				DOT,
			),
			`--${mark}--`,
		]),
		bounce: write("bounce", multipart("report; report-type=delivery-status"), [
			...part(["Content-Type: text/plain"], "Your email wasn't delivered."),
			...part(
				["Content-Type: message/delivery-status"],
				"Reporting-MTA: dns; smoke.example",
				"",
				`Final-Recipient: rfc822; ${BOB}`,
				"Action: failed",
				"Status: 5.1.1",
			),
			`--${mark}--`,
		]),
	};
}

/** The run: its client, what it made, and what it found. */
class SmokeRun {
	#client;
	#config;
	#folder;
	#mark;
	#emails;
	#isSending;
	#tried = new Set();
	#audited = 0;
	#failed = 0;
	#sent = 0;
	#folders = [];
	/** The account's own Drafts, Sent and Trash, as found on the test's own connection; null for one that it doesn't have. */
	#special = {};
	/** What the mail server puts between a folder's name and that of the folder it is in. */
	#separator = "/";

	/**
	 * Take what the run needs.
	 *
	 * @param client The client, connected to the server.
	 * @param config The account's config, for the test's own connection.
	 * @param folder The test's folder on this computer.
	 * @param isSending Whether the test may send.
	 */
	constructor(client, config, folder, isSending) {
		this.#client = client;
		this.#config = config;
		this.#folder = folder;
		this.#mark = `mcpsmoke${randomBytes(5).toString("hex")}`;
		this.#emails = writeEmails(this.#mark);
		this.#isSending = isSending;
	}

	/**
	 * Try every tool, and clean up.
	 *
	 * @return A promise of the number of checks that failed. It rejects, with nothing changed, when the account's folders can't be
	 *   read.
	 */
	async run() {
		await withImap(this.#config, async (imap) => {
			this.#separator = imap.namespace?.delimiter || this.#separator;
			for (const kind of ["drafts", "sent", "trash"])
				this.#special[kind] = await resolveSpecialFolder(imap, this.#config, kind);
		});
		try {
			await this.#tryFolders();
			// Without its folders there is nothing that the other checks could safely work on.
			if (this.#folders.length === 2) {
				await this.#tryReading();
				await this.#tryFiles();
				await this.#tryChanges();
			}
			await this.#tryDrafts();
			if (this.#isSending) await this.#trySending();
		} finally {
			await this.#cleanUp();
		}
		await this.#checkAll();
		return this.#failed;
	}

	/**
	 * Call a tool.
	 *
	 * @param name The tool.
	 * @param args Its arguments.
	 * @return A promise of its result, with the other parts of the answer, such as a picture, in `parts`. It rejects with the
	 *   tool's own words when it gave an error.
	 */
	async #call(name, args = {}) {
		this.#tried.add(name);
		if (AUDITED_TOOLS.has(name)) this.#audited++;
		const { content, isError } = await this.#client.callTool({ name, arguments: args });
		if (isError) throw new Error(content[0].text);
		return Object.assign(JSON.parse(content[0].text), { parts: content.slice(1) });
	}

	/**
	 * Run one check and print how it went.
	 *
	 * @param name The tool, and what is checked.
	 * @param check The check: it passes when it gives true, and fails with anything else or an error.
	 * @return A promise that resolves once the line is printed.
	 */
	async #check(name, check) {
		const start = performance.now();
		let problem;
		try {
			if ((await check()) !== true) problem = "not as expected";
		} catch (err) {
			problem = hideContent(err);
		}
		if (problem) this.#failed++;
		const ms = Math.round(performance.now() - start);
		console.log(`${problem ? "FAIL" : "pass"}  ${name}  (${problem ? `${problem}; ` : ""}${ms} ms)`);
	}

	/**
	 * Read this run's emails in a folder, on a connection of the test's own that changes nothing.
	 *
	 * @param folder The folder.
	 * @return A promise of the UID and the flags of each email with this run's mark in the subject, the lowest UID first. It rejects
	 *   when the mail server refuses to search.
	 */
	#read(folder) {
		return withImap(this.#config, async (imap) => {
			await imap.mailboxOpen(folder, { readOnly: true });
			const uids = await searchUids(imap, { subject: this.#mark }, folder);
			if (!uids.length) return [];
			// The mail server's search may find more than the word itself, so each subject is looked at.
			const rows = await imap.fetchAll(uids.join(","), { envelope: true, flags: true }, { uid: true });
			return rows.filter(({ envelope }) => envelope?.subject?.includes(this.#mark)).sort((a, b) => a.uid - b.uid);
		});
	}

	/**
	 * Find this run's emails in a folder. One that is flagged \Deleted doesn't count: a mail server without MOVE leaves it so in the
	 * folder that it was moved from.
	 *
	 * @param folder The folder.
	 * @return A promise of their UIDs, the lowest first.
	 */
	async #find(folder) {
		return (await this.#read(folder)).filter(({ flags }) => !flags.has("\\Deleted")).map(({ uid }) => uid);
	}

	/**
	 * Get the UID of the draft that a tool says it saved, once it is seen to be this run's.
	 *
	 * @param uid The UID in the tool's answer; null from a mail server without UIDPLUS, which doesn't say which one it gave.
	 * @return A promise of the UID. It rejects when no draft of this run has it, so that no tool is given another draft.
	 */
	async #getOwnDraft(uid) {
		const own = this.#special.drafts ? await this.#find(this.#special.drafts) : [];
		const found = uid ?? own.at(-1);
		if (!own.includes(found))
			throw new Error("the answer has the UID of a draft that isn't the test's, so it isn't used");
		return found;
	}

	/**
	 * Wait until a folder has a number of this run's emails, or more.
	 *
	 * @param folder The folder.
	 * @param count How many it should have.
	 * @return A promise of true once it has them, and of false when it still hasn't after TRIES.
	 */
	async #waitFor(folder, count) {
		for (let i = 0; i < TRIES; i++) {
			if ((await this.#find(folder)).length >= count) return true;
			await sleep(PAUSE_MS);
		}
		return false;
	}

	/** Make the two folders, and put the test's emails into the first. */
	async #tryFolders() {
		await this.#check("check_account: the logins work", async () => (await this.#call("check_account")).ok);
		const time = new Date().toISOString().slice(0, 19).replace(/\D/g, "");
		for (const name of [`${FOLDER_PREFIX}${time}`, `${FOLDER_PREFIX}${time}-2`]) {
			await this.#check("create_folder", async () => {
				const { path, created } = await this.#call("create_folder", { path: name });
				// Some mail servers put a prefix such as INBOX. before it. Any other folder could be one of the owner's.
				if (path !== name && !path.endsWith(`${this.#separator}${name}`))
					throw new Error(`the answer has another folder, so it isn't used. Look for ${name}`);
				if (created) this.#folders.push(path);
				return created;
			});
		}
		const [first] = this.#folders;
		if (!first) return;
		await this.#check("the test's emails are written", () =>
			withImap(this.#config, async (imap) => {
				for (const source of Object.values(this.#emails)) await imap.append(first, source, []);
				return true;
			}),
		);
	}

	/** Try the tools that read emails, on the test's folder and, without looking at what they give, on the INBOX. */
	async #tryReading() {
		const [folder] = this.#folders;
		const count = Object.keys(this.#emails).length;
		const list = await this.#call("list_emails", { folder }).catch(() => ({ messages: [] }));
		const uidOf = (name) => list.messages.find(({ subject }) => subject === `${this.#mark} ${name}`)?.uid;
		await this.#check("list_emails: the test's folder", () => list.messages.length === count);
		await this.#check("list_emails: a newsletter is marked", () => {
			const marked = list.messages.filter(({ bulk }) => bulk === "newsletter");
			return marked.length === 1 && marked[0].uid === uidOf("newsletter");
		});
		await this.#check("list_emails: the INBOX", async () => {
			const { messages } = await withImap(this.#config, (imap) => imap.status("INBOX", { messages: true }));
			return (await this.#call("list_emails", { limit: 5 })).messages.length === Math.min(messages, 5);
		});
		await this.#check("list_emails: only what is new since the last check", async () => {
			const first = await this.#call("list_emails", { folder, new_only: true, mark_checked: true });
			const second = await this.#call("list_emails", { folder, new_only: true });
			return first.messages.length === count && second.messages.length === 0;
		});
		await this.#check("list_folders: with counts", async () => {
			const counted = Object.values(await this.#call("list_folders", { counts: true }));
			return counted.some(({ path, messages, unseen }) => path === folder && messages === count && unseen === count);
		});
		await this.#check("search_emails", async () => {
			const { messages } = await this.#call("search_emails", { folder, subject: `${this.#mark} bounce` });
			return messages.length === 1 && messages[0].uid === uidOf("bounce");
		});
		await this.#check("get_email: a text", async () => {
			const { text, message_id: id } = await this.#call("get_email", { folder, uid: uidOf("plain") });
			return text.trim() === "The first email of the smoke test." && id === `<${this.#mark}.plain@smoke.example>`;
		});
		await this.#check("get_email: a bounce says whom it is about", async () => {
			const bounce = await this.#call("get_email", { folder, uid: uidOf("bounce") });
			return JSON.stringify(bounce.delivery_status).includes(BOB);
		});
		await this.#check("get_thread", async () => {
			const { messages } = await this.#call("get_thread", { folder, uid: uidOf("plain") });
			return messages.length === 2;
		});
		await this.#check("sender_stats", async () => {
			const { senders } = await this.#call("sender_stats", { folder });
			return senders.length === 1 && senders[0].messages === count;
		});
		await this.#check("nothing was marked as read", async () => {
			const { messages } = await this.#call("list_emails", { folder, unseen_only: true });
			return messages.length === count;
		});
	}

	/** Try the tools for attachments and files. */
	async #tryFiles() {
		const [folder] = this.#folders;
		const { messages } = await this.#call("search_emails", { folder, subject: `${this.#mark} files` }).catch(
			() => ({}),
		);
		const uid = messages?.[0]?.uid;
		const { attachments = [] } = await this.#call("get_email", { folder, uid }).catch(() => ({}));
		const indexOf = (name) => attachments.find(({ filename }) => filename === name)?.index;
		const read = (path) => readFileSync(join(this.#folder, "attachments", path));
		await this.#check("download_attachment: as text", async () => {
			const args = { folder, uid, index: indexOf("table.csv"), as_text: true };
			return (await this.#call("download_attachment", args)).text.includes("apple,3");
		});
		await this.#check("download_attachment: a picture to look at", async () => {
			const { parts } = await this.#call("download_attachment", {
				folder,
				uid,
				index: indexOf("dot.png"),
				inline: true,
			});
			return parts.length === 1 && parts[0].type === "image";
		});
		await this.#check("download_attachment: saved as it is", async () => {
			const saved = await this.#call("download_attachment", { folder, uid, index: indexOf("dot.png") });
			return read(saved[0].saved_as).toString("base64") === DOT;
		});
		await this.#check("save_email: byte for byte", async () =>
			read((await this.#call("save_email", { folder, uid })).saved_as).equals(this.#emails.files),
		);
		await this.#check("list_attachments", async () => (await this.#call("list_attachments")).received.length === 2);
	}

	/** Try the tools that mark, copy, move and delete, on the test's own emails. */
	async #tryChanges() {
		const [folder, other] = this.#folders;
		const uids = await this.#find(folder);
		const [one, two, three, ...rest] = uids;
		await this.#check("mark_email: read and flagged", async () => {
			await this.#call("mark_email", { folder, uids: [one, two], seen: true, flagged: true, reason: "smoke test" });
			const isMarked = ({ flags }) => flags.has("\\Seen") && flags.has("\\Flagged");
			const isUntouched = ({ flags }) => !flags.has("\\Seen") && !flags.has("\\Flagged");
			return (await this.#read(folder)).every((row) => ([one, two].includes(row.uid) ? isMarked : isUntouched)(row));
		});
		await this.#check("copy_email", async () => {
			const { copied } = await this.#call("copy_email", { folder, uids: [one], target_folder: other });
			return copied.length === 1 && (await this.#find(other)).length === 1 && (await this.#find(folder)).includes(one);
		});
		await this.#check("move_email: one", async () => {
			const { moved } = await this.#call("move_email", { uid: two, source_folder: folder, target_folder: other });
			return moved && (await this.#find(other)).length === 2 && !(await this.#find(folder)).includes(two);
		});
		await this.#check("move_email: several", async () => {
			const { moved } = await this.#call("move_email", { uids: rest, source_folder: folder, target_folder: other });
			return moved.length === rest.length && (await this.#find(other)).length === 2 + rest.length;
		});
		await this.#check("delete_email: to Trash", async () => {
			await this.#call("delete_email", { uid: three, folder });
			return !(await this.#find(folder)).includes(three) && (await this.#find(this.#special.trash)).length === 1;
		});
	}

	/** Try the tools for drafts. */
	async #tryDrafts() {
		writeFileSync(join(this.#folder, "attachments", "outbox", "note.txt"), "A note.");
		let uid;
		await this.#check("create_draft: with a file", async () => {
			const args = { to: BOB, subject: `${this.#mark} draft`, body: "First.", attachments: ["note.txt"] };
			const draft = await this.#call("create_draft", args);
			uid = await this.#getOwnDraft(draft.uid);
			return draft.created && draft.attachments.length === 1;
		});
		await this.#check("list_drafts", async () => {
			const listed = (await this.#call("list_drafts")).messages.find((draft) => draft.uid === uid);
			return listed?.subject === `${this.#mark} draft`;
		});
		await this.#check("update_draft", async () => {
			const before = uid;
			// Without a draft of its own this has no UID, which the tool refuses.
			uid = undefined;
			const { new_uid: next } = await this.#call("update_draft", { uid: before, body: "Second." });
			uid = await this.#getOwnDraft(next);
			return uid !== before;
		});
		await this.#check("get_draft", async () => (await this.#call("get_draft", { uid })).text.trim() === "Second.");
	}

	/** Try the tools that send, to the account's own address only. */
	async #trySending() {
		const to = getOwnAddress(this.#config);
		await this.#check("send_email", async () => {
			const args = { to, subject: `${this.#mark} sent`, body: "Sent by the smoke test." };
			const { sent } = await this.#call("send_email", args);
			if (sent) this.#sent++;
			return sent;
		});
		await this.#check("send_draft", async () => {
			const draft = await this.#call("create_draft", { to, subject: `${this.#mark} sent draft`, body: "The same." });
			const { sent } = await this.#call("send_draft", { uid: await this.#getOwnDraft(draft.uid) });
			if (sent) this.#sent++;
			return sent;
		});
		await this.#check("send_email: no more than SEND_LIMIT allows", async () => {
			// Below the limit this one would be sent.
			if (this.#sent < SENDS) throw new Error("not tried, since fewer emails were sent than the limit allows");
			const args = { to, subject: `${this.#mark} too many`, body: "This must not be sent." };
			const refusal = await this.#call("send_email", args).then(
				() => {
					this.#sent++;
					return "";
				},
				(err) => err.message,
			);
			return refusal.includes("SEND_LIMIT");
		});
		await this.#check("what was sent arrived", async () => {
			if (await this.#waitFor("INBOX", this.#sent)) return true;
			throw new Error(`not all ${this.#sent} are in the INBOX yet. One that arrives later stays there`);
		});
	}

	/** Move everything that this run made to Trash, and delete its two folders if they are empty then. */
	async #cleanUp() {
		const { drafts, sent } = this.#special;
		const places = new Set([...this.#folders, drafts, ...(this.#isSending ? [sent, "INBOX"] : [])]);
		for (const folder of places) {
			if (!folder) continue;
			await this.#check(
				`clean-up: ${this.#folders.includes(folder) ? "a test folder" : (PLACE_NAMES.find(([kind]) => this.#special[kind] === folder)?.[1] ?? "INBOX")}`,
				async () => {
					const uids = await this.#find(folder);
					for (let i = 0; i < uids.length; i += MAX_BULK)
						await this.#call("delete_email", { folder, uids: uids.slice(i, i + MAX_BULK) });
					// Also what a mail server without MOVE left there, flagged as deleted.
					const { length } = await this.#read(folder);
					if (length) throw new Error(`${length} of the test's emails are still there, maybe marked as deleted`);
					return true;
				},
			);
		}
		for (const folder of this.#folders) {
			if (process.env.SMOKE_KEEP_FOLDERS === "true")
				console.log(`left  ${folder}, which is empty unless a line above says so`);
			else await this.#check("clean-up: a test folder is deleted", () => this.#deleteFolder(folder));
		}
	}

	/**
	 * Delete one of the test's two folders. No tool of the server can.
	 *
	 * @param folder The folder, as create_folder named it.
	 * @return A promise of true. It rejects when there is still an email in it: then it is left.
	 */
	#deleteFolder(folder) {
		return withImap(this.#config, async (imap) => {
			const { messages } = await imap.status(folder, { messages: true });
			if (messages !== 0) throw new Error(`${folder} still has ${messages} emails, so it was left. Look at it by hand`);
			await imap.mailboxDelete(folder);
			return true;
		});
	}

	/** Check that no tool was forgotten, and that the audit log has a line for each call that changes something. */
	async #checkAll() {
		await this.#check("every tool of the server was tried", async () => {
			const missing = (await this.#client.listTools()).tools
				.map(({ name }) => name)
				.filter((name) => !this.#tried.has(name));
			if (missing.length) throw new Error(`not tried: ${missing.join(", ")}`);
			return true;
		});
		await this.#check("the audit log has a line for each change, and nothing of an email", () => {
			const folder = join(this.#folder, "audit");
			const text = readdirSync(folder)
				.map((name) => readFileSync(join(folder, name), "utf8"))
				.join("");
			return (
				text.trim().split("\n").length === this.#audited && !text.includes(`${this.#mark} `) && !text.includes(BOB)
			);
		});
	}
}

/**
 * Get the address that the test may send to.
 *
 * @param config The account's config.
 * @return The mail login. Throws when that is no address.
 */
function getOwnAddress(config) {
	const { user } = config.imap;
	if (!/^[^\s@]+@[^\s@]+$/.test(user)) throw new Error("IMAP_USER is no email address, so there is none to send to.");
	return user;
}

/**
 * Run the test.
 *
 * @return A promise that resolves once everything is cleaned up; the exit code is 1 then when a check failed. It rejects when
 *   the test can't start, and nothing has been changed then.
 */
async function main() {
	const isSending = process.env.SMOKE_SEND === "true";
	const folder = mkdtempSync(join(tmpdir(), "imap-smoke-"));
	const client = new Client({ name: "smoke-test", version: "1.0.0" });
	try {
		for (const name of ["attachments/outbox", "state", "audit"]) mkdirSync(join(folder, name), { recursive: true });
		const env = getServerEnv(process.env, folder, isSending);
		const config = loadConfig(env);
		const problems = validateConfig(config);
		if (problems.length) throw new Error(problems.join("\n"));
		if (!existsSync(ENTRY)) throw new Error("The server isn't built: run npm run build first.");
		if (isSending) getOwnAddress(config);
		await resolvePasswords(config);
		await client.connect(new StdioClientTransport({ command: process.execPath, args: [ENTRY], env, stderr: "ignore" }));
		const { version } = client.getServerVersion();
		console.log(`Server ${version}, Node.js ${process.versions.node}, ${isSending ? "with" : "without"} sending`);
		const failed = await new SmokeRun(client, config, folder, isSending).run();
		console.log(failed ? `${failed} FAILED` : "All passed. The test's emails are in Trash.");
		if (failed) process.exitCode = 1;
	} finally {
		await client.close();
		rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
	}
}

// Run as a script (not when a test imports it): any error exits non-zero.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main().catch((err) => {
		console.error(`smoke: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	});
}
