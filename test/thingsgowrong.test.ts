// B129: every tool, with each thing that can go wrong at each step of a call. Whatever happens, the answer says what
// was done: never that something is done when it isn't, and never nothing of a change that was made.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHANGING, everyTool, type FaultCase, faultsOf, judge, READING, runCase } from "./support/faultCases.ts";

/** How many calls run at once: most of the time is waiting for the servers. */
const AT_ONCE = 8;

/**
 * What goes wrong in this version, by the group of docs/backlog/PLAN-3.1.1.md that fixes it. A fix takes its lines out:
 * the tests also fail for a line that is no longer true.
 */
const KNOWN: Record<string, string[]> = {
	B116: [
		"list_folders, counts: asks to wait at STATUS#1 (full): goes on with the next one though the server asked to wait",
		"list_folders, counts: asks to wait at STATUS#5 (full): goes on with the next one though the server asked to wait",
		"mark_email, a keyword for a list: asks to wait at UID STORE#2 (full): goes on with the next one though the server asked to wait",
		"mark_email, a keyword off for a list: asks to wait at UID STORE#2 (full): goes on with the next one though the server asked to wait",
		"mark_email, a keyword off: email gone at UID STORE#1 (full): says that it is done, and it isn't",
		"mark_email, a keyword: email gone at UID STORE#1 (full, gmail): says that it is done, and it isn't",
	],
	B117: [
		"get_thread: mailbox rebuilt at EXAMINE#2 (full): gives an email as it isn't",
		"get_thread: mailbox rebuilt at EXAMINE#3 (gmail): gives an email as it isn't",
		"get_thread: mailbox rebuilt at EXAMINE#4 (full, gmail): gives an email as it isn't",
		"get_thread: mailbox rebuilt at EXAMINE#6 (full): gives an email as it isn't",
		"get_thread: mailbox rebuilt at EXAMINE#7 (full): gives an email as it isn't",
	],
	B124: [
		"copy_email, a list: email gone at UID COPY#1 (full): says that it is done, and it isn't",
		"copy_email, a list: email gone at UID COPY#2 (full): says that it is done, and it isn't",
		"copy_email: email gone at UID COPY#1 (full, gmail, plain): says that it is done, and it isn't",
	],
	B126: [
		"list_emails, texts: mailbox rebuilt at EXAMINE#2 (full): gives an email as it isn't",
		"search_emails, all folders: mailbox rebuilt at EXAMINE#6 (full): gives an email as it isn't",
		"search_emails, all folders: mailbox rebuilt at EXAMINE#8 (full): gives an email as it isn't",
	],
	B131: [
		"check_account: asks to wait at GETQUOTAROOT#1 (full): leaves something out, or has it wrong, and doesn't say so",
		"check_account: asks to wait, closes at GETQUOTAROOT#1 (full): leaves something out, or has it wrong, and doesn't say so",
		"check_account: lost before at GETQUOTAROOT#1 (full): leaves something out, or has it wrong, and doesn't say so",
		"check_account: refused at GETQUOTAROOT#1 (full): leaves something out, or has it wrong, and doesn't say so",
	],
	B139: [
		"create_draft, a forward: lost after at APPEND#1 (full): doesn't say that something was changed",
		"create_draft, a reply: lost after at APPEND#1 (full): doesn't say that something was changed",
		"create_draft: lost after at APPEND#1 (full, plain): doesn't say that something was changed",
		"create_folder: lost after at CREATE#1 (full): doesn't say that something was changed",
		"delete_email, a list: email gone at UID COPY#1 (plain): says that it is done, and it isn't",
		"delete_email, a list: email gone at UID COPY#2 (plain): says that it is done, and it isn't",
		"delete_email, a list: email gone at UID MOVE#1 (full): says that it is done, and it isn't",
		"delete_email, a list: email gone at UID MOVE#2 (full): says that it is done, and it isn't",
		"delete_email, a list: email gone at UID STORE#1 (plain): says that it is done, and it isn't",
		"delete_email, a list: email gone at UID STORE#2 (plain): says that it is done, and it isn't",
		"delete_email, for good: email gone at UID MOVE#1 (gmail): says that it is done, and it isn't",
		"delete_email: email gone at LIST#2 (full): says that it is done, and it isn't",
		"delete_email: email gone at LIST#3 (plain): says that it is done, and it isn't",
		"delete_email: email gone at LIST#4 (plain): says that it is done, and it isn't",
		"delete_email: email gone at LSUB#2 (full, plain): says that it is done, and it isn't",
		"delete_email: email gone at UID COPY#1 (plain): says that it is done, and it isn't",
		"delete_email: email gone at UID MOVE#1 (full): says that it is done, and it isn't",
		"delete_email: email gone at UID STORE#1 (plain): says that it is done, and it isn't",
		"get_email, by Message-ID: asks to wait at UID SEARCH#4 (full): doesn't say that the server asked to wait",
		"get_email, by Message-ID: mailbox rebuilt at EXAMINE#5 (full): leaves something out, or has it wrong, and doesn't say so",
		"get_email, by Message-ID: refused at UID FETCH#1 (full): doesn't say that the server refused",
		"get_email, by Message-ID: refused at UID SEARCH#4 (full): doesn't say that the server refused",
		"list_drafts: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"list_drafts: email gone at UID FETCH#2 (full): gives an email as it isn't",
		"list_emails, a keyword: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"list_emails, a keyword: email gone at UID FETCH#2 (full): gives an email as it isn't",
		"list_emails, new ones: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"list_emails, new ones: email gone at UID FETCH#2 (full): gives an email as it isn't",
		"list_emails, texts: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"list_emails: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"list_emails: email gone at UID FETCH#2 (full): gives an email as it isn't",
		"mark_email, a list: email gone at UID STORE#1 (full): says that it is done, and it isn't",
		"mark_email: email gone at UID STORE#1 (full): says that it is done, and it isn't",
		"mark_email: email gone at UID STORE#2 (full): says that it is done, and it isn't",
		"mark_email: lost after at UID STORE#1 (full): doesn't say that something was changed",
		"mark_email: lost in the answer at UID STORE#1 (full): doesn't say that something was changed",
		"move_email, a list: email gone at UID COPY#1 (plain): says that it is done, and it isn't",
		"move_email, a list: email gone at UID COPY#2 (plain): says that it is done, and it isn't",
		"move_email, a list: email gone at UID MOVE#1 (full): says that it is done, and it isn't",
		"move_email, a list: email gone at UID MOVE#2 (full): says that it is done, and it isn't",
		"move_email, a list: email gone at UID STORE#1 (plain): says that it is done, and it isn't",
		"move_email, a list: email gone at UID STORE#2 (plain): says that it is done, and it isn't",
		"move_email: email gone at UID COPY#1 (plain): says that it is done, and it isn't",
		"move_email: email gone at UID MOVE#1 (full): says that it is done, and it isn't",
		"move_email: email gone at UID STORE#1 (plain): says that it is done, and it isn't",
		"search_emails, all folders: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"search_emails, attachments: email gone at UID FETCH#3 (full): gives an email as it isn't",
		"search_emails: email gone at UID FETCH#1 (full): counts an email that it doesn't give",
		"search_emails: email gone at UID FETCH#2 (full): gives an email as it isn't",
		"send_draft, a reply: email gone at UID STORE#2 (full): says that it is done, and it isn't",
		"send_draft, a reply: lost after at UID STORE#2 (full): doesn't say that something was changed",
		"send_draft, a reply: lost in the answer at UID STORE#2 (full): doesn't say that something was changed",
		"send_draft: email gone at APPEND#1 (plain): says that it is done, and it isn't",
		"send_draft: email gone at LIST#3 (plain): says that it is done, and it isn't",
		"send_draft: email gone at LIST#4 (plain): says that it is done, and it isn't",
		"send_draft: email gone at LSUB#2 (plain): says that it is done, and it isn't",
		"send_draft: email gone at SELECT#1 (plain): says that it is done, and it isn't",
		"send_draft: email gone at UID STORE#1 (plain): says that it is done, and it isn't",
		"send_email, a reply: email gone at UID STORE#1 (full): says that it is done, and it isn't",
		"send_email, a reply: lost after at UID STORE#1 (full): doesn't say that something was changed",
		"send_email, a reply: lost in the answer at UID STORE#1 (full): doesn't say that something was changed",
		"update_draft: email gone at APPEND#1 (plain): says that it is done, and it isn't",
		"update_draft: email gone at SELECT#1 (plain): says that it is done, and it isn't",
		"update_draft: email gone at UID SEARCH#1 (plain): says that it is done, and it isn't",
		"update_draft: email gone at UID STORE#1 (plain): says that it is done, and it isn't",
		"update_draft: lost after at APPEND#1 (full, plain): doesn't say that something was changed",
	],
};

