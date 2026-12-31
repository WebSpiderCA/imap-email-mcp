/**
 * IMAP Email MCP Server (Enterprise Fork): measures what docs/guide/saving-tokens.md says about sizes: the tool list for
 * each choice of tools, a listing of 20 emails, a conversation and one email, each as the server gives it and made shorter.
 * `npm run docs:sizes` prints the page's figures as Markdown tables. To renew them, paste the tables over the page's,
 * change the version and the date there, and run `npm run format`.
 *
 * It runs in a clone, not from the npm package: the mailbox is made up, on the tests' mock IMAP server on this computer.
 * It reads none of this machine's settings, writes no file and connects to no other server.
 *
 * @license MIT
 */

import { readFileSync } from "node:fs";

import { loadConfig, toolSelection } from "../src/lib/config.ts";
import { outlookThreadMessages } from "../test/fixtures/trim/outlook-thread.ts";
import { hoodiecrow } from "../test/support/hoodiecrow.ts";
import { connectMcp, envFor } from "../test/support/mcp.ts";
import { LAYOUTS } from "../test/support/mocks.ts";

/** The characters one token is taken for. A rule of thumb for English text; each model counts in its own way. */
const CHARS_PER_TOKEN = 4;

/** A folder's name. The server doesn't open it here: only the tool list is asked for. */
const ATTACHMENT_DIR = "/attachments";

/** Every setting that adds a tool, or an argument to one. */
const EVERYTHING = {
	ALLOW_SEND: "true",
	ALLOW_PERMANENT_DELETE: "true",
	ATTACHMENT_DIR,
	PDF_TEXT: "true",
	IMAP_STATE_DIR: "/state",
	SEND_AS: "sales@example.com",
	AUDIT_LOG_DIR: "/audit",
};

/** The tool lists measured: what the page calls each, and its settings. */
const TOOL_LISTS = [
	["Reading only", { IMAP_TOOLS: "read" }],
	["Drafts only", { IMAP_TOOLS: "drafts" }],
	["Moving, marking and deleting only", { IMAP_TOOLS: "organise" }],
	["Attachments only", { IMAP_TOOLS: "attachments", ATTACHMENT_DIR }],
	["Sending only", { IMAP_TOOLS: "send", ALLOW_SEND: "true" }],
	["Reading, and writing new drafts", { IMAP_TOOLS: "read,create_draft" }],
	["The usual tools, with none of these settings", {}],
	["The usual tools and sending", { ALLOW_SEND: "true" }],
	["Everything on", EVERYTHING],
];

/** How many emails the listing has: list_emails' default limit. */
const LISTED = 20;

/** The made-up emails' senders, subjects and texts. Each email takes the next of each, so no two emails are the same. */
const SENDERS = ["Alice Example", "Bob Builder", "Carol Woodworth", "Dave Lee", "Erin O'Neill", "Example Hardware"];
const SUBJECTS = [
	"Lunch on Friday?",
	"Revised quote for the deck",
	"Your order has shipped",
	"Minutes of Tuesday's meeting",
	"Re: Photos from the weekend",
];
const TEXTS = [
	"Are you free on Friday? I was thinking of the new place on Main Street, around noon.\r\nLet me know if another day suits you better.\r\nI can also pick you up on the way.\r\n",
	"Please find the revised quote attached. The price now includes the railing and the stairs.\r\nIt is good for 30 days.\r\nCall me if anything in it isn't clear.\r\n",
	"Thank you for your order. It left our warehouse this morning and should reach you within three working days.\r\nYou don't need to sign for it.\r\nKeep this email until it arrives.\r\n",
	"Here is what we agreed on Tuesday: the site visit moves to the 14th, and the drawings go to the city by the end of the week.\r\nBob checks the permit.\r\nThe next meeting is in two weeks.\r\n",
];

/** Every so many emails, one has a PDF. */
const PDF_EVERY = 5;

/** The mailbox's folder with the conversation: ten emails, each with all the earlier ones quoted below it. */
const THREAD_FOLDER = "Archive";

/** The UID of the conversation's newest email. */
const NEWEST = outlookThreadMessages().length;

/** The calls measured on the mailbox: what the page calls each, the tool and its arguments. */
const LISTINGS = [
	["As it is", "list_emails", { limit: LISTED }],
	["`previews: false`", "list_emails", { limit: LISTED, previews: false }],
	['`format: "compact"`', "list_emails", { limit: LISTED, format: "compact" }],
	["Both", "list_emails", { limit: LISTED, format: "compact", previews: false }],
];
const thread = { uid: NEWEST, folder: THREAD_FOLDER, include_text: true };
const email = { uid: NEWEST, folder: THREAD_FOLDER };
const READINGS = [
	["The conversation, whole texts (`trim: false`)", "get_thread", { ...thread, trim: false }],
	["The conversation, trimmed", "get_thread", thread],
	["Its newest email, whole", "get_email", email],
	["Its newest email, `trim: true`", "get_email", { ...email, trim: true }],
];

