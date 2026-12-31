// B82: download_attachment with inline: true gives an attached image in the result, and writes no file.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MAX_IMAGE_BYTES } from "../src/lib/attachmentContent.ts";
import type { ToolArgs } from "../src/types/index.ts";
import type { MockImapServer, MockMessage } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { attachmentRoot, hoodiecrow, mime, recordCommands } from "./support/mocks.ts";

/** The start of each kind of image, and a few bytes after it: nothing here decodes them. */
const IMAGES = {
	"image/png": Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\xff\x00", "latin1"),
	"image/jpeg": Buffer.from("\xff\xd8\xff\xe0\0\x10JFIF\0\x80", "latin1"),
	"image/gif": Buffer.from("GIF89a\x01\0\x01\0\x80", "latin1"),
	"image/webp": Buffer.from("RIFF\x24\0\0\0WEBPVP8 \xfe", "latin1"),
};

/** An attached file: its bytes in base64, in lines as an email has them. */
const file = (type: string, name: string, bytes: Buffer, disposition = "attachment"): string =>
	`Content-Type: ${type}; name="${name}"\r\nContent-Disposition: ${disposition}; filename="${name}"\r\n` +
	`Content-ID: <${name}>\r\nContent-Transfer-Encoding: base64\r\n\r\n${bytes.toString("base64").replace(/.{76}/g, "$&\r\n")}`;

/** An email with these parts after its text. */
const mail = (type: string, parts: string[]): MockMessage => ({
	raw: `From: ann@example.com\r\nSubject: s\r\nMessage-ID: <${parts.length}@example.com>\r\n${mime(type, ["Content-Type: text/html\r\n\r\n<p>hello</p>", ...parts])}`,
});

/** An SVG with a script in it. */
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

/** A PNG of this many bytes. */
const png = (size: number): Buffer => Buffer.concat([IMAGES["image/png"], Buffer.alloc(size)], size);

/** The emails: UID 1 has an image of each kind, 2 what isn't given, 3 an embedded one, 4 the largest and one byte more. */
const MESSAGES = [
	mail(
		"mixed",
		Object.entries(IMAGES).map(([type, bytes], i) => file(type, `${i}.bin`, bytes)),
	),
	mail("mixed", [
		file("image/svg+xml", "a.svg", SVG),
		file("image/png", "b.png", SVG),
		file("application/pdf", "c.pdf", IMAGES["image/png"]),
		file("application/octet-stream", "d.gif", IMAGES["image/gif"]),
		file("image/jpeg", "e.jpg", IMAGES["image/png"]),
		file("image/webp", "f.webp", Buffer.from("RIFF\x24\0\0\0WAVEfmt ", "latin1")),
		file("image/png", "g.png", Buffer.alloc(0)),
	]),
	mail("related", [file("image/png", "logo.png", IMAGES["image/png"], "inline")]),
	mail("mixed", [
		file("image/png", "most.png", png(MAX_IMAGE_BYTES)),
		file("image/png", "over.png", png(MAX_IMAGE_BYTES + 1)),
		file("image/png", "far.png", png(2 * MAX_IMAGE_BYTES)),
	]),
];

/** One call, as the client gets it: call() reads only the text. */
const raw = async (mcp: Client, args: ToolArgs): Promise<CallToolResult> =>
	(await mcp.callTool({ name: "download_attachment", arguments: { inline: true, ...args } })) as CallToolResult;

