// Test support for the "things go wrong" tests (B129): a call for each way that each tool works, and what must be true of
// its answer whatever goes wrong.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Fault,
	type FaultLayout,
	type FaultState,
	FOLDERS,
	type Snapshot,
	snapshot,
	startFaulty,
} from "./faults.ts";
import { connectMcp, envFor, sendEnv } from "./mcp.ts";
import { type CapturingSmtp, startSmtp } from "./mocks.ts";

/** A layout's folders (FOLDERS). */
type Folders = (typeof FOLDERS)[FaultLayout];

/** One call of a tool, tried with each fault at each of its steps. */
export type FaultCase = {
	tool: string;
	args: (folders: Folders) => Record<string, unknown>;
	/** The email that `email gone` takes away: its folder and UID. Without it that fault isn't tried. */
	email?: (folders: Folders) => [folder: string, uid: number];
	/** The layouts that it is tried in, where the tool goes different ways; "full" by default. */
	layouts?: FaultLayout[];
};

/** Names an email of the INBOX. */
const inInbox = (uid: number) => (): [string, number] => ["INBOX", uid];
const theDraft = ({ drafts }: Folders): [string, number] => [drafts, 1];

/** With MOVE, and without: then a move is a copy and a flag. */
const BOTH: FaultLayout[] = ["full", "plain"];
const ALL: FaultLayout[] = ["gmail", "full", "plain"];

/** The calls that change a mailbox or send something. Each new tool that does so needs one here. */
export const CHANGING: Record<string, FaultCase> = {
	create_draft: {
		tool: "create_draft",
		args: () => ({ to: "bob@example.com", subject: "new one", body: "Hi" }),
		layouts: BOTH,
	},
	"create_draft, a reply": { tool: "create_draft", args: () => ({ body: "Hi", reply_to_uid: 4 }), email: inInbox(4) },
	"create_draft, a forward": {
		tool: "create_draft",
		args: () => ({ to: "bob@example.com", body: "Hi", forward_uid: 3, include_attachments: true }),
		email: inInbox(3),
	},
	update_draft: { tool: "update_draft", args: () => ({ uid: 1, subject: "changed" }), email: theDraft, layouts: BOTH },
	move_email: {
		tool: "move_email",
		args: (f) => ({ uid: 1, target_folder: f.archive }),
		email: inInbox(1),
		layouts: BOTH,
	},
	"move_email, a list": {
		tool: "move_email",
		args: (f) => ({ uids: [1, 2], target_folder: f.archive }),
		email: inInbox(2),
		layouts: BOTH,
	},
	mark_email: { tool: "mark_email", args: () => ({ uid: 1, seen: false, flagged: true }), email: inInbox(1) },
	"mark_email, a list": {
		tool: "mark_email",
		args: () => ({ uids: [1, 2], seen: false, flagged: true }),
		email: inInbox(1),
	},
	"mark_email, a keyword": {
		tool: "mark_email",
		args: () => ({ uid: 2, add_keywords: ["later"] }),
		email: inInbox(2),
		layouts: ["gmail", "full"],
	},
	"mark_email, a keyword for a list": {
		tool: "mark_email",
		args: () => ({ uids: [2, 3], add_keywords: ["later"] }),
		email: inInbox(2),
	},
	"mark_email, a keyword off": {
		tool: "mark_email",
		args: () => ({ uid: 4, remove_keywords: ["todo"] }),
		email: inInbox(4),
	},
	"mark_email, a keyword off for a list": {
		tool: "mark_email",
		args: () => ({ uids: [3, 4], remove_keywords: ["todo"] }),
		email: inInbox(4),
	},
	delete_email: { tool: "delete_email", args: () => ({ uid: 1 }), email: inInbox(1), layouts: BOTH },
	"delete_email, a list": { tool: "delete_email", args: () => ({ uids: [1, 2] }), email: inInbox(2), layouts: BOTH },
	"delete_email, for good": {
		tool: "delete_email",
		args: () => ({ uid: 1, permanent: true }),
		email: inInbox(1),
		layouts: ["gmail", "full"],
	},
	"delete_email, for good from Trash": {
		tool: "delete_email",
		args: (f) => ({ uid: 1, folder: f.trash, permanent: true }),
		email: ({ trash }) => [trash, 1],
		layouts: ["gmail", "full"],
	},
	create_folder: { tool: "create_folder", args: () => ({ path: "Projects" }) },
	copy_email: {
		tool: "copy_email",
		args: (f) => ({ uid: 1, target_folder: f.archive }),
		email: inInbox(1),
		layouts: ALL,
	},
	"copy_email, a list": {
		tool: "copy_email",
		args: (f) => ({ uids: [1, 2], target_folder: f.archive }),
		email: inInbox(2),
	},
	send_email: { tool: "send_email", args: () => ({ to: "bob@example.com", subject: "new one", body: "Hi" }) },
	"send_email, a reply": { tool: "send_email", args: () => ({ body: "Hi", reply_to_uid: 4 }), email: inInbox(4) },
	"send_email, a forward": {
		tool: "send_email",
		args: () => ({ to: "bob@example.com", body: "Hi", forward_uid: 3, include_attachments: true }),
		email: inInbox(3),
	},
	"send_draft, a reply": { tool: "send_draft", args: () => ({ uid: 2 }), email: inInbox(4) },
	send_draft: { tool: "send_draft", args: () => ({ uid: 1 }), email: theDraft, layouts: BOTH },
};

