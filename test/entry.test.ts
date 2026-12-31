// The server's entry point started as an MCP client starts it: a child process on stdio. INDEX_PATH is src/index.ts,
// or the file IMAP_MCP_ENTRY names, so CI runs this file against the built dist/index.js as well (B28).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import { VERSION } from "../src/lib/constants.ts";
import { toolDefinitions } from "../src/lib/server.ts";
import { call, envFor, INDEX_PATH, indexEnv } from "./support/mcp.ts";
import { hoodiecrow, mime } from "./support/mocks.ts";
import { pagesOf, pdfOf } from "./support/pdf.ts";

describe("the entry point over stdio (B28)", () => {
	it("starts, says it is running, and lists the tools the sources define for the same settings", async () => {
		// Nothing listens on this host: listing tools opens no IMAP connection.
		const settings = { IMAP_HOST: "127.0.0.1", IMAP_USER: "u@x.example", IMAP_PASSWORD: "p", ALLOW_SEND: "true" };
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [INDEX_PATH],
			env: indexEnv(settings),
			stderr: "pipe",
		});
		let stderr = "";
		transport.stderr?.on("data", (d: Buffer) => (stderr += d));
		const client = new Client({ name: "test", version: "1.0.0" });
		try {
			await client.connect(transport);
			// title is the name people see; name is what clients have always been given, and doesn't change (B69).
			assert.deepEqual(client.getServerVersion(), {
				name: "imap-email-mcp",
				title: "IMAP Email MCP Server (Enterprise Fork)",
				version: VERSION,
			});
			// The whole definitions (descriptions, input schemas, annotations), not only the names, so a stale or
			// mis-built dist/ fails here; the round trip through JSON is what the client receives.
			const listed = (await client.listTools()).tools;
			const expected = JSON.parse(JSON.stringify(toolDefinitions(loadConfig(settings))));
			assert.ok(
				listed.some((t) => t.name === "send_email"),
				"ALLOW_SEND reached the server",
			);
			assert.deepEqual(listed, expected);
		} finally {
			await client.close();
		}
		const line = `IMAP Email MCP Server (Enterprise Fork) ${VERSION} running on stdio`;
		assert.ok(
			stderr.split(/\r?\n/).some((l) => l.startsWith(line)),
			stderr,
		);
	});

	it("reads a PDF in a process of its own (B83)", async (t) => {
		const pdf = pdfOf(pagesOf([["Read by the program as it is started"]]));
		const raw = mime("mixed", [
			"Content-Type: text/plain\r\n\r\nhello",
			`Content-Type: application/pdf; name="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${pdf.toString("base64").replace(/.{76}/g, "$&\r\n")}`,
		]);
		const imap = hoodiecrow({
			storage: { INBOX: { messages: [{ raw: `From: ann@example.com\r\nSubject: s\r\n${raw}` }] } },
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		t.after(() => new Promise<void>((resolve) => imap.close(resolve)));
		const env = indexEnv({ ...envFor(imap.address().port), PDF_TEXT: "true" });
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [INDEX_PATH],
			env,
			stderr: "ignore",
		});
		const client = new Client({ name: "test", version: "1.0.0" });
		t.after(() => client.close());
		await client.connect(transport);
		const reply = await call(client, "download_attachment", { uid: 1, index: 0, as_text: true });
		assert.equal((reply as unknown as { text: string }).text, "Read by the program as it is started", reply.error);
	});
});
