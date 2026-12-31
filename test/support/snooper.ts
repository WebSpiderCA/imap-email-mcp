// Test support: stands in for the PDF library in pdfChild.ts, and does what a PDF that took it over would try. The page's text
// says what came of each try.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** More than one block may have. */
const LARGE = 65 * 1024 * 1024;

/** Kinds of blocks of bytes. */
const BLOCKS = ["ArrayBuffer", "SharedArrayBuffer", "Uint8Array", "Uint8ClampedArray", "Float64Array"];

/** Their constructors, by name. */
type Blocks = Record<string, new (size: number) => unknown>;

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
	console.log("a note of the library");
	const readme = fileURLToPath(new URL("../../README.md", import.meta.url));
	const globals = globalThis as unknown as Blocks;
	const outcome = {
		read: tried(() => readFileSync(readme)),
		write: tried(() => writeFileSync(`${readme}.snooper`, "x")),
		run: tried(() => execFileSync(process.execPath, ["--version"])),
		evaluate: tried(() => new Function("return 1")()),
		allocate: BLOCKS.map((name) => tried(() => Reflect.construct(globals[name] as Blocks[string], [LARGE]))),
		allocateOtherwise: [
			tried(() => new (new Uint8Array(1).constructor as Uint8ArrayConstructor)(LARGE)),
			tried(() => new Uint8Array({ length: LARGE })),
			tried(() => Reflect.construct(ArrayBuffer, [1, { maxByteLength: LARGE }])),
			tried(() => Buffer.alloc(LARGE)),
			typeof globals.WebAssembly,
		],
		allocateOften: tried(() => Array.from({ length: 20 }, () => new Uint8Array(60 * 1024 * 1024))),
		allocateSmall: tried(() => new Uint8Array(new ArrayBuffer(8)).slice(1)),
		unpack: typeof process.getBuiltinModule,
		variables: Object.keys(process.env),
	};
	return {
		numPages: 1,
		getPage: async () => ({
			getTextContent: async () => ({ items: [{ str: JSON.stringify(outcome), hasEOL: false }] }),
			cleanup: () => true,
		}),
	};
}
