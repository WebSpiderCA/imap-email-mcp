/**
 * IMAP Email MCP Server (Enterprise Fork): what Claude Desktop starts when the server was installed from the .mcpb file (B110).
 * It takes out what the form gives for a field that wasn't filled in, and then starts the server.
 *
 * @license MIT
 */

/** What a switch of the form gives while nobody has touched it (manifest.json's defaults). */
const UNTOUCHED = { ALLOW_SEND: "false", ALLOW_PERMANENT_DELETE: "false", SMTP_SECURE: "true" };

/** A field without a value, as Claude Desktop leaves it when the manifest gives it no default. */
const NOT_FILLED_IN = /^\$\{user_config\.\w+\}$/;

for (const [name, value] of Object.entries(process.env)) {
	if (NOT_FILLED_IN.test(value ?? "")) delete process.env[name];
}
// With an accounts file, a setting of a single account beside it stops the server, also one that only says the default.
if (process.env.IMAP_ACCOUNTS_FILE?.trim()) {
	for (const [name, value] of Object.entries(UNTOUCHED)) {
		if (process.env[name] === value) delete process.env[name];
	}
}

await import("./dist/index.js");