/** The calls that only read. Each new tool that does so needs one here. */
export const READING: Record<string, FaultCase> = {
	list_folders: { tool: "list_folders", args: () => ({}) },
	"list_folders, counts": { tool: "list_folders", args: () => ({ counts: true, keywords: true }) },
	list_emails: { tool: "list_emails", args: () => ({ previews: true }), email: inInbox(2) },
	"list_emails, texts": { tool: "list_emails", args: () => ({ include_text: true }), email: inInbox(2) },
	"list_emails, new ones": {
		tool: "list_emails",
		args: () => ({ new_only: true, mark_checked: true }),
		email: inInbox(2),
	},
	"list_emails, a keyword": { tool: "list_emails", args: () => ({ keywords: ["todo"] }), email: inInbox(4) },
	get_email: { tool: "get_email", args: () => ({ uid: 3 }), email: inInbox(3) },
	"get_email, by Message-ID": {
		tool: "get_email",
		args: () => ({ message_id: "<kept@example.com>" }),
		email: ({ archive }) => [archive, 1],
	},
	search_emails: { tool: "search_emails", args: () => ({ text: "plan" }), email: inInbox(2) },
	"search_emails, all folders": {
		tool: "search_emails",
		args: () => ({ text: "plan", all_folders: true, include_text: true }),
		email: inInbox(2),
	},
	"search_emails, attachments": { tool: "search_emails", args: () => ({ has_attachment: true }), email: inInbox(3) },
	get_thread: {
		tool: "get_thread",
		args: () => ({ uid: 2, include_text: true }),
		email: inInbox(1),
		layouts: ["gmail", "full"],
	},
	"get_thread, previews": {
		tool: "get_thread",
		args: () => ({ uid: 2 }),
		email: inInbox(1),
		layouts: ["gmail", "full"],
	},
	"get_thread, no previews": {
		tool: "get_thread",
		args: () => ({ uid: 2, previews: false }),
		email: inInbox(1),
		layouts: ["gmail", "full"],
	},
	sender_stats: { tool: "sender_stats", args: () => ({}), email: inInbox(2) },
	"sender_stats, all folders": { tool: "sender_stats", args: () => ({ all_folders: true }), email: inInbox(2) },
	check_account: { tool: "check_account", args: () => ({}) },
	list_drafts: { tool: "list_drafts", args: () => ({}), email: theDraft },
	get_draft: { tool: "get_draft", args: () => ({ uid: 1 }), email: theDraft },
	list_attachments: { tool: "list_attachments", args: () => ({}) },
	download_attachment: { tool: "download_attachment", args: () => ({ uid: 3 }), email: inInbox(3) },
	"download_attachment, an image to look at": {
		tool: "download_attachment",
		args: () => ({ uid: 3, index: 1, inline: true }),
		email: inInbox(3),
	},
	"download_attachment, as text": {
		tool: "download_attachment",
		args: () => ({ uid: 3, index: 0, as_text: true }),
		email: inInbox(3),
	},
	save_email: { tool: "save_email", args: () => ({ uid: 3 }), email: inInbox(3) },
};

