// Test support: the MCP client connected in-process to the server, the environment it is started with, and the helpers
// that call tools and check what they say.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { TextContent, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { JsonSchemaType, JsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/types.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../src/lib/config.ts";
import { createServer } from "../../src/lib/server.ts";
import type { attachmentHandlers } from "../../src/lib/tools/attachments.ts";
import type { draftHandlers } from "../../src/lib/tools/drafts.ts";
import type { organiseHandlers } from "../../src/lib/tools/organise.ts";
import { accountReads, type readHandlers } from "../../src/lib/tools/read.ts";
import type { sendHandlers } from "../../src/lib/tools/send.ts";
import type { Config, ToolArgs, ToolDefinition, ToolName } from "../../src/types/index.ts";

/** Every tool's handler with its own types: in server.ts's `handlers` a result is unknown. */
type Handlers = typeof readHandlers &
	typeof draftHandlers &
	typeof organiseHandlers &
	typeof attachmentHandlers &
	typeof sendHandlers;

/** What a tool's handler gives; of download_attachment's, the list of what it saved: the tests of its two others name their type. */
type HandlerResult<Name extends ToolName> = Name extends "download_attachment"
	? Extract<Awaited<ReturnType<Handlers[Name]>>, unknown[]>
	: Awaited<ReturnType<Handlers[Name]>>;

/** Every field name of a union's members. */
type FieldName<T> = T extends unknown ? keyof T : never;

/** What a field may hold in the members of a union that have it, never undefined. */
type FieldValue<T, Name extends PropertyKey> = T extends unknown
	? Name extends keyof T
		? Exclude<T[Name], undefined>
		: never
	: never;

/**
 * A result as the tests read it: at every level, each field of each of its forms, as if it were always there. A field
 * it can't have, or a wrong use of one, is a type error; whether it is there is what a test asserts, so a missing one
 * fails the test and needs no check for the type's sake.
 */
export type Shown<T> = [T] extends [string | number | boolean | null]
	? T
	: unknown extends T
		? T
		: ShownList<Extract<T, readonly unknown[]>> | ShownObject<Exclude<T, readonly unknown[]>>;

/** Shown, for the lists of a union: one list, its items of every list's kind. */
type ShownList<T extends readonly unknown[]> = [T] extends [never] ? never : Shown<T[number]>[];

/** Shown, for the rest of a union: its objects as one, and its simple values. */
type ShownObject<T> =
	| Extract<T, string | number | boolean | null>
	| ([Extract<T, object>] extends [never]
			? never
			: { [Name in FieldName<Extract<T, object>>]: Shown<FieldValue<Extract<T, object>, Name>> });

/** The error `call` gives in place of a result. Always there for the type, as a result's fields are (Shown). */
type Failure = { error: string };

/** What server.ts adds with several accounts: the account, and the name a list is under. */
type OfAccount<Name extends ToolName> = {
	account: string;
	/** list_folders' list. */
	folders: Shown<HandlerResult<Name>>;
	/** Any other tool's list. */
	result: Shown<HandlerResult<Name>>;
};

/** What `call` gives for a tool: its result, or `{ error }`. */
export type Reply<Name extends ToolName> = Shown<HandlerResult<Name>> &
	Omit<OfAccount<Name>, FieldName<HandlerResult<Name>>> &
	Failure;

/** A tool that can read several accounts in one call. */
type MultiAccountTool = keyof typeof accountReads;

/** What `call` gives for a read across accounts: each account's result, its error, or why it wasn't read. */
export type AcrossReply<Name extends MultiAccountTool> = Failure & {
	accounts: (Reply<Name> & { not_read: string })[];
	accounts_failed: string[];
	result_limit_reached: true;
};

/** An argument one of the tools takes: its handler's, and `account`, which server.ts takes out. */
type ArgName =
	| {
			[Name in ToolName]: Handlers[Name] extends (config: never, args: infer Args) => unknown ? keyof Args : never;
	  }[ToolName]
	| "account";

/** A JSON Schema as the tests read it: each field as if it were always there, as a result's are (Shown). */
export type JsonSchema = {
	type: string;
	description: string;
	enum: string[];
	anyOf: [JsonSchema, ...JsonSchema[]];
	items: JsonSchema;
	minimum: number;
	maximum: number;
	default: unknown;
	minLength: number;
	maxLength: number;
	minItems: number;
	maxItems: number;
};

/**
 * A tool of the tool list as the tests read it: every argument of every tool as if it were always there, so a name no
 * tool has is a type error. `(await mcp.listTools()).tools as ListedTool[]`.
 */