/** The same for what has one cause in every tool, as a pattern. */
const KNOWN_EVERYWHERE: Record<string, RegExp> = {
	B124: /^.*: asks to wait, closes at .*: doesn't say that the server asked to wait$/,
};

/** Does every job, AT_ONCE of them at a time; a job may add more. */
async function doAll(jobs: (() => Promise<void>)[]): Promise<void> {
	const work = async (): Promise<void> => {
		for (let job = jobs.shift(); job; job = jobs.shift()) await job();
	};
	await Promise.all(Array.from({ length: AT_ONCE }, work));
}

/** Tries each call with each fault at each step, and gives what is wrong: `<call>: <fault> at <step> (<layouts>): <problem>`. */
async function faultsIn(cases: Record<string, FaultCase>): Promise<string[]> {
	/** What is wrong, as the lines of KNOWN have it, in two parts: the layouts go between them. */
	const wrong = new Map<string, { at: string; layouts: string[]; problem: string }>();
	const jobs: (() => Promise<void>)[] = [];
	for (const [name, faultCase] of Object.entries(cases)) {
		for (const layout of faultCase.layouts ?? ["full"]) {
			jobs.push(async () => {
				const clean = await runCase(layout, faultCase);
				assert.ok(!clean.isError, `${name}, ${layout}, with nothing wrong: ${clean.text}`);
				assert.equal(judge(faultCase, clean, clean), null, `${name}, ${layout}, with nothing wrong`);
				for (const [step, fault] of faultsOf(faultCase, clean)) {
					jobs.push(async () => {
						const outcome = await runCase(layout, faultCase, step, fault);
						assert.ok(outcome.state.happened, `${name}, ${layout}: ${fault} happened at ${step}`);
						const problem = judge(faultCase, clean, outcome);
						if (!problem) return;
						const at = `${name}: ${fault} at ${step}`;
						const same = wrong.get(`${at}: ${problem}`) ?? { at, layouts: [], problem };
						wrong.set(`${at}: ${problem}`, { ...same, layouts: [...same.layouts, layout] });
					});
				}
			});
		}
	}
	// The first calls make the rest of the jobs, so they are done before any worker finds the list empty.
	await doAll(jobs.splice(0));
	await doAll(jobs);
	return [...wrong.values()].map((w) => `${w.at} (${w.layouts.sort().join(", ")}): ${w.problem}`).sort();
}

