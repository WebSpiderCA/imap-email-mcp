// Test support: the MCP client connected in-process to the server, the environment it is started with, and the helpers
// that call tools and check what they say.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../src/lib/config.ts";
import { createServer } from "../../src/lib/server.ts";
import { accountReads } from "../../src/lib/tools/read.ts";

/**
 * The entry point the startup tests start: src/index.ts, or the file IMAP_MCP_ENTRY names (relative to the working
 * directory), so CI runs the same tests against the built dist/index.js (B28).
 */
export const INDEX_PATH = process.env.IMAP_MCP_ENTRY
	? resolve(process.env.IMAP_MCP_ENTRY)
	: fileURLToPath(new URL("../../src/index.ts", import.meta.url));

export const connectMcp = (env) => connectConfig(loadConfig(env));

/** The MCP client connected in-process to a server made from `config` (a test may set a test-only limit on it first). */
export async function connectConfig(config) {
	const server = createServer(config);
	const client = new Client({ name: "test", version: "1.0.0" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(a), client.connect(b)]);
	return client;
}

/** A copy of a JSON Schema whose objects take no field they don't name. */
function closed(schema) {
	if (Array.isArray(schema)) return schema.map(closed);
	if (schema === null || typeof schema !== "object") return schema;
	const copy = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, closed(value)]));
	return copy.type === "object" ? { ...copy, additionalProperties: false } : copy;
}

/**
 * A tool's outputSchema with every field a result may have named. With one account, `account: "all"` is accepted but
 * isn't in the tool list, so its `accounts` isn't in the schema either: it is added here, each entry checked as the
 * account's own result.
 */
function strictOutput({ name, outputSchema }) {
	const { properties } = outputSchema;
	// accountReads' tools are the ones that read several accounts.
	if (properties.accounts || !Object.hasOwn(accountReads, name)) return closed(outputSchema);
	const text = { type: "string" };
	const entry = { type: "object", properties: { account: text, ...properties, error: text, not_read: text } };
	const across = {
		accounts: { type: "array", items: { ...entry, required: ["account"] } },
		accounts_failed: { type: "array", items: text },
		result_limit_reached: { const: true },
	};
	return closed({ ...outputSchema, properties: { ...properties, ...across } });
}

/** Each client's tools with an outputSchema: a promise of a Map of the tool's name to its strictOutput's validator. */
const outputs = new WeakMap();

/** The client's outputs. Listing the tools also makes the SDK's client check every later result, as a real one does. */
function outputsOf(client) {
	if (!outputs.has(client)) {
		const ajv = new AjvJsonSchemaValidator();
		const read = async () =>
			new Map(
				(await client.listTools()).tools
					.filter((t) => t.outputSchema)
					.map((t) => [t.name, ajv.getValidator(strictOutput(t))]),
			);
		outputs.set(client, read());
	}
	return outputs.get(client);
}

/**
 * Calls a tool and gives its result, parsed, or `{ error }`. Every call of every test also checks B59's rule: a tool
 * with an outputSchema returns the text's data as structuredContent, every field named in the schema; an error, and any
 * other tool, returns none.
 */
export async function call(client, name, args = {}) {
	const validate = (await outputsOf(client)).get(name);
	const res = await client.callTool({ name, arguments: args });
	const text = res.content[0].text;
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

/** `s` as a literal inside a RegExp: every character RegExp treats specially is escaped. */
export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `s` cut after 80 grapheme clusters (an emoji or an accented letter is never split), "..." marking a cut. */
function cut80(s) {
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
 */
export function showArg(v) {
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
 */
export async function assertQuotesValue(mcp, tool, field, value) {
	const found = (await mcp.listTools()).tools.find((t) => t.name === tool);
	assert.ok(found, `${tool} must be in the tool list`);
	assert.ok(
		typeof field === "string" && typeof value === "string",
		`${tool}: field and value must be strings, got field ${showArg(field)} and value ${showArg(value)}`,
	);
	const escaped = escapeRegExp(field);
	const hits = [...found.description.matchAll(new RegExp(`${escaped} of "([^"]+)"`, "g"))];
	assert.equal(
		hits.length,
		1,
		`${tool}'s description must quote the flagged ${field} exactly once; found ${hits.length}: ${JSON.stringify(hits.map((m) => m[1]))}`,
	);
	const key = hits[0][1];
	assert.ok(
		value.startsWith(`${key} (`),
		`${tool}: the quoted ${field} "${key}" is the real value up to " ("; got ${showArg(value)}`,
	);
}

/**
 * Every variable loadConfig reads. index.ts is started with none of them inherited from the developer's environment (an
 * ATTACHMENT_DIR there would create folders in a real one, an ALLOW_SEND or SIGNATURE_FILE could fail the run; R2.2,
 * DG5), then with the test's own settings. This module (for the other test files) and test/credentials.test.js keep
 * the same list, and test/config.test.js and test/credentials.test.js each check it against src/lib/config.ts.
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
	"ALLOW_SEND",
	"ALLOW_PERMANENT_DELETE",
	"SMTP_SAVE_SENT",
	"IMAP_DRAFTS_FOLDER",
	"IMAP_SENT_FOLDER",
	"IMAP_TRASH_FOLDER",
	"MAX_BODY_CHARS",
	"SIGNATURE_FILE",
	"ATTACHMENT_DIR",
	"MAX_ATTACHMENT_BYTES",
	"MAX_RECEIVED_BYTES",
	"IMAP_TOOLS",
	"IMAP_ACCOUNTS_FILE",
	"IMAP_STATE_DIR",
	"IGNORE_SENDERS",
	"HIDE_AUTOMATED",
	"IMAP_LOG_LEVEL",
	"IMAP_LOG_FILE",
	"IMAP_LOG_CONTENT",
];

/**
 * process.env without SERVER_SETTINGS or a numbered account variable (IMAP_<n>_..., B21), then `settings`: the
 * environment index.ts is started with.
 */
export const indexEnv = (settings) => ({
	...Object.fromEntries(
		Object.entries(process.env).filter(([k]) => !SERVER_SETTINGS.includes(k) && !/^IMAP_\d+_/i.test(k)),
	),
	...settings,
});

export function envFor(imapPort, extra = {}) {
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

/** The B10 tests' send settings for a capturing SMTP server. */
export const sendEnv = (smtp) => ({
	ALLOW_SEND: "true",
	SMTP_HOST: "127.0.0.1",
	SMTP_PORT: String(smtp.port),
	SMTP_SECURE: "false",
	SMTP_SAVE_SENT: "true",
});