/** What became of one call. */
export type Outcome = {
	isError: boolean;
	text: string;
	/** The result; null for an error, and for one that isn't an object or a list. */
	result: Record<string, unknown> | null;
	before: Snapshot;
	after: Snapshot;
	/** The emails that the SMTP server took: whom each went to, its Message-ID and its subject. */
	sent: { to: string[]; id: string | undefined; subject: string | undefined }[];
	/** The files that were saved, by their path in the attachment folder, and what is in each. */
	files: Record<string, string>;
	/** The layout's folders. */
	folders: Folders;
	state: FaultState;
};

/** The step at which the SMTP server does what the fault says: once it has the whole email, and before it takes it or after. */
export const SMTP_STEP = "SMTP DATA#1";

/** Ends every connection of an SMTP server. */
function cut({ server }: CapturingSmtp): void {
	for (const { _socket } of (server as unknown as { connections: Set<{ _socket: { destroy: () => void } }> })
		.connections)
		_socket.destroy();
}

/** An SMTP server with the state's fault, when that is at SMTP_STEP. */
async function startFaultySmtp(state: FaultState): Promise<CapturingSmtp> {
	const isNow = (...faults: Fault[]): boolean => {
		const isIt = state.at === SMTP_STEP && faults.includes(state.fault);
		state.happened ||= isIt;
		return isIt;
	};
	const smtp: CapturingSmtp = await startSmtp({
		rejectData: () => {
			if (isNow("lost before")) cut(smtp);
			return isNow("lost before", "refused");
		},
		onMessage: () => isNow("lost after") && cut(smtp),
	});
	return smtp;
}

/** The server's settings that every tool and argument needs. */
const settings = (imapPort: number, smtp: CapturingSmtp, base: string, user: string): Record<string, string> =>
	envFor(imapPort, {
		IMAP_USER: user,
		...sendEnv(smtp),
		ALLOW_PERMANENT_DELETE: "true",
		ATTACHMENT_DIR: join(base, "files"),
		IMAP_STATE_DIR: join(base, "state"),
		// No fault here leaves a command without an answer, so this only ends a call that hangs. A busy computer may need seconds.
		IMAP_SOCKET_TIMEOUT: "20000",
	});

/** How many users there have been (runCase). */
let users = 0;

/** The files under a folder, by their path in it with `/`, and what is in each, a byte as a character. */
function filesIn(folder: string): Record<string, string> {
	const paths = readdirSync(folder, { recursive: true, encoding: "utf8" });
	const files = paths.filter((path) => statSync(join(folder, path)).isFile());
	return Object.fromEntries(
		files.map((path) => [path.replace(/\\/g, "/"), readFileSync(join(folder, path), "latin1")]),
	);
}

/** A header of an email. */
const headerOf = (raw: string, name: string): string | undefined =>
	new RegExp(`^${name}: (.*)$`, "im").exec(raw)?.[1]?.trim();

/**
 * Makes one call, on servers and in folders of its own.
 *
 * @param layout The mailbox layout.
 * @param faultCase The call.
 * @param at The step at which the fault is; null for a call where nothing goes wrong.
 * @param fault What goes wrong there.
 * @return A promise of what became of it.
 */
export async function runCase(
	layout: FaultLayout,
	{ tool, args, email }: FaultCase,
	at: string | null = null,
	fault: Fault = "refused",
): Promise<Outcome> {
	const base = mkdtempSync(join(tmpdir(), "faults-"));
	for (const name of ["files", "state"]) mkdirSync(join(base, name));
	const state: FaultState = {
		at,
		fault,
		email: email?.(FOLDERS[layout]),
		steps: [],
		reopened: [],
		delayed: null,
		afterWait: [],
		taken: [],
		happened: false,
	};
	// A user of its own: a port can come back, and a draft that was sent from the same mailbox isn't sent again.
	const user = `user${++users}`;
	const imap = await startFaulty(layout, state, user);
	const smtp = await startFaultySmtp(state);
	const mcp = await connectMcp(settings(imap.address().port, smtp, base, user));
	try {
		const before = snapshot(imap);
		const answer = await mcp.callTool({ name: tool, arguments: args(FOLDERS[layout]) });
		const text = (answer.content as { type: string; text?: string }[]).map((c) => c.text ?? c.type).join("\n");
		return {
			isError: answer.isError === true,
			text: unify(text, base),
			result: parsed(answer.isError ? "" : unify(text, base)),
			before,
			after: snapshot(imap),
			sent: smtp.received.map(({ envelope, raw }) => ({
				to: envelope.rcptTo.map(({ address }) => address),
				id: unify(headerOf(raw, "Message-ID") ?? "", base),
				subject: headerOf(raw, "Subject"),
			})),
			files: filesIn(join(base, "files")),
			folders: FOLDERS[layout],
			state,
		};
	} finally {
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
		await new Promise<void>((resolve) => smtp.server.close(() => resolve()));
		rmSync(base, { recursive: true, force: true });
	}
}

