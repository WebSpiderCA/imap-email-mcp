/**
 * IMAP Email MCP Server: the mail password from the OS credential store (B8).
 *
 * IMAP_PASSWORD_CREDENTIAL / SMTP_PASSWORD_CREDENTIAL name a stored credential; index.ts reads it once at startup
 * and the password is held only in memory. Each platform's fixed command runs through execFile (never a shell, the
 * arguments as an array), with no native dependency:
 * - Windows: powershell.exe under %SystemRoot% (a drive path), -EncodedCommand with a script that calls CredReadW (a
 *   Generic credential). The name reaches the script as an environment variable of the child, never in the script
 *   text. Only a credential whose user name is imap-email-mcp is read; its value must be UTF-16 text.
 * - macOS: /usr/bin/security find-generic-password -s <name> -a imap-email-mcp -g (the password line on stderr; -w
 *   would print a password with any byte outside printable ASCII as bare hex, which can't be told from a password
 *   that is itself hex)
 * - Linux (and other Unix): secret-tool lookup service <name> application imap-email-mcp (libsecret), from a fixed
 *   folder, never found through PATH
 * Only an item marked as made for this server is read (2.1.1, CR1): the account, attribute or user name
 * imap-email-mcp, which save-password.ps1 and save-password.sh set. An item another program made under the same name
 * (a Git Credential Manager token, say) is never read, so it can never be sent to a mail server as the password. The
 * child never gets a variable whose name ends in PASSWORD (IMAP_PASSWORD, SMTP_PASSWORD, IMAP_<n>_PASSWORD, ...).
 * The password never appears in a log, an error, a tool result or a command line: errors name the credential and how
 * to create it, never the value, and never repeat the command's output.
 *
 * @license MIT
 */

import { execFile as nodeExecFile } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 as winPath } from "node:path";

import type { AccountConfig } from "../types/index.ts";

/**
 * The options every read's command runs with (credentialCommand): CREDENTIAL_TIMEOUT_MS, no console window, at most
 * 64 KiB of output, the output as bytes, and the child's environment (no password variable; on Windows the name).
 */
type CredentialExecOptions = {
	timeout: number;
	windowsHide: boolean;
	maxBuffer: number;
	encoding: "buffer";
	env: NodeJS.ProcessEnv;
};

/** A fixed command that reads one credential (credentialCommand): the program, its arguments and execFile's options. */
type CredentialCommand = { file: string; args: string[]; options: CredentialExecOptions };

/**
 * credentialCommand's options: the platform and the environment (process.platform and process.env by default), and
 * `exists` (for tests; existsSync by default), which says whether a secret-tool candidate is there.
 */
type CredentialCommandOptions = {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	exists?: (path: string) => boolean;
};

/**
 * The execFile readCredential calls, with Node's signature (file, args, options, callback(err, stdout, stderr)):
 * child_process.execFile, or a test's stand-in. Each value the callback gets is checked before it is read (a stand-in
 * may give text, bytes or nothing), and its result is not read.
 */
type CredentialExecFile = (
	file: string,
	args: string[],
	options: CredentialExecOptions,
	callback: (err: unknown, stdout: unknown, stderr: unknown) => void,
) => unknown;

/** readCredential's options: the platform and the environment, as credentialCommand's, and the execFile it calls. */
type ReadCredentialOptions = {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	execFile?: CredentialExecFile;
};

/** A reader of one stored credential by name, as resolvePasswords calls it: readCredential, or a test's stand-in. */
type ReadPassword = (name: string) => Promise<string>;

/** resolvePasswords' options: `read` (for tests; readCredential by default) reads one credential. */
type ResolvePasswordsOptions = { read?: ReadPassword };

/** What resolvePasswords reads and fills in of an account's config (AccountConfig, made by config.ts's loadConfig). */
type PasswordConfig = {
	imap: Pick<AccountConfig["imap"], "pass" | "passCredential">;
	smtp: Pick<AccountConfig["smtp"], "pass" | "passCredential" | "sharesImapPassword">;
};