export type ListedTool = Omit<ToolDefinition, "inputSchema"> & {
	inputSchema: { type: "object"; properties: Record<ArgName, JsonSchema>; required: ArgName[] };
};

/**
 * Finds a tool in a client's tool list.
 *
 * @param client The client.
 * @param name The tool's name, one the list has.
 * @return A promise of the tool, typed as the tests read it.
 */
export async function listedTool(client: Client, name: ToolName): Promise<ListedTool> {
	const { tools } = await client.listTools();
	return tools.find((tool) => tool.name === name) as ListedTool;
}

/** A tool's outputSchema, as the tool list gives it. */
type OutputSchema = NonNullable<Tool["outputSchema"]>;

/** Checks a result against a schema. */
type ResultValidator = JsonSchemaValidator<unknown>;

/**
 * The entry point the startup tests start: src/index.ts, or the file IMAP_MCP_ENTRY names (relative to the working
 * directory), so CI runs the same tests against the built dist/index.js (B28).
 */
export const INDEX_PATH = process.env.IMAP_MCP_ENTRY
	? resolve(process.env.IMAP_MCP_ENTRY)
	: fileURLToPath(new URL("../../src/index.ts", import.meta.url));

/**
 * Connects an MCP client in-process to a server.
 *
 * @param env The server's whole environment.
 * @return A promise of the client; close it at the test's end.
 */
export const connectMcp = (env: NodeJS.ProcessEnv): Promise<Client> => connectConfig(loadConfig(env));

/**
 * Connects an MCP client in-process to a server made from a config.
 *
 * @param config The config; a test may set a test-only limit on it first.
 * @return A promise of the client; close it at the test's end.
 */
export async function connectConfig(config: Config): Promise<Client> {
	const server = createServer(config);
	const client = new Client({ name: "test", version: "1.0.0" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(a), client.connect(b)]);
	return client;
}

/** A copy of a JSON Schema whose objects take no field they don't name. */
function closed(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(closed);
	if (schema === null || typeof schema !== "object") return schema;
	const copy: Record<string, unknown> = Object.fromEntries(
		Object.entries(schema).map(([key, value]) => [key, closed(value)]),
	);
	return copy.type === "object" ? { ...copy, additionalProperties: false } : copy;
}

/**
 * A tool's outputSchema with every field a result may have named. With one account, `account: "all"` is accepted but
 * isn't in the tool list, so its `accounts` isn't in the schema either: it is added here, each entry checked as the
 * account's own result.
 */
function strictOutput(name: string, outputSchema: OutputSchema): JsonSchemaType {
	const { properties = {} } = outputSchema;
	// accountReads' tools are the ones that read several accounts.
	if (properties.accounts || !Object.hasOwn(accountReads, name)) return closed(outputSchema) as JsonSchemaType;
	const text = { type: "string" };
	const entry = { type: "object", properties: { account: text, ...properties, error: text, not_read: text } };
	const across = {
		accounts: { type: "array", items: { ...entry, required: ["account"] } },
		accounts_failed: { type: "array", items: text },
		result_limit_reached: { const: true },
	};
	return closed({ ...outputSchema, properties: { ...properties, ...across } }) as JsonSchemaType;
}

/** Each client's tools with an outputSchema: a promise of a Map of the tool's name to its strictOutput's validator. */
const outputs = new WeakMap<Client, Promise<Map<string, ResultValidator>>>();

/** The client's outputs. Listing the tools also makes the SDK's client check every later result, as a real one does. */
function outputsOf(client: Client): Promise<Map<string, ResultValidator>> {
	const known = outputs.get(client);
	if (known) return known;
	const ajv = new AjvJsonSchemaValidator();
	const read = async (): Promise<Map<string, ResultValidator>> => {
		const validators = new Map<string, ResultValidator>();
		for (const { name, outputSchema } of (await client.listTools()).tools) {
			if (outputSchema) validators.set(name, ajv.getValidator(strictOutput(name, outputSchema)));
		}
		return validators;
	};
	const reading = read();
	outputs.set(client, reading);
	return reading;
}

/**
 * Calls a tool and gives its result, parsed, or `{ error }`. Every call of every test also checks B59's rule: a tool
 * with an outputSchema returns the text's data as structuredContent, every field named in the schema; an error, and any
 * other tool, returns none.
 *
 * @param client The client (connectMcp's or connectConfig's).
 * @param name The tool. For a name that isn't one's, only `{ error }` can come back.
 * @param args Its arguments, sent as they are.
 * @return A promise of the result, typed as the tool's handler gives it (Shown), or of `{ error }`.
 */