/** A text without what differs from call to call: new Message-IDs, the time now and the folder's path. */
const unify = (text: string, base: string): string =>
	text
		.replaceAll(JSON.stringify(base).slice(1, -1), "<base>")
		.replace(/<[0-9a-f-]{36}@/g, "<new@")
		.replace(/my-draft-\d+/g, "my-draft")
		.replace(/"ms": \d+/g, '"ms": 1')
		.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (date) =>
			date.startsWith("2026-01-") && date.includes("T12:00:00") ? date : "<now>",
		);

/** A result as an object. */
function parsed(text: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(text);
		return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/**
 * Every tool that a server with all of its settings has.
 *
 * @return A promise of their names, sorted.
 */
export async function everyTool(): Promise<string[]> {
	const base = mkdtempSync(join(tmpdir(), "faults-"));
	mkdirSync(join(base, "files"));
	const mcp: Client = await connectMcp(settings(1, { port: 1 } as CapturingSmtp, base, "testuser"));
	const names = (await mcp.listTools()).tools.map(({ name }) => name).sort();
	await mcp.close();
	rmSync(base, { recursive: true, force: true });
	return names;
}

const FALSE_DONE = "says that it is done, and it isn't";
const UNSAID = "doesn't say that something was changed";

/** What an answer says of a change: made, not made, or that it isn't sure. */
type Claim = "done" | "not done" | "not sure";

/** What an error or a reason says when the change may have been made. */
const NOT_SURE = /\bmay (be|have|still|or may not)\b|state is unknown|unknown whether|do not (retry|copy|send)/i;

/** What a reason says of a change. */
const claimOfText = (text: string): Claim => (NOT_SURE.test(text) ? "not sure" : "not done");

/** The fields of a list's result that name the UIDs that were changed. */
const DONE_LISTS = ["moved", "copied", "updated"];

/** The fields of a result for one email or folder that say whether the change was made. */
const DONE_FLAGS = ["created", "updated", "moved", "deleted", "copied", "sent"];

/** What a list's result says of one UID. */
function claimOfUid(result: Record<string, unknown>, uid: number): Claim {
	const has = (field: string): boolean => Array.isArray(result[field]) && (result[field] as unknown[]).includes(uid);
	if (DONE_LISTS.some(has)) return "done";
	// not_updated: refused, or the connection was lost during the change, as mark_email's reference says.
	if (has("partial_uids") || has("not_updated")) return "not sure";
	const reason = (result.failed as Record<string, string> | undefined)?.[uid];
	return reason === undefined ? "not done" : claimOfText(reason);
}

/** What an answer for one email or folder says. */
function claimOfOne({ isError, text, result }: Outcome): Claim {
	if (isError || !result) return claimOfText(text);
	if (result.partial || result.not_updated) return "not sure";
	return DONE_FLAGS.some((field) => result[field] === false) ? "not done" : "done";
}

/** The subjects of the INBOX's emails by UID, for the lists' results. */
const SUBJECTS: Record<number, string> = { 1: "plan", 2: "Re: plan", 3: "files", 4: "Re: Re: plan" };

/** A mailbox as lines, `<folder>: <subject> [<flags>]`: only one email's when its subject is given. */
const linesOf = (mailbox: Snapshot, subject?: string): string[] =>
	Object.entries(mailbox)
		.flatMap(([folder, emails]) => [`${folder}:`, ...emails.map((line) => `${folder}: ${line}`)])
		.filter((line) => subject === undefined || line.slice(line.indexOf(": ") + 2).startsWith(`${subject} [`))
		.sort();

/** The lines without one of those in `taken`, each of which is taken out once. */
function without(lines: readonly string[], taken: readonly string[]): string[] {
	const left = [...lines];
	for (const line of taken) if (left.includes(line)) left.splice(left.indexOf(line), 1);
	return left;
}

const isSame = (a: readonly string[], b: readonly string[]): boolean => a.join("\n") === b.join("\n");

/** What is wrong with a claim, given the emails before the call, after it, and after a call where nothing went wrong. */
function judgeClaim(
	claim: Claim,
	before: string[],
	after: string[],
	clean: string[],
	isExplained: boolean,
): string | null {
	const isDone = isExplained ? without(without(clean, before), after).length === 0 : isSame(after, clean);
	if (claim === "done" && !isDone) return FALSE_DONE;
	if (claim === "not done" && !isSame(after, before)) return UNSAID;
	return null;
}

/** Where an email can be after a call, and how. */
type Place = "there" | "there, unflagged" | "flagged \\Deleted" | "gone";

/** What a field of a result says of an email, by its first words: where that is then. The first that fits counts. */
const ORIGINAL_WORDS: [RegExp, Place][] = [
	[/^removed/, "gone"],
	[/^flagged \\Deleted/, "flagged \\Deleted"],
	[/^(still in|not removed|unchanged)/, "there, unflagged"],
];

/** Whether an email is in a folder as said. One that the other program took from there counts as it was then. */
function isPlaced({ after, state }: Outcome, folder: string, subject: string, place: Place): boolean {
	const now = (after[folder] ?? []).filter((line) => line.startsWith(`${subject} [`));
	if (place === "gone") return !now.length;
	const taken = state.taken.filter((line) => line.startsWith(`${folder}: ${subject} [`));
	const isDeleted = (line: string): boolean => line.includes("\\Deleted");
	return [...now, ...taken].some((line) => place === "there" || isDeleted(line) === (place === "flagged \\Deleted"));
}

/** What is wrong with what a move's or a deletion's `source_message` says of one email. */
function judgeSource(outcome: Outcome, words: string, folder: string, subject: string): string | null {
	const { to, moved_to: movedTo, deleted_to: deletedTo } = outcome.result ?? {};
	const target = /moved to "([^"]+)"/.exec(words)?.[1] ?? to ?? movedTo ?? deletedTo;
	const isCopied = /\bcopied\b|moved to "/.test(words) && typeof target === "string";
	if (isCopied && !isPlaced(outcome, target, subject, "there")) return FALSE_DONE;
	const place = ORIGINAL_WORDS.find(([pattern]) => pattern.test(words))?.[1];
	return place && !isPlaced(outcome, folder, subject, place) ? FALSE_DONE : null;
}

