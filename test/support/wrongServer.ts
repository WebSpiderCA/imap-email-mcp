// The server with one fault, for the smoke test (B89): it passes each message on between the client and the real server, and
// changes those that WRONG names. WRONG_UID is the UID of the owner's own draft.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** A tool's arguments, or its result. */
type Fields = Record<string, unknown>;

/** A fault: what it does to a call before the server gets it, and to the result. `nth` counts the calls of that tool, from 1. */
type Fault = {
	call?: (name: string, args: Fields, nth: number) => { name: string; args: Fields } | null;
	result?: (name: string, result: Fields, args: Fields, nth: number) => Fields | null;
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

const FAULTS: Record<string, Fault> = {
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
	if (call && first?.type === "text" && !message.result?.isError) {
		const changed = fault.result?.(call.name, JSON.parse(first.text) as Fields, call.args, call.nth);
		if (changed) {
			first.text = JSON.stringify(changed);
			if (message.result?.structuredContent) message.result.structuredContent = changed;
		}
	}
	process.stdout.write(`${JSON.stringify(message)}\n`);
});
server.on("exit", (code) => (process.exitCode = code ?? 1));
