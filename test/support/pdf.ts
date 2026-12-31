// Test support: PDFs put together by hand, so that a test shows what is in them.
import { deflateSync } from "node:zlib";

/** An object of a PDF: its text, or a stream's dictionary entries and bytes. */
type PdfObject = string | { entries: string; data: Buffer };

/** A PDF of these objects, the first of which is the catalog; `trailer` is added to its trailer. */
export function pdfOf(objects: readonly PdfObject[], trailer = ""): Buffer {
	const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
	let length = parts[0]?.length ?? 0;
	const starts: number[] = [];
	const add = (part: Buffer): void => {
		parts.push(part);
		length += part.length;
	};
	for (const [i, object] of objects.entries()) {
		starts.push(length);
		add(Buffer.from(`${i + 1} 0 obj\n`));
		if (typeof object === "string") add(Buffer.from(object));
		else {
			add(Buffer.from(`<<${object.entries}/Length ${object.data.length}>>\nstream\n`));
			add(object.data);
			add(Buffer.from("\nendstream"));
		}
		add(Buffer.from("\nendobj\n"));
	}
	const table = starts.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("");
	add(
		Buffer.from(
			`xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${table}trailer\n<</Size ${starts.length + 1}/Root 1 0 R${trailer}>>\n` +
				`startxref\n${length}\n%%EOF`,
		),
	);
	return Buffer.concat(parts);
}

/** The objects of a PDF with these pages, each its lines of text; a page without lines has none, as a scan's. */
export function pagesOf(pages: readonly (readonly string[])[]): PdfObject[] {
	const FIRST = 4;
	const kids = pages.map((_, i) => `${FIRST + 2 * i} 0 R`).join(" ");
	return [
		"<</Type/Catalog/Pages 2 0 R>>",
		`<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>`,
		"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
		...pages.flatMap((lines, i): PdfObject[] => [
			`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${FIRST + 2 * i + 1} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`,
			{
				entries: "/Filter/FlateDecode",
				data: deflateSync(
					lines.length ? `BT /F1 12 Tf 72 700 Td ${lines.map((l) => `(${l}) Tj`).join(" 0 -20 Td ")} ET` : "",
				),
			},
		]),
	];
}

/** A PDF whose second page unpacks to `mib` MiB of blanks, from about a thousandth of that. */
export function swellingPdf(mib: number): Buffer {
	const objects = pagesOf([["First"], [], ["Third"]]);
	const page = objects.findIndex((object, i) => i > 5 && typeof object !== "string");
	objects[page] = { entries: "/Filter/FlateDecode", data: deflateSync(Buffer.alloc(mib * 1024 * 1024, " ")) };
	return pdfOf(objects);
}