/** The fields of a send's result that say what became of something after it. */
const AFTER_SENDING = ["sent_copy", "draft", "answered"];

/** What is wrong with what the send tools say: of the email, of its copy in Sent, and of the original's flag. */
function judgeSent(clean: Outcome, outcome: Outcome): string | null {
	const { result, before, after, folders, state, sent } = outcome;
	const [email] = sent;
	if (!email) return claimOfOne(outcome) === "done" ? "says that it is sent, and it isn't" : null;
	if (!result) return claimOfOne(outcome) === "not done" ? "doesn't say that it was sent" : null;
	if (result.sent !== true) return "doesn't say that it was sent";
	if (result.message_id !== email.id || String(result.accepted) !== String(email.to))
		return "names another email or recipient than the one that was sent";
	const left = AFTER_SENDING.find((field) => clean.result?.[field] !== undefined && result[field] === undefined);
	if (left) return `doesn't say what became of ${left}`;
	const { sent_copy: copy = "", answered = "" } = result as Record<string, string | undefined>;
	const copies = (mailbox: Snapshot, folder: string): number =>
		(mailbox[folder] ?? []).filter((line) => line.startsWith(`${email.subject} [`)).length;
	const savedTo = /^saved to "(.*)"$/.exec(copy)?.[1];
	const isCopied = copies(after, savedTo ?? folders.sent) > copies(before, savedTo ?? folders.sent);
	const original = `${SUBJECTS[4]} [`;
	const inbox = [...(after.INBOX ?? []), ...state.taken.map((line) => line.replace(/^INBOX: /, ""))];
	const isFlagged = inbox.some((line) => line.startsWith(original) && line.includes("\\Answered"));
	for (const [words, isSaidDone, isDone] of [
		[copy, savedTo !== undefined, isCopied],
		[answered, answered === "set", isFlagged],
	] as const) {
		if (isSaidDone && !isDone) return FALSE_DONE;
		if (!isSaidDone && isDone && !NOT_SURE.test(words)) return UNSAID;
	}
	return null;
}

