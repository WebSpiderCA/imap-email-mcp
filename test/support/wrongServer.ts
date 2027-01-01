// The server with one fault, for the smoke test (B89): it passes each message on between the client and the real server, and
// changes those that WRONG names. WRONG_UID is the UID of the owner's own draft.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** A tool's arguments, or its result. */
type Fields = Record<string, unknown>;

/** A fault: what it does to a call before the server gets it, and to the result. `nth` counts the calls of that tool, from 1. */
type Fault = {
	call?: (name: string, args: Fields, nth: number) => { name: string; args: Fields } | null;
	result?: (name: string, result: Fields, args: Fields, nth: number) => Fields | null;
	/** Gives the words of an error in place of the result, or of the error that there is; null for none. */
	error?: (name: string, nth: number) => string | null;
};

const { WRONG = "", WRONG_UID } = process.env;

/** Gives create_draft's answer the UID of the owner's draft, from one call on. */
const wrongDraft = (from: number): Fault => ({
	result: (name, result, _args, nth) =>
		name === "create_draft" && nth >= from ? { ...result, uid: Number(WRONG_UID) } : null,
});

/** Gives create_folder's answer another path, which only ends with the folder's own. */
const longerName = (before: string): Fault => ({
	result: (name, result) => (name === "create_folder" ? { ...result, path: `${before}${String(result.path)}` } : null),
});

/** The UID of the draft that was saved last, before the one in hand. */
let earlierDraft: unknown;

/** What create_draft was asked for first. */
let firstDraft: Fields = {};

/** What an error of get_thread says: nothing may be shown of it. */
const PRIVATE = "Subject: Private appointment on Thursday, with doctor@clinic.example";

const FAULTS: Record<string, Fault> = {
	"an earlier draft to send": {
		result: (name, result, _args, nth) => {
			if (name === "update_draft") earlierDraft = result.new_uid;
			return name === "create_draft" && nth === 2 ? { ...result, uid: earlierDraft } : null;
		},
	},
	"a draft to someone else": {
		call: (name, args, nth) =>
			name === "create_draft" && nth === 2 ? { name, args: { ...args, cc: "bob@smoke.example" } } : null,
	},
	"copied, not moved": {
		call: (name, { uids, source_folder: folder, target_folder }) =>
			name === "move_email" && uids ? { name: "copy_email", args: { uids, folder, target_folder } } : null,
		result: (name, result, args) => (name === "move_email" && args.uids ? { ...result, moved: args.uids } : null),
	},
	"an error with words": { error: (name) => (name === "get_thread" ? PRIVATE : null) },
	"an error without words": { error: (name) => (name === "get_thread" ? "" : null) },
	"a folder made without a word": { error: (name, nth) => (name === "create_folder" && nth === 1 ? "failed" : null) },
	"another folder": { result: (name, result) => (name === "create_folder" ? { ...result, path: "Empty" } : null) },
	"a longer name": longerName("Old"),
	"in another folder": longerName("Old/"),
	"in another folder, with dots": longerName("INBOX.Old."),
	"another draft": wrongDraft(1),
	"another draft to send": wrongDraft(2),
	"no folders": { result: (name, result) => (name === "check_account" ? { ...result, folders: {} } : null) },
	"flagged ignored": {
		call: (name, { flagged: _, ...args }) => (name === "mark_email" ? { name, args } : null),
	},
	"empty INBOX": {
		result: (name, result, args) => (name === "list_emails" && !args.folder ? { ...result, messages: [] } : null),
	},
	"a draft added, not replaced": {
		call: (name, args, nth) => {
			if (name === "create_draft" && nth === 1) firstDraft = args;
			return name === "update_draft" ? { name: "create_draft", args: { ...firstDraft, body: args.body } } : null;
		},
		result: (name, result) => (name === "update_draft" ? { new_uid: result.uid } : null),
	},
	"a draft without its file": {
		call: (name, args) => (name === "update_draft" ? { name, args: { ...args, attachments: [] } } : null),
	},
	"a draft with another file": {
		call: (name, args) => {
			if (name !== "update_draft") return null;
			writeFileSync(join(process.env.ATTACHMENT_DIR ?? "", "outbox", "note.txt"), "B note.");
			return { name, args: { ...args, attachments: ["note.txt"] } };
		},
	},
	"INBOX cleaned up elsewhere": {
		call: (name, { folder, uids }) =>
			name === "delete_email" && folder === "INBOX"
				? { name: "move_email", args: { uids, source_folder: folder, target_folder: "Archive" } }
				: null,
	},
	"cleaned up elsewhere": {
		call: (name, { folder, uids }) =>
			name === "delete_email" && uids
				? { name: "move_email", args: { uids, source_folder: folder, target_folder: "Archive" } }
				: null,
	},
	"a lost answer": { error: (name, nth) => (name === "send_email" && nth === 1 ? "connection lost" : null) },
	"another error at the limit": {
		error: (name, nth) => (name === "send_email" && nth === 2 ? 'There is no folder "SEND_LIMIT"' : null),
	},
	"no copy in Sent": {
		result: (name, result) => (name === "send_email" ? { ...result, sent_copy: 'saved to "Sent"' } : null),
	},
	"deleted elsewhere": {
		call: (name, { folder, uid }, nth) =>
			name === "delete_email" && nth === 1
				? { name: "move_email", args: { uid, source_folder: folder, target_folder: "Archive" } }
				: null,
	},
};

const fault = FAULTS[WRONG];
if (!fault) throw new Error(`no fault is called "${WRONG}"`);

const server = spawn(process.execPath, [fileURLToPath(new URL("../../src/index.ts", import.meta.url))], {
	stdio: ["pipe", "pipe", "inherit"],
});
const calls = new Map<unknown, { name: string; args: Fields; nth: number }>();
const counts = new Map<string, number>();

createInterface({ input: process.stdin })
	.on("line", (line) => {
		const message = JSON.parse(line) as { id?: unknown; method?: string; params?: { name: string; arguments: Fields } };
		if (message.method === "tools/call" && message.params) {
			const { name, arguments: args } = message.params;
			const nth = (counts.get(name) ?? 0) + 1;
			counts.set(name, nth);
			calls.set(message.id, { name, args, nth });
			const changed = fault.call?.(name, args, nth);
			if (changed) message.params = { name: changed.name, arguments: changed.args };
		}
		server.stdin.write(`${JSON.stringify(message)}\n`);
	})
	.on("close", () => server.stdin.end());

createInterface({ input: server.stdout }).on("line", (line) => {
	const message = JSON.parse(line) as {
		id?: unknown;
		result?: { isError?: boolean; content?: { type: string; text: string }[]; structuredContent?: Fields };
	};
	const call = calls.get(message.id);
	const [first] = message.result?.content ?? [];
	if (call && first?.type === "text") {
		const error = fault.error?.(call.name, call.nth) ?? null;
		if (error !== null) {
			first.text = error;
			message.result = { isError: true, content: [first] };
		}
		const changed =
			error === null &&
			!message.result?.isError &&
			fault.result?.(call.name, JSON.parse(first.text) as Fields, call.args, call.nth);
		if (changed) {
			first.text = JSON.stringify(changed);
			if (message.result?.structuredContent) message.result.structuredContent = changed;
		}
	}
	process.stdout.write(`${JSON.stringify(message)}\n`);
});
server.on("exit", (code) => (process.exitCode = code ?? 1));