describe("an attached image in the result (B82)", () => {
	const root = attachmentRoot();
	const commands: string[] = [];
	let imap: MockImapServer;
	let port: number;
	/** Without ATTACHMENT_DIR, and with it. */
	let bare: Client;
	let mcp: Client;

	before(async () => {
		imap = hoodiecrow({
			storage: { INBOX: { messages: MESSAGES } },
			plugins: [recordCommands(["UID FETCH", "SELECT", "UID STORE"], commands)],
		});
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		({ port } = imap.address());
		bare = await connectMcp(envFor(port));
		mcp = await connectMcp(envFor(port, { ATTACHMENT_DIR: root.dir }));
	});
	after(async () => {
		await bare.close();
		await mcp.close();
		await new Promise<void>((resolve) => imap.close(resolve));
		rmSync(root.base, { recursive: true, force: true });
	});

	it("is given with its type and its bytes as they are, with and without ATTACHMENT_DIR", async () => {
		commands.length = 0;
		for (const client of [bare, mcp]) {
			for (const [index, [mimeType, bytes]] of Object.entries(IMAGES).entries()) {
				const { content, isError } = await raw(client, { uid: 1, index });
				assert.ok(!isError, JSON.stringify(content));
				assert.equal(content.length, 2);
				const [text, image] = content;
				assert.ok(text?.type === "text" && image?.type === "image");
				assert.deepEqual(JSON.parse(text.text), {
					index,
					filename: `${index}.bin`,
					content_type: mimeType,
					size: bytes.length,
					inline: true,
				});
				assert.equal(image.mimeType, mimeType);
				assert.deepEqual(Buffer.from(image.data, "base64"), bytes);
			}
		}
		assert.deepEqual(existsSync(join(root.dir, "received")) ? readdirSync(join(root.dir, "received")) : [], []);
		assert.ok(commands.length > 0);
		assert.deepEqual(
			commands.filter((c) => !/ UID FETCH .*BODY(?:STRUCTURE|\.PEEK)/i.test(c)),
			[],
			"the folder is opened read-only, and nothing is marked as read",
		);
	});

	it("is what its bytes are, whatever its declared type says", async () => {
		for (const [index, mimeType] of [
			[3, "image/gif"],
			[4, "image/png"],
		] as const) {
			const { content } = await raw(bare, { uid: 2, index });
			const image = content[1];
			assert.equal(image?.type === "image" && image.mimeType, mimeType);
		}
	});

	it("is refused when it is an SVG, another file, or not the image it says it is; without inline it is saved", async () => {
		const only = "inline: true gives only PNG, JPEG, GIF and WebP images";
		const bytes = "but its bytes are no such image";
		for (const [index, why] of [
			[0, "is image/svg+xml"],
			[1, `says it is image/png, ${bytes}`],
			[2, "is application/pdf"],
			[5, `says it is image/webp, ${bytes}`],
			[6, `says it is image/png, ${bytes}`],
		] as const) {
			const { error } = await call(mcp, "download_attachment", { uid: 2, index, inline: true });
			assert.equal(error, `Error: Attachment ${index} of UID 2 ${why}: ${only}`);
		}
		const [saved] = await call(mcp, "download_attachment", { uid: 2, index: 0 });
		assert.equal(saved?.saved_as, "received/a.svg");
	});

	it("can be one that the email shows in its text", async () => {
		const { content } = await raw(bare, { uid: 3, index: 0 });
		assert.equal(content[1]?.type, "image");
	});

	it("is at most 5 MiB; one that is clearly larger isn't fetched", async () => {
		const { content } = await raw(bare, { uid: 4, index: 0 });
		const image = content[1];
		assert.equal(image?.type === "image" && Buffer.from(image.data, "base64").length, MAX_IMAGE_BYTES);
		const most = `the most that inline: true gives is ${MAX_IMAGE_BYTES} bytes`;
		assert.equal(
			(await call(bare, "download_attachment", { uid: 4, index: 1, inline: true })).error,
			`Error: Attachment 1 of UID 4 is over ${MAX_IMAGE_BYTES} bytes; ${most}`,
		);
		commands.length = 0;
		const { error } = await call(bare, "download_attachment", { uid: 4, index: 2, inline: true });
		assert.match(error, new RegExp(`^Error: Attachment 2 of UID 4 is about 104\\d{5} bytes; ${most}$`));
		assert.ok(commands.length > 0 && !commands.some((c) => /BODY/i.test(c.replace("BODYSTRUCTURE", ""))));
	});

	it("needs index and true or false, and an index that is there", async () => {
		assert.equal(
			(await call(bare, "download_attachment", { uid: 1, inline: true })).error,
			"Error: inline: true needs index: the attachment's index in get_email's attachments",
		);
		assert.equal(
			(await call(bare, "download_attachment", { uid: 1, index: 0, inline: "yes" })).error,
			"Error: inline must be true or false",
		);
		assert.match((await call(bare, "download_attachment", { uid: 1, index: 9, inline: true })).error, /index/);
	});

	it("saves as before with inline: false", async () => {
		const [saved] = await call(mcp, "download_attachment", { uid: 1, index: 0, inline: false });
		assert.equal(saved?.saved_as, "received/0.bin");
		assert.match(
			(await call(bare, "download_attachment", { uid: 1, index: 0, inline: false })).error,
			/^Error: Attachments are disabled on this server/,
		);
	});

	it("with several accounts, is given for one without ATTACHMENT_DIR too", async (t) => {
		const account = (i: number, extra: Record<string, string>): Record<string, string> =>
			Object.fromEntries(
				Object.entries({
					NAME: `account${i}`,
					HOST: "127.0.0.1",
					PORT: String(port),
					TLS: "false",
					REQUIRE_TLS: "false",
					USER: "testuser",
					PASSWORD: "testpass",
					...extra,
				}).map(([key, value]) => [`IMAP_${i}_${key}`, value]),
			);
		const two = await connectMcp({ ...account(1, { ATTACHMENT_DIR: root.dir }), ...account(2, {}) });
		t.after(() => two.close());
		const { content } = await raw(two, { account: "account2", uid: 1, index: 0 });
		const [text, image] = content;
		assert.equal(text?.type === "text" && (JSON.parse(text.text) as { account: string }).account, "account2");
		assert.equal(image?.type, "image");
		assert.match(
			(await call(two, "download_attachment", { account: "account2", uid: 1, index: 0 })).error,
			/^Error: Attachments are not set up for account "account2"/,
		);
	});
});