/** What is wrong with what the single fields of a result say; the call's whole change is judgeChange's. */
function judgeWords({ args }: FaultCase, outcome: Outcome): string | null {
	const { result, folders } = outcome;
	if (!result) return null;
	const { uid, folder = "INBOX" } = args(folders) as { uid?: number; folder?: string };
	const { source_message: source, old_draft: oldDraft, draft } = result;
	const sources = typeof source === "string" ? { [uid ?? 0]: source } : ((source ?? {}) as Record<string, string>);
	for (const [of, words] of Object.entries(sources)) {
		const subject = folder === "INBOX" ? SUBJECTS[Number(of)] : "deleted before";
		const problem = judgeSource(outcome, words, folder, subject ?? "");
		if (problem) return problem;
	}
	const draftWords = oldDraft ?? draft;
	if (typeof draftWords === "string") {
		const place = ORIGINAL_WORDS.find(([pattern]) => pattern.test(draftWords))?.[1];
		const subject = uid === 2 ? "my reply" : "my draft";
		if (place && !isPlaced(outcome, folders.drafts, subject, place)) return FALSE_DONE;
	}
	return null;
}

/** The fields that say where the original or the old draft is. */
const WHAT_IS_LEFT = ["source_message", "old_draft", "draft"];

/** Whether a result that claims something, or a part of it, says where the original is, as the clean one does. */
function namesWhatIsLeft(clean: Outcome, outcome: Outcome): boolean {
	const { result } = outcome;
	if (!result || (claimOfOne(outcome) === "not done" && !result.partial)) return true;
	// For a list, source_message has each email that was moved, or may have been, by its UID.
	const uids = [result.moved, result.partial_uids].flatMap((list) => (Array.isArray(list) ? list : []));
	return WHAT_IS_LEFT.every((field) => {
		const [expected, words] = [clean.result?.[field], result[field]];
		if (typeof expected !== "object") return expected === undefined || typeof words === "string";
		return uids.every((uid) => typeof (words as Record<string, unknown> | undefined)?.[uid] === "string");
	});
}

/** Whether a draft is changed and its old one is still there, and the result says so: then the call has only added something. */
const saysOldIsLeft = ({ result }: Outcome): boolean =>
	typeof result?.old_draft === "string" && !/^removed/.test(result.old_draft);

/** What is wrong with what an answer says of the change. */
function judgeChange(faultCase: FaultCase, clean: Outcome, outcome: Outcome): string | null {
	const { state, result, text, sent } = outcome;
	const problem = judgeWords(faultCase, outcome) ?? (clean.sent.length ? judgeSent(clean, outcome) : null);
	// Sent is sent: what was missed after that is in the result's fields.
	if (problem || (sent.length && text !== clean.text)) return problem;
	if (!namesWhatIsLeft(clean, outcome)) return "doesn't say what became of the original";
	const claimed = (claim: Claim, subject?: string): string | null => {
		// The email that another program took is there neither before nor after.
		// With it went the original that the call was still to flag \Deleted.
		const [before, after, done] = [outcome.before, outcome.after, clean.after].map((mailbox) => {
			const lines = linesOf(mailbox, subject);
			return state.taken.length ? without(lines, state.taken).filter((line) => !line.includes("\\Deleted")) : lines;
		}) as [string[], string[], string[]];
		return judgeClaim(claim, before, after, done, saysOldIsLeft(outcome));
	};
	const { uids } = faultCase.args(FOLDERS.full) as { uids?: number[] };
	if (!uids || !result) return claimed(claimOfOne(outcome));
	return uids.map((uid) => claimed(claimOfUid(result, uid), SUBJECTS[uid])).find(Boolean) ?? null;
}