/** The fields failureReason reads of a failed run's error: Node's `code` (an exit code or a name), `killed`, `signal`. */
type ErrorField = "code" | "killed" | "signal";

/** How long one read may take: 30 s (a keyring may be waiting to be unlocked). */
export const CREDENTIAL_TIMEOUT_MS = 30000;
/** The environment variable that carries the credential's name to the Windows script. */
export const WINDOWS_NAME_VAR = "IMAP_EMAIL_MCP_CREDENTIAL_NAME";
/** The Windows script's exit code when no Generic credential has the name. */
const WINDOWS_NOT_FOUND_EXIT = 2;
/** The Windows script's exit code when CredReadW fails for another reason (the Windows error is not shown). */
const WINDOWS_READ_FAILED_EXIT = 3;
/** The Windows script's exit code when a Generic credential has the name but its user name is not MARKER. */
const WINDOWS_UNMARKED_EXIT = 4;
/** The Windows script's exit code when the stored value is not UTF-16 text (odd length, or a lone surrogate). */
const WINDOWS_NOT_UTF16_EXIT = 5;
/** security's exit code for errSecItemNotFound. */
const MACOS_NOT_FOUND_EXIT = 44;
/**
 * The mark of a credential made for this server: the Windows user name, the macOS account and the Secret Service
 * attribute application. save-password.ps1 and save-password.sh set it.
 */
export const MARKER = "imap-email-mcp";
/**
 * Where secret-tool is looked for, in order (Debian/Ubuntu/Fedora/Arch, a local build, NixOS); never through PATH.
 * Never empty: the first is named when none is there.
 */
export const SECRET_TOOL_PATHS: readonly [string, ...string[]] = [
	"/usr/bin/secret-tool",
	"/usr/local/bin/secret-tool",
	"/run/current-system/sw/bin/secret-tool",
];

/** How every read error says to create the credential. */
const HOW_TO_CREATE =
	'Create it with save-password.ps1 (Windows) or save-password.sh (macOS, Linux), or by hand with the mark imap-email-mcp; see the README, "Keeping your password out of the config"';

/**
 * The Windows reader. It reads the name from $env:IMAP_EMAIL_MCP_CREDENTIAL_NAME, so no value is ever part of the
 * script, and writes the password to stdout as UTF-8 bytes with no newline (the console's code page would garble
 * non-ASCII). Exit 2: no Generic credential has that name; exit 3: CredReadW failed otherwise; exit 4: the credential's
 * user name is not imap-email-mcp (not made for this server: its value is never read); exit 5: the value is not
 * UTF-16 text (an odd number of bytes or a lone surrogate, e.g. a UTF-8 blob another program stored).
 */
