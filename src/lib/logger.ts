/**
 * IMAP Email MCP Server (Enterprise Fork): the one place that prints (B61, D29). Messages for the operator go to stderr
 * as plain lines, as they always have. One structured line per event goes to IMAP_LOG_FILE, and to stderr when
 * IMAP_LOG_LEVEL is set. Nothing goes to stdout, which carries the protocol.
 *
 * What a structured line may hold: names from the configuration, counts, times, an error's class and code, and what a
 * server answered to a refused login. Email content is marked (LogContent) and shown only with IMAP_LOG_CONTENT. A tool
 * call's arguments are never logged as such; an error's text, which can quote one, is content.
 *
 * @license MIT
 */

import type { AccountConfig, LogSettings } from "../types/index.ts";
import type { Secret } from "./errors.ts";
import { EmailMcpError, redactSecret } from "./errors.ts";
import { LogFile } from "./logFile.ts";

/** Text that is, or may quote, email content: logged as its length unless IMAP_LOG_CONTENT is on. */
type LogContent = { content: string };

/** A field's value; an undefined one is left out. */
type LogValue = string | number | boolean | undefined | LogContent;

/** An event's fields, in the order they are written. */
export type LogFields = Record<string, LogValue>;

/** The levels, the most serious first: a line is written when its level is not after the one set. */
export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;

/** A line's level, and IMAP_LOG_LEVEL's values. Shared through src/types/index.ts, which re-exports it. */
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The file's level when IMAP_LOG_LEVEL isn't set. */
const DEFAULT_LEVEL: LogLevel = "info";

/** Without the three settings: the plain messages only. */
const NO_LOG: LogSettings = { level: null, file: null, content: false };

/** A field whose name says its value is a secret. */
const SECRET_KEY_PATTERN = /password|secret|token|key/i;

/** The longest text logged as one value, in UTF-16 code units; a longer one is cut and its length given. */
const MAX_VALUE_CHARS = 100_000;