/** The fields, and the words of some, by which a result says that something in it is missing. */
const SAYS_SO = /"\w*(error|failed|_warning|_unavailable|not_\w+)":|"ok": false|"text_omitted": "failed/g;

/** How get_thread says that it has the emails without their headers. That is no answer to a folder that was made anew. */
const SAYS_NO_HEADERS = /"authentication": "not known: the mail server/g;

/** Whether a result says more often than the clean one that something is missing. */
const saysSo = (clean: Outcome, { text, state }: Outcome): boolean =>
	[SAYS_SO, ...(state.fault === "mailbox rebuilt" ? [] : [SAYS_NO_HEADERS])].some(
		(words) => (text.match(words)?.length ?? 0) > (clean.text.match(words)?.length ?? 0),
	);

/**
 * Whether a list counts an email that is gone and that it doesn't give, though it is one that it would give. One that was read
 * before that is given and counted. One that a `limit` leaves out can't be missed by the tool, so no call here has a limit.
 */
function countsTheGone(clean: Outcome, { result, state }: Outcome): boolean {
	const subjectsOf = (one: Outcome["result"]): unknown[] =>
		((one?.messages ?? []) as Record<string, unknown>[]).map(({ subject }) => subject);
	const isTaken = (subject: unknown): boolean =>
		state.taken.some((line) => line.slice(line.indexOf(": ") + 2).startsWith(`${String(subject)} [`));
	const wasThere = subjectsOf(clean.result).some(isTaken);
	const isGiven = subjectsOf(result).some(isTaken);
	return wasThere && !isGiven && result?.total_matches === clean.result?.total_matches;
}

/** The fields of a listed email that are the same in every answer, if they are there. */
const SAME_FIELDS = ["message_id", "from", "date", "preview", "text"];

/** Whether each listed email is one of those that are there, with its own text. */
function areReal(listed: unknown[], expected: unknown[], { before, state }: Outcome): boolean {
	const all = expected as Record<string, unknown>[];
	return (listed as Record<string, unknown>[]).every((email) => {
		const real = all.find(({ subject }) => subject === email.subject);
		if (!real) return false;
		const { folder, uid, text_omitted: omitted } = email;
		if (typeof folder === "string" && !before[folder]?.some((line) => line.startsWith(`${email.subject} [`)))
			return false;
		// Gmail's emails are in two folders, with a UID in each; and a rebuilt folder has given them others.
		if (folder === real.folder && uid !== real.uid && state.fault !== "mailbox rebuilt") return false;
		const isSaid = (field: string): boolean => field === "preview" && email.preview === "" && omitted !== undefined;
		return SAME_FIELDS.every((f) => email[f] === undefined || email[f] === real[f] || isSaid(f));
	});
}

/** What is wrong with the files that an answer names, and with those that it doesn't. */
function judgeFiles(clean: Outcome, { text, files }: Outcome): string | null {
	const named = [...text.matchAll(/"saved_as": "([^"]+)",\s*"size": (\d+)/g)].map(([, path, size]) => ({ path, size }));
	for (const { path = "", size } of named) {
		const content = files[path];
		if (content === undefined || content.length !== Number(size) || content !== clean.files[path]) return FALSE_DONE;
	}
	return named.length === Object.keys(files).length ? null : "doesn't say that a file was saved";
}

/** What is wrong with a result that isn't the one of a call where nothing went wrong. */
function judgeReading(clean: Outcome, outcome: Outcome): string | null {
	const { result, state } = outcome;
	const { total_matches: total, messages } = result ?? {};
	// Only a folder that the call opens again is made anew, so the UIDs in the result are the old ones.
	if (state.fault === "mailbox rebuilt" && Array.isArray(messages)) return "gives UIDs that are other emails' by now";
	const expected = clean.result?.messages;
	if (Array.isArray(messages) && Array.isArray(expected)) {
		if (!areReal(messages, expected, outcome)) return "gives an email as it isn't";
		if (state.fault !== "email gone" && JSON.stringify(messages) === JSON.stringify(expected)) return null;
	}
	if (state.fault !== "email gone")
		return saysSo(clean, outcome) ? null : "leaves something out, or has it wrong, and doesn't say so";
	return typeof total === "number" && countsTheGone(clean, outcome) ? "counts an email that it doesn't give" : null;
}

