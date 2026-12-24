#!/usr/bin/env node

/**
 * IMAP Email MCP Server: stdio entry point.
 *
 * The tools and handlers are in lib/ (lib/server.ts assembles them). Configuration comes from environment variables;
 * see README.md and .env.example.
 *
 * @license MIT
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { accountProblem } from "./lib/accounts.ts";
import {
	accountName,
	accountsOf,
	loadConfig,
	prepareAttachments,
	toolSelection,
	validateConfig,
} from "./lib/config.ts";
import { VERSION } from "./lib/constants.ts";
import { resolvePasswords } from "./lib/credentials.ts";
import { describeError } from "./lib/errors.ts";
import { createServer, toolDefinitions } from "./lib/server.ts";
import type { AccountConfig, Config, ToolName } from "./types/index.ts";

/** One of an account's switches: whether it is on (a path counts as on), its name in the startup line, and its tools. */
type AccountSwitch = [on: boolean | string | null, name: string, tools: ToolName[]];

/** The settings once main has read them, for the passwords a fatal error's text must not show; undefined before. */
let loaded: Config | undefined;

/**
 * Starts the server on stdio from the environment's settings. The order is a rule: the settings are checked, then
 * every account's password is read, then the attachment folders are made, then the server connects, so a startup that
 * fails before the folders creates nothing. Messages go to stderr only, since stdout carries the protocol, and none
 * holds a password.
 *
 * @return A promise that resolves once the startup line is written; the process then runs until the client closes the
 *   pipe, and exits 0. A problem with the settings, a password or a folder is printed and exits 1. It rejects with
 *   anything else thrown, connecting included.
 */
async function main(): Promise<void> {
	const config = loadConfig();
	loaded = config;
	const problems = validateConfig(config);
	if (problems.length) {
		for (const p of problems) console.error(p);
		console.error("Please set these variables before starting the server.");
		process.exit(1);
	}
	// IMAP_PASSWORD_CREDENTIAL / SMTP_PASSWORD_CREDENTIAL: read once, now, only once every account's settings have
	// passed; the password stays in memory only, in its own account's config. A failure in any account stops the server
	// (named) before any connection.
	for (const account of accountsOf(config)) {
		try {
			await resolvePasswords(account);
		} catch (err) {
			// resolvePasswords rejects only with an Error.
			console.error(accountProblem(account, (err as Error).message));
			process.exit(1);
		}
	}
	// ATTACHMENT_DIR's outbox/ and received/ are created last, so a startup that fails before this creates nothing (B12, CO12).
	const late = prepareAttachments(config);
	if (late.length) {
		for (const p of late) console.error(p);
		process.exit(1);
	}

	const server = createServer(config);
	await server.connect(new StdioServerTransport());

	// Exit when the client closes the pipe, so the process never lingers after a session ends.
	process.stdin.on("close", () => process.exit(0));

	// With several accounts (B21), each account's switches, by its name.
	const exposed = new Set(toolDefinitions(config).map((t) => t.name));
	const accounts = config.accounts
		? `, ${config.accounts.length} account${config.accounts.length === 1 ? "" : "s"}: ` +
			config.accounts.map((account) => `${accountName(account)} ${switchState(account, exposed)}`).join(", ")
		: ` ${switchState(config, exposed)}`;
	// With IMAP_TOOLS: how many of the tools the other settings allow are exposed, and any group that adds none (B16).
	const selection = toolSelection(config);
	const tools = selection
		? `, tools: ${selection.names.size} of ${toolDefinitions({ ...config, tools: null }).length}` +
			(selection.notes.length ? ` (${selection.notes.join("; ")})` : "")
		: "";
	console.error(`IMAP Email MCP Server ${VERSION} running on stdio${accounts}${tools}`);
}

/**
 * An account's switches that are on, in parentheses, each named as enabled only when IMAP_TOOLS exposes a tool it adds
 * to (R2.2, DG4): one whose tools are all hidden is named apart, so the line never says a hidden tool is on.
 *
 * @param account The account's config; only its three switches are read.
 * @param exposed The names of the tools the server lists.
 * @return The switches that are on, such as `(enabled: send, attachments)`, or
 *   `(send and permanent delete disabled)` when none is.
 */
function switchState(
	account: Pick<AccountConfig, "allowSend" | "allowPermanentDelete" | "attachmentDir">,
	exposed: ReadonlySet<ToolName>,
): string {
	const switches = (
		[
			[account.allowSend, "send", ["send_email", "send_draft"]],
			[account.allowPermanentDelete, "permanent delete", ["delete_email"]],
			[
				account.attachmentDir,
				"attachments",
				["list_attachments", "download_attachment", "create_draft", "update_draft", "send_email"],
			],
		] satisfies AccountSwitch[]
	).filter(([on]) => on);
	const shown = (tools: ToolName[]): boolean => tools.some((name) => exposed.has(name));
	const enabled = switches.filter(([, , tools]) => shown(tools)).map(([, name]) => name);
	const hidden = switches.filter(([, , tools]) => !shown(tools)).map(([, name]) => name);
	const state = [
		enabled.length && `enabled: ${enabled.join(", ")}`,
		hidden.length && `enabled but not exposed by IMAP_TOOLS: ${hidden.join(", ")}`,
	].filter(Boolean);
	return state.length ? `(${state.join("; ")})` : "(send and permanent delete disabled)";
}

main().catch((err: unknown) => {
	const logins = loaded ? accountsOf(loaded).flatMap(({ imap, smtp }) => [imap, smtp]) : [];
	console.error(describeError(err, logins));
	process.exit(1);
});