/** What JSON.stringify leaves as it is and a terminal or an editor may act on: control, format and separator characters. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** `text` as a JSON string, with every UNSAFE character escaped too: always one line, and it can't end its own quotes. */
const quote = (text: string): string =>
	JSON.stringify(text).replace(UNSAFE, (char) =>
		Array.from({ length: char.length }, (_, i) => `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""),
	);

/** How often a password in a line can have been quoted: in a tool's result, which is JSON, and in the line itself. */
const QUOTINGS = 2;

/**
 * How a password can be written inside a line: as it is or as IMAP quotes it, and each of those quoted up to QUOTINGS
 * times, as JSON does it or as `quote` does.
 *
 * @param pass The password.
 * @return The distinct spellings; only the password itself when it holds nothing that quoting changes.
 */
function spellingsOf(pass: string): string[] {
	const spellings = new Set([pass, pass.replace(/["\\]/g, "\\$&")]);
	for (let i = 0; i < QUOTINGS; i++) {
		for (const spelling of [...spellings]) {
			spellings.add(JSON.stringify(spelling).slice(1, -1));
			spellings.add(quote(spelling).slice(1, -1));
		}
	}
	return [...spellings];
}

/** Print one line on stderr. Never throws: a stderr that fails must not keep the line from the log file. */
function print(line: string): void {
	try {
		console.error(line);
	} catch {
		/* stderr is gone: there is nowhere to say so. */
	}
}

/**
 * Logger: writes the server's messages and log lines. It never throws: a line that can't be written changes nothing for
 * its caller. The first failure is reported on stderr, the later ones aren't.
 */
export class Logger {
	/** `#`, not `private`: an account's config carries the logger, and nothing there may read another account's password. */
	readonly #logins: readonly Secret[];
	private readonly settings: LogSettings;
	private readonly file: LogFile | null;
	private isFileOpen: boolean;
	private hasFailed: boolean;

	/**
	 * Create the logger. Nothing is opened yet (openFile).
	 *
	 * @param logins Every account's IMAP and SMTP logins, whose passwords no structured line shows. They are read at each
	 *   line, so a password read from a credential store after this is covered too.
	 * @param settings The three settings; without them only plain messages are printed.
	 */
	public constructor(logins: readonly Secret[] = [], settings: LogSettings = NO_LOG) {
		this.#logins = logins;
		this.settings = settings;
		this.file = settings.file === null ? null : new LogFile(settings.file);
		this.isFileOpen = false;
		this.hasFailed = false;
	}

	/**
	 * Open IMAP_LOG_FILE, making it when it doesn't exist. Lines go to it from then on. Call it once the settings have
	 * passed logFileProblem and nothing else can stop the server without having made anything.
	 *
	 * @return Why the file can't be used, for startup; null when it can, or when there is none.
	 */
	public openFile(): string | null {
		try {
			this.file?.open();
			this.isFileOpen = this.file !== null;
			return null;
		} catch (err) {
			return err instanceof Error ? err.message : String(err);
		}
	}

	/**
	 * Write one event.
	 *
	 * @param level Its level.
	 * @param event Its name.
	 * @param getFields Gives its fields. Called only when a structured line is written; what it throws is caught here.
	 * @param message The plain text for stderr, for an event that has always had one. It is printed whatever the level,
	 *   in place of the structured line, and as given: the caller has taken the passwords out.
	 */
	public write(level: LogLevel, event: string, getFields: () => LogFields, message?: string): void {
		try {
			if (message !== undefined) print(message);
			const toStderr = message === undefined && this.settings.level !== null && this.isShown(level);
			const toFile = this.isFileOpen && this.isShown(level);
			if (!toStderr && !toFile) return;
			const line = this.formatLine(level, event, getFields());
			if (toStderr) print(line);
			if (toFile) this.file?.append(line);
		} catch (err) {
			this.reportFailure(err);
		}
	}

	/** Whether a line of this level is written at the level set. */
	private isShown(level: LogLevel): boolean {
		return LOG_LEVELS.indexOf(level) <= LOG_LEVELS.indexOf(this.settings.level ?? DEFAULT_LEVEL);
	}

	/**
	 * An event as its line: time, level, name, then `key=value` pairs. The whole line goes through the redactor once it is
	 * built, so no field can go round it.
	 *
	 * @param level The event's level.
	 * @param event The event's name.
	 * @param fields Its fields, written in their order; one that is undefined is left out.
	 * @return The line, without a line break at its end.
	 */
	private formatLine(level: LogLevel, event: string, fields: LogFields): string {
		const pairs = Object.entries(fields)
			.filter(([, value]) => value !== undefined)
			.map(([key, value]) => ` ${key}=${this.formatValue(key, value)}`);
		return this.redact(`${new Date().toISOString()} ${level} ${event}${pairs.join("")}`);
	}

	/**
	 * A field's value as the line has it. Text is redacted before it is cut and quoted, so neither can split a password.
	 *
	 * @param key The field's name: one that names a secret has its value replaced.
	 * @param value What the event gives for it.
	 * @return A number or a boolean as it is, text quoted, content as its length unless it may be logged.
	 */
	private formatValue(key: string, value: LogValue): string {
		if (SECRET_KEY_PATTERN.test(key)) return '"<SECRET>"';
		if (typeof value === "number" || typeof value === "boolean") return String(value);
		const isContent = typeof value === "object";
		const text = isContent ? value.content : String(value);
		if (isContent && !this.settings.content) return `<content: ${text.length} chars>`;
		const safe = this.redact(text);
		return quote(safe.length > MAX_VALUE_CHARS ? `${safe.slice(0, MAX_VALUE_CHARS)}... (${text.length} chars)` : safe);
	}

	/** `text` with every account's passwords replaced, in every form redactSecret knows of each of spellingsOf's. */
	private redact(text: string): string {
		const secrets = this.#logins.flatMap(({ user, pass }) =>
			pass ? spellingsOf(pass).map((spelling) => ({ user, pass: spelling })) : [],
		);
		return redactSecret(text, secrets);
	}

	/** Say once on stderr that a line could not be written. Only this server's own words are shown. */
	private reportFailure(err: unknown): void {
		if (this.hasFailed) return;
		this.hasFailed = true;
		const reason = err instanceof EmailMcpError ? err.message : "the line could not be made";
		print(`[imap-email-mcp] A log line was not written: ${reason}. The tools go on; this is said only once.`);
	}
}

/** The logger of a config loadConfig didn't make: it prints the plain messages and nothing else. */
const PLAIN_LOGGER = new Logger();

/**
 * The logger an account's events go to.
 *
 * @param config The account's config.
 * @return Its logger; PLAIN_LOGGER when it has none.
 */
export const loggerOf = (config: Pick<AccountConfig, "logger">): Logger => config.logger ?? PLAIN_LOGGER;