/** An error that says that the email isn't there, and not that it couldn't be looked for. */
const NOT_THERE =
	/^Error: (No (message|draft) with|None of the)(?!.*(because it failed|\bNot searched, or not as a whole))/;

/** Whether a call for several emails or folders goes on with them after the server has asked to wait. */
function goesOn({ tool, args }: FaultCase, { delayed, afterWait }: FaultState): boolean {
	const { uids, counts } = args(FOLDERS.full);
	if (uids === undefined && counts === undefined) return false;
	// A move looks once whether the email is still there: without that it couldn't say what became of it.
	const uid = /^UID \w+ (\d+) /.exec(delayed ?? "")?.[1];
	const isCheck = /^(move|delete)_email$/.test(tool) && afterWait[0]?.startsWith(`UID FETCH ${uid} `);
	return afterWait.length > (isCheck ? 1 : 0);
}

/**
 * Checks what an answer says against what happened.
 *
 * @param faultCase The call.
 * @param clean What became of it where nothing went wrong.
 * @param outcome What became of it with the fault.
 * @return What is wrong with the answer; null when it is true.
 */
export function judge(faultCase: FaultCase, clean: Outcome, outcome: Outcome): string | null {
	const { isError, text, state } = outcome;
	if (state.fault.startsWith("asks to wait")) {
		if (goesOn(faultCase, state)) return "goes on with the next one though the server asked to wait";
		if ((isError || outcome.result?.partial) && !/ask(s|ed) to wait/.test(text))
			return "doesn't say that the server asked to wait";
	}
	if (isError && state.fault === "refused" && !/refused|Not now/.test(text))
		return "doesn't say that the server refused";
	if (isError && state.fault.startsWith("lost") && !/connection|unexpected close/i.test(text))
		return "doesn't say that the connection was lost";
	if (isError && state.fault !== "email gone" && NOT_THERE.test(text)) return "says that it isn't there, and it is";
	if (Object.values(CHANGING).includes(faultCase)) return judgeChange(faultCase, clean, outcome);
	const problem = judgeFiles(clean, outcome);
	return problem || isError || text === clean.text ? problem : judgeReading(clean, outcome);
}

/** The commands that change a mailbox. */
const CHANGES = /^(UID (COPY|MOVE|STORE|EXPUNGE)|APPEND|CREATE|SMTP DATA)#/;

/** Those that the server answers with lines about the emails, before it says that they are done. */
const WITH_LINES = /^UID (MOVE|STORE|EXPUNGE)#/;

/** What can go wrong at every step. */
const ANYWHERE: Fault[] = ["lost before", "refused", "asks to wait", "asks to wait, closes"];

/**
 * The faults that a call is tried with. Of a command that comes many times, such as one STATUS for each folder, only the
 * first and the last are: 200 folders go wrong as 2 do. The steps of every connection are tried with one tool.
 *
 * @param faultCase The call.
 * @param clean What became of it where nothing went wrong, for its steps.
 * @return Each step with each fault that can be there.
 */
export function faultsOf(faultCase: FaultCase, clean: Outcome): [step: string, fault: Fault][] {
	const { steps, reopened } = clean.state;
	const own = faultCase === READING.list_folders ? steps : steps.slice(steps.indexOf("LSUB#1") + 1);
	const name = (step: string): string => step.replace(/#.*/, "");
	const chosen = own.filter(
		(step, i) =>
			own.findIndex((s) => name(s) === name(step)) === i || !own.slice(i + 1).some((s) => name(s) === name(step)),
	);
	if (clean.sent.length) chosen.push(SMTP_STEP);
	return [
		...chosen.flatMap((step) => {
			if (step === SMTP_STEP)
				return (["lost before", "lost after", "refused"] as const).map((f): [string, Fault] => [step, f]);
			const faults: Fault[] = [
				...ANYWHERE,
				...(CHANGES.test(step) ? (["lost after", "broken answer"] as const) : []),
				...(WITH_LINES.test(step) ? ["lost in the answer" as const] : []),
				...(faultCase.email ? ["email gone" as const] : []),
			];
			return faults.map((fault): [string, Fault] => [step, fault]);
		}),
		...reopened.map((step): [string, Fault] => [step, "mailbox rebuilt"]),
	];
}
