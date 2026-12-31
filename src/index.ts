#!/usr/bin/env node

/**
 * IMAP Email MCP Server (Enterprise Fork): stdio entry point.
 *
 * The tools and handlers are in lib/ (lib/server.ts assembles them). Configuration comes from environment variables;
 * see docs/reference/configuration.md and .env.example.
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
import { DISPLAY_NAME, VERSION } from "./lib/constants.ts";
import { resolvePasswords } from "./lib/credentials.ts";
import { describeError, getErrorKind } from "./lib/errors.ts";
import type { Secret } from "./lib/errors.ts";
import { Logger } from "./lib/logger.ts";
import { createServer, toolDefinitions } from "./lib/server.ts";
import type { AccountConfig, Config, ToolName } from "./types/index.ts";

/** One of an account's switches: whether it is on (a path counts), its name in the startup line, and its tools. */
type AccountSwitch = [on: boolean | string | null, name: string, tools: ToolName[]];

/** The settings once main has read them, for the passwords a fatal error's text must not show; undefined before. */
let loaded: Config | undefined;

/** Prints this file's messages: with the config's logger once main has read the settings, plain ones only before. */
let logger = new Logger();

/** The warning at startup while IMAP_LOG_CONTENT is on (D29). */
const CONTENT_WARNING =
	"Warning: IMAP_LOG_CONTENT is on: with IMAP_LOG_LEVEL=debug the log holds email content (bodies, previews, " +
	"attachment names). Turn it off when you have finished debugging.";

/**
 * Starts the server on stdio from the environment's settings. The order is a rule: the settings are checked, then
 * every account's password is read, then the log file (IMAP_LOG_FILE) and the attachment folders are made, then the
 * server connects, so a startup that fails on a setting or a password creates nothing. Messages go to stderr, since
 * stdout carries the protocol, and from the moment the log file is open to it too; none holds a password.
 *
 * @return A promise that resolves once the startup line is written; the process then runs until the client closes the
 *   pipe, and exits 0. A problem with the settings, a password or a folder is printed and exits 1. It rejects with
 *   anything else thrown, connecting included.
 */
async function main(): Promise<void> {
	// A client may close stderr. Each line written to it is then an 'error' event, which would end the server, even
	// between a send the server accepted and its answer.
	process.stderr.on("error", () => {});
	// A closed stdout is the client gone, as a closed stdin is.
	process.stdout.on("error", () => process.exit(0));
	// A rejection that nothing handles comes here too. Node itself would print every field of the error.
	process.on("uncaughtException", (err) => {
		const text = describeError(err, loginsOf(loaded));
		logger.write("error", "fatal_error", () => ({ ...getErrorKind(err), message: { content: text } }), text);
		process.exit(1);
	});
	const config = loadConfig();
	loaded = config;
	logger = config.logger ?? logger;
	const problems = validateConfig(config);
	if (problems.length) stop([...problems, "Please set these variables before starting the server."]);
	// IMAP_PASSWORD_CREDENTIAL / SMTP_PASSWORD_CREDENTIAL: read once, now, only once every account's settings have
	// passed; the password stays in memory only, in its own account's config. A failure in any account stops the server
	// (named) before any connection.
	for (const account of accountsOf(config)) {
		try {
			await resolvePasswords(account);
		} catch (err) {
			// resolvePasswords rejects only with an Error.
			stop([accountProblem(account, (err as Error).message)]);
		}
	}
	// Nothing has been made before this, so a startup that failed on a setting or a password left nothing (B12, CO12). The
	// log file is first, so that it says why the attachment folders failed.
	const unusable = logger.openFile();
	if (unusable !== null) stop([unusable]);
	const late = prepareAttachments(config);
	if (late.length) stop(late);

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
	if (config.log.content) logger.write("warn", "content_logged", () => ({ message: CONTENT_WARNING }), CONTENT_WARNING);
	const running = `${DISPLAY_NAME} ${VERSION} running on stdio${accounts}${tools}`;
	logger.write("info", "startup", () => ({ message: running }), running);
}

/**
 * Print why the server can't start, and end the process with code 1.
 *
 * @param reasons The messages, a line each.
 */
function stop(reasons: readonly string[]): never {
	for (const message of reasons) logger.write("error", "startup_failed", () => ({ message }), message);
	process.exit(1);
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
				["list_attachments", "download_attachment", "save_email", "create_draft", "update_draft", "send_email"],
			],
		] satisfies AccountSwitch[]
	).filter(([on]) => on);
	/** Whether any of a setting's tools is exposed. */
	const shown = (tools: ToolName[]): boolean => tools.some((name) => exposed.has(name));
	const enabled = switches.filter(([, , tools]) => shown(tools)).map(([, name]) => name);
	const hidden = switches.filter(([, , tools]) => !shown(tools)).map(([, name]) => name);
	const state = [
		enabled.length && `enabled: ${enabled.join(", ")}`,
		hidden.length && `enabled but not exposed by IMAP_TOOLS: ${hidden.join(", ")}`,
	].filter(Boolean);
	return state.length ? `(${state.join("; ")})` : "(send and permanent delete disabled)";
}

/** Every login of a config, whose passwords an error's text must not show; none before the settings are read. */
const loginsOf = (config: Config | undefined): Secret[] =>
	config ? accountsOf(config).flatMap(({ imap, smtp }) => [imap, smtp]) : [];

main().catch((err: unknown) => stop([describeError(err, loginsOf(loaded))]));
