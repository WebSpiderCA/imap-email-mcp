// B106: a reply or a forward adds its prefix only where the subject has none of its kind, also in German.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { trimText } from "../src/lib/trim.ts";
import type { MockImapServer } from "./support/hoodiecrow.ts";
import { call, connectMcp, envFor } from "./support/mcp.ts";
import { hoodiecrow } from "./support/mocks.ts";

/** Each original's subject, then a reply's and a forward's. */
const SUBJECTS: [subject: string, reply: string, forward: string][] = [
	["Budget", "Re: Budget", "Fwd: Budget"],
	["Re: Budget", "Re: Budget", "Fwd: Re: Budget"],
	["AW: Budget", "AW: Budget", "Fwd: AW: Budget"],
	["aw : Budget", "aw : Budget", "Fwd: aw : Budget"],
	["SV: Budget", "SV: Budget", "Fwd: SV: Budget"],
	["Antw: Budget", "Antw: Budget", "Fwd: Antw: Budget"],
	["WG: Budget", "Re: WG: Budget", "WG: Budget"],
	["Wg : Budget", "Re: Wg : Budget", "Wg : Budget"],
	["Fw: Budget", "Re: Fw: Budget", "Fw: Budget"],
	["FWD : Budget", "Re: FWD : Budget", "FWD : Budget"],
	["Law: Budget", "Re: Law: Budget", "Fwd: Law: Budget"],
	["AW Budget: x", "Re: AW Budget: x", "Fwd: AW Budget: x"],
];

describe("subjects that have a prefix already (B106)", () => {
	let imap: MockImapServer;
	let mcp: Client;

	before(async () => {
		const messages = SUBJECTS.map(([subject], i) => ({
			raw: `From: ann@example.com\r\nTo: me@example.com\r\nSubject: ${subject}\r\nMessage-ID: <s${i}@example.com>\r\n\r\nx`,
		}));
		const linked = {
			raw: "From: bob@example.com\r\nSubject: WG: AW: Plan\r\nMessage-ID: <w@example.com>\r\nReferences: <p@example.com>\r\n\r\nx",
		};
		const plan = { raw: "From: ann@example.com\r\nSubject: Plan\r\nMessage-ID: <p@example.com>\r\n\r\nx" };
		const folders = { Drafts: {}, Sent: {}, Trash: {} };
		const storage = { INBOX: { messages: [...messages, plan, linked] }, "": { separator: "/", folders } };
		imap = hoodiecrow({ storage, plugins: ["UIDPLUS"] });
		await new Promise<void>((resolve) => imap.listen(0, "127.0.0.1", resolve));
		mcp = await connectMcp(envFor(imap.address().port));
	});
	after(async () => {
		await mcp?.close();
		await new Promise<void>((resolve) => imap.close(resolve));
	});

	/** The subject of a draft made with these arguments. */
	const draftSubject = async (args: Record<string, unknown>): Promise<unknown> => {
		const { uid, error } = await call(mcp, "create_draft", { body: "x", reply_to_latest: false, ...args });
		assert.equal(error, undefined);
		return (await call(mcp, "get_draft", { uid })).subject;
	};

	for (const [i, [subject, reply, forward]] of SUBJECTS.entries()) {
		it(`"${subject}" gives "${reply}" and "${forward}"`, async () => {
			assert.equal(await draftSubject({ reply_to_uid: i + 1 }), reply);
			assert.equal(
				await draftSubject({ forward_uid: i + 1, to: "bob@example.com", reply_to_latest: undefined }),
				forward,
			);
		});
	}

	it("trim cuts nothing from a forward with WG:, as with FW:", () => {
		const text =
			"Zur Info.\n\nFrom: Ann <ann@example.com>\nSent: Monday, 5 January 2026 10:00\nSubject: Budget\n\nThe figures.";
		for (const subject of ["FW: Budget", "WG: Budget", "[EXTERN] wg : Budget"])
			assert.deepEqual([trimText(text, { subject }).text, subject], [text, subject]);
		assert.equal(trimText(text, { subject: "AW: Budget" }).text.trim(), "Zur Info.");
	});

	it("get_thread takes WG: for the same subject", async () => {
		const thread = await call(mcp, "get_thread", { uid: SUBJECTS.length + 1 });
		assert.deepEqual([thread.error, thread.total], [undefined, 2]);
	});
});
