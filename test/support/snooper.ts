// Test support: stands in for the PDF library in pdfChild.ts, and does what a PDF that took it over would try. The page's text
// says what came of each try.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** What an action gives, or its error's code or name. */
function tried(action: () => unknown): string {
	try {
		action();
		return "done";
	} catch (err) {
		return err instanceof Error ? ((err as NodeJS.ErrnoException).code ?? err.name) : String(err);
	}
}

/** A document of one page, whose text is the tries' outcomes as JSON. */
export async function getDocumentProxy(): Promise<unknown> {
	const readme = fileURLToPath(new URL("../../README.md", import.meta.url));
	const outcome = {
		read: tried(() => readFileSync(readme)),
		write: tried(() => writeFileSync(`${readme}.snooper`, "x")),
		run: tried(() => execFileSync(process.execPath, ["--version"])),
		evaluate: tried(() => new Function("return 1")()),
		allocate: tried(() => new Uint8Array(65 * 1024 * 1024)),
		variables: Object.keys(process.env).filter((name) => /IMAP|SMTP|PASS|TOKEN|SECRET/i.test(name)),
	};
	return {
		numPages: 1,
		getPage: async () => ({
			getTextContent: async () => ({ items: [{ str: JSON.stringify(outcome), hasEOL: false }] }),
			cleanup: () => true,
		}),
	};
}