export const WINDOWS_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ImapEmailMcpCredRead {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public int Flags; public int Type; public IntPtr TargetName; public IntPtr Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public IntPtr TargetAlias; public IntPtr UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);
  public static byte[] Read(string target, string marker, out int status) {
    status = 0;
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) {
      int e = Marshal.GetLastWin32Error();
      if (e == 1168) { status = ${WINDOWS_NOT_FOUND_EXIT}; return null; }
      throw new Win32Exception(e);
    }
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      string user = c.UserName == IntPtr.Zero ? null : Marshal.PtrToStringUni(c.UserName);
      if (!String.Equals(user, marker, StringComparison.Ordinal)) { status = ${WINDOWS_UNMARKED_EXIT}; return null; }
      byte[] blob = new byte[c.CredentialBlobSize];
      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, blob, 0, c.CredentialBlobSize);
      try {
        if (blob.Length % 2 != 0) { status = ${WINDOWS_NOT_UTF16_EXIT}; return null; }
        string text;
        try { text = new System.Text.UnicodeEncoding(false, false, true).GetString(blob); }
        catch (ArgumentException) { status = ${WINDOWS_NOT_UTF16_EXIT}; return null; }
        return new System.Text.UTF8Encoding(false, true).GetBytes(text);
      } finally {
        Array.Clear(blob, 0, blob.Length);
      }
    } finally {
      CredFree(p);
    }
  }
}
'@
$status = 0
try { $bytes = [ImapEmailMcpCredRead]::Read($env:${WINDOWS_NAME_VAR}, '${MARKER}', [ref]$status) } catch { exit ${WINDOWS_READ_FAILED_EXIT} }
if ($status -ne 0) { exit $status }
if ($null -eq $bytes) { exit ${WINDOWS_READ_FAILED_EXIT} }
$out = [Console]::OpenStandardOutput()
$out.Write($bytes, 0, $bytes.Length)
$out.Flush()
exit 0
`;

/**
 * Encode a script for -EncodedCommand, which takes it as base64 of its UTF-16LE text.
 *
 * @param script The script text.
 * @return The base64 text.
 */
function encodePowerShell(script: string): string {
	return Buffer.from(script, "utf16le").toString("base64");
}

/**
 * Look up an environment variable's value without regard to case (Windows names are case-insensitive).
 *
 * @param env The environment (null or undefined, from a JavaScript caller, is taken as no variables).
 * @param name The variable's name.
 * @return The value of the first variable, in the environment's own order, whose name is `name` in any case;
 *   undefined when there is none.
 */
function envGet(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const key = Object.keys(env || {}).find((k) => k.toUpperCase() === name.toUpperCase());
	return key === undefined ? undefined : env[key];
}

/**
 * Variables the child never gets: every one whose name ends in PASSWORD, in any case (IMAP_PASSWORD, SMTP_PASSWORD,
 * the numbered accounts' IMAP_<n>_PASSWORD and IMAP_<n>_SMTP_PASSWORD, and any other: by pattern, so a new one can't be
 * missed; 2.3 audit, AC5), and any stale copy of the name variable.
 *
 * @param name A variable's name.
 * @return True when the child must not get the variable; false when it may.
 */
const childEnvDropped = (name: string): boolean => /PASSWORD$/i.test(name) || name.toUpperCase() === WINDOWS_NAME_VAR;

/**
 * Name the store each platform reads, as the errors name it.
 *
 * @param platform The platform (process.platform by default): win32, darwin, or any other for the Secret Service.
 * @return The store's name.
 */
function storeName(platform: NodeJS.Platform = process.platform): string {
	if (platform === "win32") return "Windows Credential Manager";
	if (platform === "darwin") return "the macOS Keychain";
	return "the Secret Service keyring";
}

/** A drive path such as C:\Windows: never a UNC path (\\server\share) or a root-relative one (\Windows). */
const DRIVE_PATH = /^[A-Za-z]:\\/;

/**
 * Build the environment for the child: the caller's, without the variables childEnvDropped names.
 *
 * @param env The caller's environment (null or undefined, from a JavaScript caller, is taken as no variables).
 * @return A new object with every other variable, in the same order; the caller's is not changed.
 */
function childEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out: NodeJS.ProcessEnv = {};
	for (const [k, v] of Object.entries(env || {})) {
		if (!childEnvDropped(k)) out[k] = v;
	}
	return out;
}

/**
 * The fixed command that reads the credential `name` on `platform`: { file, args, options }. execFile runs it with
 * no shell, and the child never gets a password variable. On Windows the name is only in options.env; elsewhere it is
 * one array argument. `exists` (for tests) says whether a secret-tool candidate is there; with none, the first is
 * named, so the run fails as not found.
 *
 * @param name The credential's name, as IMAP_PASSWORD_CREDENTIAL or SMTP_PASSWORD_CREDENTIAL gives it.
 * @param options `platform` and `env` (process.platform and process.env by default), and `exists` (existsSync by
 *   default). On Windows powershell.exe is under the environment's SystemRoot (in any case) when that is a drive
 *   path, else under C:\Windows. Any platform but win32 and darwin reads the Secret Service.
 * @return The program (an absolute path), its arguments and execFile's options (CREDENTIAL_TIMEOUT_MS, windowsHide,
 *   a 64 KiB maxBuffer, the output as bytes, the child's environment). Runs nothing. Throws TypeError when `options`
 *   is null, or when `exists` isn't a function (any platform but win32 and darwin).
 */
export function credentialCommand(
	name: string,
	{ platform = process.platform, env = process.env, exists = existsSync }: CredentialCommandOptions = {},
): CredentialCommand {
	const base: CredentialExecOptions = {
		timeout: CREDENTIAL_TIMEOUT_MS,
		windowsHide: true,
		maxBuffer: 64 * 1024,
		encoding: "buffer",
		env: childEnvironment(env),
	};
	if (platform === "win32") {
		const root = envGet(env, "SystemRoot");
		const systemRoot = typeof root === "string" && DRIVE_PATH.test(root) ? root : "C:\\Windows";
		base.env[WINDOWS_NAME_VAR] = name;
		return {
			file: winPath.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
			args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShell(WINDOWS_SCRIPT)],
			options: base,
		};
	}
	if (platform === "darwin") {
		return {
			file: "/usr/bin/security",
			args: ["find-generic-password", "-s", name, "-a", MARKER, "-g"],
			options: base,
		};
	}
	const file = SECRET_TOOL_PATHS.find((p) => exists(p)) || SECRET_TOOL_PATHS[0];
	return { file, args: ["lookup", "service", name, "application", MARKER], options: base };
}

/** The password line /usr/bin/security -g writes to stderr. */
const MACOS_PASSWORD_LINE = /^password: (.*)$/;

/**
 * The password from `security find-generic-password -g`'s stderr (its stdout holds only the item's attributes). Apple's
 * SecurityTool (keychain_find.c, do_password_item_printing; keychain_utilities.c, print_buffer) writes the line
 * "password: " and then: nothing for an empty value; "<bytes>" in quotes when every byte is printable ASCII other
 * than a backslash; otherwise 0x and every byte as two upper-case hex digits (then, when some bytes are printable,
 * two spaces and a quoted, escaped copy, ignored here). Unlike -w (which prints any such password as bare lower-case
 * hex, so a password that is itself hex can't be told apart), this is unambiguous. Returns the bytes as UTF-8 text,
 * or null when the output isn't in that form or the bytes aren't UTF-8. The output is never shown.
 *
 * @param stderr The command's stderr as text (readCredential reads its bytes as Latin-1); of several password lines,
 *   the last is read.
 * @return The password ("" for an empty value), or null when no line is in that form or the bytes aren't UTF-8.
 *   Throws nothing.
 */
export function parseMacPassword(stderr: string): string | null {
	const lines = String(stderr).split(/\r?\n/);
	const line = lines.filter((l) => MACOS_PASSWORD_LINE.test(l)).at(-1);
	if (line === undefined) return null;
	const rest = MACOS_PASSWORD_LINE.exec(line)?.[1];
	// Defensive: the line matched MACOS_PASSWORD_LINE (no g flag, so test leaves no state), and its group always takes part.
	if (rest === undefined) return null;
	let bytes: Buffer;
	// The digits group always takes part when the pattern matches, so `digits` is set exactly when `hex` is.
	const hex = /^0x((?:[0-9A-F]{2})+)(?: {2}".*")?$/.exec(rest);
	const digits = hex?.[1];
	if (digits !== undefined) bytes = Buffer.from(digits, "hex");
	else if (rest === "") return "";
	else if (/^"[\x20-\x5b\x5d-\x7e]*"$/.test(rest)) return rest.slice(1, -1);
	else return null;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		// Not UTF-8: the fatal decoder's TypeError, which carries nothing of the value, is not passed on.
		return null;
	}
}

/**
 * Read a field of a failed run's error as `err.code`, `err.killed` and `err.signal` read it once `err` was truthy:
 * execFile's errors carry them (an exit code or a Node error name; killed once the timeout ended the command; the
 * signal that ended it).
 *
 * @param err The error execFile gave, or the value it threw.
 * @param field The field to read.
 * @return The field (own or inherited), or undefined when the value is falsy or a primitive.
 */
const getErrorField = (err: unknown, field: ErrorField): unknown =>
	(typeof err === "object" && err !== null) || typeof err === "function" ? Reflect.get(err, field) : undefined;

/**
 * Why a read failed, without the command's output (which could hold the password).
 *
 * @param err The error execFile gave (or threw): its `code` (ENOENT, ERR_CHILD_PROCESS_STDIO_MAXBUFFER, or the exit
 *   code), `killed` and `signal` are read; nothing else, so neither its message nor its output reaches the reason.
 * @param platform The platform the command ran on, which says what an exit code means.
 * @return The reason, for readCredential's error: a missing tool, a timeout (`killed`, which only execFile's own
 *   timeout sets here), the signal that ended the command otherwise, too large a value, what the platform's exit code
 *   means, or "the command failed" (with the exit code when it is a number). Throws nothing.
 */
function failureReason(err: unknown, platform: NodeJS.Platform): string {
	if (getErrorField(err, "code") === "ENOENT") {
		if (platform === "win32") return "powershell.exe was not found";
		if (platform === "darwin") return "/usr/bin/security was not found";
		return `secret-tool was not found in ${SECRET_TOOL_PATHS.join(", ")}: install libsecret-tools (Debian, Ubuntu) or libsecret (Fedora, Arch)`;
	}
	if (getErrorField(err, "killed"))
		return `it took longer than ${CREDENTIAL_TIMEOUT_MS / 1000} s (is the keyring locked?)`;
	const signal = getErrorField(err, "signal");
	if (typeof signal === "string" && signal) return `the command was ended by ${signal}`;
	if (getErrorField(err, "code") === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "the stored value is too large";
	const code = getErrorField(err, "code");
	const exit = typeof code === "number" ? code : null;
	const foreign =
		"an item another program made under this name is never read, so it can never be sent to a mail server as your password";
	if (platform === "win32" && exit === WINDOWS_NOT_FOUND_EXIT) return "no Generic credential has this name";
	if (platform === "win32" && exit === WINDOWS_READ_FAILED_EXIT) return "Credential Manager refused the read (exit 3)";
	if (platform === "win32" && exit === WINDOWS_UNMARKED_EXIT) {
		return `a Generic credential has this name, but its user name is not ${MARKER}, so it was not made for this server and was not read (${foreign})`;
	}
	if (platform === "win32" && exit === WINDOWS_NOT_UTF16_EXIT) {
		return "its stored value is not UTF-16 text (an odd number of bytes or a broken character; another program may have stored it as UTF-8), so it was not used";
	}
	if (platform === "darwin" && exit === MACOS_NOT_FOUND_EXIT) {
		return `no Keychain item has this service name and the account ${MARKER} (${foreign})`;
	}
	if (platform !== "win32" && platform !== "darwin" && exit === 1) {
		return `no item has the attributes service=<this name> and application=${MARKER} (${foreign}), or the keyring could not be read (exit 1)`;
	}
	return exit !== null ? `the command failed (exit ${exit})` : "the command failed";
}

/**
 * Show a credential name as the errors show it: quoted, with any line break or quote escaped.
 *
 * @param name The credential's name.
 * @return The name as a JSON string.
 */
function shown(name: string): string {
	return JSON.stringify(name);
}

/**
 * Decode a stored value's bytes as UTF-8, a leading BOM kept as part of the value.
 *
 * @param bytes The command's stdout.
 * @return The text, or null when the bytes aren't UTF-8: a character put in place of a bad byte would be sent as part
 *   of the password.
 */
function utf8Value(bytes: Buffer): string | null {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		// The fatal decoder's TypeError, which carries nothing of the value, is not passed on.
		return null;
	}
}

/**
 * The password stored under `name`, read with the platform's fixed command. `execFile` is injectable for tests
 * (Node's signature: file, args, options, callback(err, stdout, stderr)). Rejects with an Error that names the
 * credential and never holds the value or the command's output.
 *
 * @param name The credential's name.
 * @param options `platform` and `env` (process.platform and process.env by default), as credentialCommand takes
 *   them, and `execFile` (child_process.execFile by default).
 * @return A promise that resolves to the password as stored: on Windows and the Secret Service the command's stdout as
 *   UTF-8, a trailing newline kept (neither adds one); on macOS what parseMacPassword reads from stderr. It rejects
 *   with an Error (`Could not read the credential "<name>" from <store>: <reason>. <how to create it>.`, no `cause`)
 *   when the command fails, times out, isn't found or gives too much output, when execFile throws, when macOS's
 *   output isn't in the form expected, when the value isn't UTF-8, and when it is empty. Throws TypeError (before any
 *   promise) when `options` is null.
 */
export function readCredential(
	name: string,
	{ platform = process.platform, env = process.env, execFile = nodeExecFile }: ReadCredentialOptions = {},
): Promise<string> {
	const { file, args, options } = credentialCommand(name, { platform, env });
	const store = storeName(platform);
	return new Promise<string>((resolve, reject) => {
		const fail = (reason: string): void =>
			reject(new Error(`Could not read the credential ${shown(name)} from ${store}: ${reason}. ${HOW_TO_CREATE}.`));
		try {
			execFile(file, args, options, (err, stdout, stderr) => {
				if (err) return fail(failureReason(err, platform));
				const asText = (b: unknown): string => (Buffer.isBuffer(b) ? b.toString("latin1") : String(b ?? ""));
				// macOS: the password line on stderr, as parseMacPassword reads it; elsewhere stdout is the value, as stored.
				const text =
					platform === "darwin"
						? parseMacPassword(asText(stderr))
						: Buffer.isBuffer(stdout)
							? utf8Value(stdout)
							: String(stdout ?? "");
				if (text === null)
					return fail(
						platform === "darwin"
							? "the Keychain tool's output was not in the form expected, or the value is not UTF-8"
							: "its stored value is not UTF-8 text, so it was not used",
					);
				if (text === "") return fail("it is empty");
				resolve(text);
			});
		} catch (err) {
			fail(failureReason(err, platform));
		}
	});
}

/**
 * Fills config.imap.pass and config.smtp.pass from the credentials loadConfig recorded (imap.passCredential,
 * smtp.passCredential), once. SMTP without its own password or credential uses the IMAP password, as with
 * IMAP_PASSWORD, only when it is the IMAP host (smtp.sharesImapPassword, from loadConfig: SMTP_HOST unset or the same
 * as IMAP_HOST; 2.1.1, CR10), so the IMAP password never goes to another host. Call after validateConfig reports no problems. Errors start with the variable that named the
 * credential.
 *
 * @param config One account's config (AccountConfig), changed in place: its `imap.pass` and `smtp.pass` are set.
 * @param options `read` (readCredential by default) reads one credential by name; a name both IMAP and SMTP give is
 *   read once. It rejects with an Error, as readCredential does.
 * @return A promise that resolves to the same config once its passwords are in. It rejects with an Error
 *   (`IMAP_PASSWORD_CREDENTIAL: <read's message>` or `SMTP_PASSWORD_CREDENTIAL: …`) when a read fails, and with
 *   TypeError when `config` (or its `imap` or `smtp`) is null or undefined or `options` is null.
 */
export async function resolvePasswords<T extends PasswordConfig>(
	config: T,
	{ read = readCredential }: ResolvePasswordsOptions = {},
): Promise<T> {
	const cache = new Map<string, Promise<string>>();
	const get = async (variable: string, name: string): Promise<string> => {
		if (!cache.has(name)) {
			cache.set(
				name,
				// read rejects with an Error (its contract above); the reason is read as it always was.
				read(name).catch((err: Error) => {
					throw new Error(`${variable}: ${err.message}`);
				}),
			);
		}
		return cache.get(name)!;
	};
	if (config.imap.passCredential) config.imap.pass = await get("IMAP_PASSWORD_CREDENTIAL", config.imap.passCredential);
	if (config.smtp.passCredential) config.smtp.pass = await get("SMTP_PASSWORD_CREDENTIAL", config.smtp.passCredential);
	else if (!config.smtp.pass && config.smtp.sharesImapPassword) config.smtp.pass = config.imap.pass;
	return config;
}