export async function call<Name extends MultiAccountTool>(
	client: Client,
	name: Name,
	args: ToolArgs & { account: "all" | string[] },
): Promise<AcrossReply<Name>>;
export async function call<Name extends ToolName>(client: Client, name: Name, args?: ToolArgs): Promise<Reply<Name>>;
export async function call(client: Client, name: string, args?: ToolArgs): Promise<Failure>;
export async function call(client: Client, name: string, args: ToolArgs = {}): Promise<unknown> {
	const validate = (await outputsOf(client)).get(name);
	const res = await client.callTool({ name, arguments: args });
	// The server answers with one text item.
	const { text } = (res.content as [TextContent])[0];
	if (res.isError || !validate) assert.equal(res.structuredContent, undefined, `${name}: no structuredContent`);
	else {
		assert.deepEqual(res.structuredContent, JSON.parse(text), `${name}: structuredContent is the text's data`);
		const { valid, errorMessage } = validate(res.structuredContent);
		assert.ok(valid, `${name}'s outputSchema names every field: ${errorMessage}`);
	}
	if (res.isError) return { error: text };
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/**
 * Escapes every character RegExp treats specially.
 *
 * @param s The text.
 * @return The text as a literal inside a RegExp.
 */
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `s` cut after 80 grapheme clusters (an emoji or an accented letter is never split), "..." marking a cut. */
function cut80(s: string): string {
	let n = 0;
	// The segments are found as the loop asks for them, so a long string is never split whole.
	for (const { index } of GRAPHEMES.segment(s)) {
		if (n++ === 80) return `${s.slice(0, index)}...`;
	}
	return s;
}

/**
 * An argument as a failure message shows it: a string JSON-quoted and a number or bigint as written (`-0` as -0, a
 * bigint with its n), each cut at 80 grapheme clusters before escaping; a boolean or undefined as itself. null,
 * arrays, objects, functions and symbols are shown only by kind: an object or function could carry a user toString
 * that throws while the message is built, and a symbol can't be put in a template string. String(v) is reached only
 * for undefined, number, bigint and boolean.
 *
 * @param v The argument.
 * @return What the message shows.
 */
export function showArg(v: unknown): string {
	if (typeof v === "string") return JSON.stringify(cut80(v));
	if (v === null) return "<null>";
	if (Array.isArray(v)) return "<array>";
	if (typeof v === "object" || typeof v === "function" || typeof v === "symbol") return `<${typeof v}>`;
	if (typeof v === "bigint") return `${cut80(String(v))}n`;
	if (typeof v === "number") return cut80(Object.is(v, -0) ? "-0" : String(v));
	return String(v);
}

/**
 * A description quotes a flagged result as `<field> of "<key>"`, where the key is the value up to its parenthetical
 * advice, " (…)" (src/lib/tools/common.ts's quotedKey). Pins that the tool's description quotes exactly one key for the field, and
 * that the key is the start of the value. Only for the 'flagged-deleted' entry of SOURCE_MESSAGES/OLD_DRAFT_MESSAGES:
 * the 'removed' and 'not-flagged' values are quoted by no description, and delete_email's permanent branch messages
 * are in no map.
 *
 * @param mcp The client.
 * @param tool The tool.
 * @param field The result's field.
 * @param value The field's whole value. As `field`, it is checked to be a string.
 */
export async function assertQuotesValue(mcp: Client, tool: string, field: unknown, value: unknown): Promise<void> {
	const found = (await mcp.listTools()).tools.find((t) => t.name === tool);
	assert.ok(found, `${tool} must be in the tool list`);
	assert.ok(
		typeof field === "string" && typeof value === "string",
		`${tool}: field and value must be strings, got field ${showArg(field)} and value ${showArg(value)}`,
	);
	const escaped = escapeRegExp(field);
	// Every tool of this server has a description (ToolDefinition).
	const hits = [...(found.description as string).matchAll(new RegExp(`${escaped} of "([^"]+)"`, "g"))];
	assert.equal(
		hits.length,
		1,
		`${tool}'s description must quote the flagged ${field} exactly once; found ${hits.length}: ${JSON.stringify(hits.map((m) => m[1]))}`,
	);
	const key = hits[0]?.[1];
	assert.ok(
		value.startsWith(`${key} (`),
		`${tool}: the quoted ${field} "${key}" is the real value up to " ("; got ${showArg(value)}`,
	);
}

/**
 * Every variable loadConfig reads. index.ts is started with none of them inherited from the developer's environment (an
 * ATTACHMENT_DIR there would create folders in a real one, an ALLOW_SEND or SIGNATURE_FILE could fail the run; R2.2,
 * DG5), then with the test's own settings. This module (for the other test files) and test/credentials.test.ts keep
 * the same list, and test/config.test.ts and test/credentials.test.ts each check it against src/lib/config.ts.
 */
export const SERVER_SETTINGS = [
	"IMAP_HOST",
	"IMAP_PORT",
	"IMAP_TLS",
	"IMAP_USER",
	"IMAP_PASSWORD",
	"IMAP_PASSWORD_CREDENTIAL",
	"IMAP_TLS_REJECT_UNAUTHORIZED",
	"IMAP_REQUIRE_TLS",
	"IMAP_CONNECTION_TIMEOUT",
	"IMAP_AUTH_TIMEOUT",
	"IMAP_SOCKET_TIMEOUT",
	"SMTP_HOST",
	"SMTP_PORT",
	"SMTP_SECURE",
	"SMTP_USER",
	"SMTP_PASSWORD",
	"SMTP_PASSWORD_CREDENTIAL",
	"SMTP_TLS_REJECT_UNAUTHORIZED",
	"SMTP_REQUIRE_TLS",
	"EMAIL_FROM",
	"SEND_AS",
	"REPLY_FROM_ALIAS",
	"SEND_LIMIT",
	"AUDIT_LOG_DIR",
	"ALLOW_SEND",
	"ALLOW_PERMANENT_DELETE",
	"SMTP_SAVE_SENT",
	"IMAP_DRAFTS_FOLDER",
	"IMAP_SENT_FOLDER",
	"IMAP_TRASH_FOLDER",
	"MOVE_TARGETS",
	"MAX_BODY_CHARS",
	"SIGNATURE_FILE",
	"ATTACHMENT_DIR",
	"PDF_TEXT",
	"MAX_ATTACHMENT_BYTES",
	"MAX_RECEIVED_BYTES",
	"IMAP_TOOLS",
	"IMAP_ACCOUNTS_FILE",
	"IMAP_STATE_DIR",
	"IGNORE_SENDERS",
	"HIDE_AUTOMATED",
	"AUTHSERV_ID",
	"SPAM_HEADERS",
	"IMAP_LOG_LEVEL",
	"IMAP_LOG_FILE",
	"IMAP_LOG_CONTENT",
];

/**
 * process.env without SERVER_SETTINGS or a numbered account variable (IMAP_<n>_..., B21), then `settings`: the
 * environment index.ts is started with.
 *
 * @param settings The server's settings.
 * @return The environment.
 */
export const indexEnv = (settings: Record<string, string>): Record<string, string> => ({
	...Object.fromEntries(
		Object.entries(process.env).filter(
			// process.env has no undefined value: only its type does.
			(entry): entry is [string, string] => !SERVER_SETTINGS.includes(entry[0]) && !/^IMAP_\d+_/i.test(entry[0]),
		),
	),
	...settings,
});

/**
 * The settings of one account on a mock server.
 *
 * @param imapPort The mock IMAP server's port.
 * @param extra More settings, or others in place of these.
 * @return The settings, as environment variables.
 */
export function envFor(imapPort: number, extra: Record<string, string> = {}): Record<string, string> {
	return {
		IMAP_HOST: "127.0.0.1",
		IMAP_PORT: String(imapPort),
		IMAP_TLS: "false",
		IMAP_USER: "testuser",
		IMAP_PASSWORD: "testpass",
		// The mock servers run without TLS, so both are off here. The 'STARTTLS required' tests start from
		// tlsEnv(envFor(...)), which drops them, and name any they set.
		IMAP_REQUIRE_TLS: "false",
		SMTP_REQUIRE_TLS: "false",
		EMAIL_FROM: "Me <me@example.com>",
		...extra,
	};
}

/**
 * The B10 tests' send settings for a capturing SMTP server.
 *
 * @param smtp The server (startSmtp's), or anything with its port.
 * @return The settings, as environment variables.
 */
export const sendEnv = (smtp: { port: number }): Record<string, string> => ({
	ALLOW_SEND: "true",
	SMTP_HOST: "127.0.0.1",
	SMTP_PORT: String(smtp.port),
	SMTP_SECURE: "false",
	SMTP_SAVE_SENT: "true",
});