/** Checks that what is wrong is what is known, and nothing else. */
function assertKnown(wrong: string[], cases: Record<string, FaultCase>): void {
	const everywhere = Object.values(KNOWN_EVERYWHERE);
	for (const [group, pattern] of Object.entries(KNOWN_EVERYWHERE))
		assert.ok(
			wrong.some((line) => pattern.test(line)),
			`${group} is fixed: take it off KNOWN_EVERYWHERE`,
		);
	const names = Object.keys(cases);
	const everyName = [...Object.keys(CHANGING), ...Object.keys(READING)];
	for (const line of Object.values(KNOWN).flat())
		assert.ok(everyName.includes(line.slice(0, line.indexOf(": "))), `KNOWN has a call that isn't there: ${line}`);
	const known = Object.values(KNOWN)
		.flat()
		.filter((line) => names.includes(line.slice(0, line.indexOf(": "))));
	assert.deepEqual(
		wrong.filter((line) => !everywhere.some((pattern) => pattern.test(line))),
		known.sort(),
	);
}

describe("when something goes wrong (B129)", () => {
	it("every tool has a call here", async () => {
		const tried = new Set([...Object.values(CHANGING), ...Object.values(READING)].map(({ tool }) => tool));
		assert.deepEqual(await everyTool(), [...tried].sort(), "a new tool needs a call in test/support/faultCases.ts");
	});

	it("a tool that changes or sends something says what became of it", async () => {
		assertKnown(await faultsIn(CHANGING), CHANGING);
	});

	it("a tool that reads says what it couldn't read", async () => {
		assertKnown(await faultsIn(READING), READING);
	});
});