/**
 * Makes an ordinary email.
 *
 * @param i Its number, from 0, the oldest.
 * @return The message, as the mock server's storage takes it.
 */
function ordinaryEmail(i) {
	const sender = SENDERS[i % SENDERS.length];
	const date = new Date(Date.UTC(2026, 10, 1 + i, 9, 30));
	const text = `Content-Type: text/plain; charset=utf-8\r\n\r\n${TEXTS[i % TEXTS.length]}`;
	const pdf =
		'Content-Type: application/pdf; name="document.pdf"\r\nContent-Disposition: attachment; filename="document.pdf"\r\n' +
		"Content-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n";
	const body =
		i % PDF_EVERY === 0
			? `Content-Type: multipart/mixed; boundary="part"\r\n\r\n--part\r\n${text}--part\r\n${pdf}--part--\r\n`
			: text;
	return {
		raw:
			`From: ${sender} <${sender.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com>\r\nTo: Me <me@example.com>\r\n` +
			`Subject: ${SUBJECTS[i % SUBJECTS.length]}\r\nDate: ${date.toUTCString()}\r\nMessage-ID: <mail-${i}@example.com>\r\n` +
			`MIME-Version: 1.0\r\n${body}`,
		flags: i % 2 ? ["\\Seen"] : [],
		internaldate: date,
	};
}

/** The characters of a value as JSON without spaces, or of a text as it is. */
const sizeOf = (value) => Array.from(typeof value === "string" ? value : JSON.stringify(value)).length;

/** A number with commas, as the guide writes it. */
const shown = (n) => n.toLocaleString("en-US");

/** A number of characters as an estimate of tokens, to the nearest ten. */
const tokens = (characters) => shown(Math.round(characters / CHARS_PER_TOKEN / 10) * 10);

/** A Markdown table: its head and its rows. */
const table = (head, rows) =>
	[head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");

/**
 * Connects a client to a server for as long as `use` takes.
 *
 * @param env The server's whole environment.
 * @param use What to do with the client.
 * @return A promise of what `use` gives.
 */
async function withClient(env, use) {
	const client = await connectMcp(env);
	try {
		return await use(client);
	} finally {
		await client.close();
	}
}

/**
 * Measures the tool list for each of TOOL_LISTS.
 *
 * @return A promise of the table. It rejects when the server would refuse a row's IMAP_TOOLS, such as a tool renamed since.
 */
async function measureToolLists() {
	const rows = [];
	for (const [name, settings] of TOOL_LISTS) {
		// No server answers at port 1, and none is asked: a tool list needs no mailbox.
		const env = envFor(1, settings);
		const [problem] = toolSelection(loadConfig(env))?.problems ?? [];
		if (problem) throw new Error(`"${name}": ${problem}`);
		const list = await withClient(env, (client) => client.listTools());
		const size = sizeOf(list);
		rows.push([name, list.tools.length, shown(size), tokens(size)]);
	}
	return table(["Tools", "How many", "Characters", "Tokens, about"], rows);
}

/**
 * Measures calls: the text of each result, and its structured copy when it has one.
 *
 * @param client A client of a server for the mailbox.
 * @param title The first column's head.
 * @param calls The calls, as LISTINGS has them.
 * @return A promise of the table. It rejects when a call fails, so an error's text is never measured.
 */
async function measureCalls(client, title, calls) {
	const rows = [];
	for (const [name, tool, args] of calls) {
		const { content, structuredContent, isError } = await client.callTool({ name: tool, arguments: args });
		const [{ text }] = content;
		if (isError) throw new Error(`${tool} failed: ${text}`);
		const size = sizeOf(text);
		rows.push([name, shown(size), tokens(size), structuredContent ? shown(sizeOf(structuredContent)) : "none"]);
	}
	return table([title, "Characters", "Tokens, about", "Second copy, characters"], rows);
}

/**
 * Measures everything and prints it.
 *
 * @return A promise that resolves when the figures are printed and the mock server is closed.
 */
async function main() {
	const storage = LAYOUTS.gmail.storage();
	storage.INBOX = { messages: Array.from({ length: LISTED }, (_, i) => ordinaryEmail(i)) };
	storage[""].folders[THREAD_FOLDER] = { messages: outlookThreadMessages() };
	const imap = hoodiecrow({ storage, plugins: LAYOUTS.gmail.plugins });
	await new Promise((resolve) => imap.listen(0, "127.0.0.1", resolve));
	try {
		const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		const tables = await withClient(envFor(imap.address().port), async (client) => [
			await measureToolLists(),
			await measureCalls(client, `A list of ${LISTED} emails`, LISTINGS),
			await measureCalls(client, `A conversation of ${NEWEST} emails`, READINGS),
		]);
		console.log(`Version ${version}, measured on ${new Date().toISOString().slice(0, 10)}.\n\n${tables.join("\n\n")}`);
	} finally {
		await new Promise((resolve) => imap.close(resolve));
	}
}

main().catch((err) => {
	console.error(`measure-sizes: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
});
