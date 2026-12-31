/**
 * IMAP Email MCP Server (Enterprise Fork): trimmed reading (B26, D33): what every reply repeats cut from a message's
 * plain text (the quoted history, Outlook's header blocks, a signature, a mobile footer), with what was cut counted.
 * The text is the sender's, untrusted: the rules only ever cut from the one message they are given, so a message that
 * makes itself look trimmed hides only its own text.
 *
 * @license MIT
 */

/** What a rule cuts, as trimText counts it: the keys of its `cut`, and of trimFields' `trimmed`. */
type CutKind = "quoted" | "header_block" | "signature" | "footer";

/** The characters each rule cut (UTF-16 code units, as get_email's windows count). */
type TrimCut = Record<CutKind, number>;

/** Why a text came back whole (trimText's `trim_skipped`, as get_email and get_thread give it back). */
type TrimSkipReason = "a forwarded message" | "too long to trim" | "nothing would be left";

/**
 * trimText's result: the text trimmed (no `trim_skipped`), or the text whole, nothing counted, with the reason it was
 * not trimmed.
 */
type TrimResult =
	| { text: string; cut: TrimCut; kept_inline_quotes: boolean; trim_skipped?: never }
	| { text: string; cut: Record<CutKind, 0>; kept_inline_quotes: false; trim_skipped: TrimSkipReason };

/** What trimText reads of its options: the message's subject, any value (read with `String()`). */
type TrimOptions = { subject?: unknown };

/**
 * trimFields' result, as get_email and get_thread's include_text give it: the non-zero counts, the whole text's
 * length, and `kept_inline_quotes` and `trim_skipped` only when they say something.
 */
type TrimFields = {
	trimmed: Partial<TrimCut>;
	text_untrimmed_chars: number;
	kept_inline_quotes?: true;
	trim_skipped?: TrimSkipReason;
};

/** One line of the text: `raw` with its line ending (so the rows join back to the text), `line` without. */
type Row = { raw: string; line: string };

/** Rule 2's trailing quote, in rows (0-based): `start`, the first row cut, to `end`, the first row after the cut. */
type QuoteSpan = [start: number, end: number];

/** The most lines after a sign-off that a signature may hold (rule 3), and the most characters of each. */
const MAX_SIGN_OFF_LINES = 4;

const MAX_SIGN_OFF_LINE_CHARS = 40;

/** The longest line read as an attribution ("On … wrote:") or a footer; a longer one is the sender's text. */
const MAX_MARKER_LINE_CHARS = 400;

const MAX_FOOTER_LINE_CHARS = 80;

/** The most signatures rule 2 looks past below a trailing quote. */
const MAX_TAIL_PASSES = 4;

/**
 * The longest text trimmed, in characters (as long as include_text's largest source): the rules hold a row per line,
 * tens of bytes each, so a longer text (up to get_email's 50 MiB of short lines) comes back whole, trim_skipped.
 */
export const MAX_TRIM_CHARS = 1024 * 1024;

/** A forwarded message's marker (Gmail's and Apple Mail's): from it on, the forwarded text is the content. */
const FORWARD_MARKER = /^[ \t]*(?:-{2,}[ \t]*Forwarded message[ \t]*-{2,}|Begin forwarded message:)[ \t]*$/i;

/**
 * A subject that says the message is a forward (Fwd:, Fw:, German WG:), as Outlook's forwards say it: they have no marker. Up to 5
 * bracketed tags of at most 40 characters each may come first, as a mail gateway or a list adds them ("[EXTERNAL] FW:",
 * "[ext] Fwd:"; 2.3 audit, RS3). A tag can't hold "]", so each ends at one place, and the work is bounded by the caps.
 */
const FORWARD_SUBJECT = /^[ \t]*(?:\[[^\]\r\n]{0,40}\][ \t]*){0,5}(?:fwd?|wg)[ \t]*:/i;

/** Rule 1: Outlook's and other clients' header blocks above the message replied to. */
const ORIGINAL_MESSAGE = /^[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}[ \t]*$/i;

const HEADER_FROM = /^[ \t]*\*?From:\*?[ \t]/i;

const HEADER_SENT = /^[ \t]*\*?(?:Sent|Date):\*?(?:[ \t]|$)/i;

const HEADER_SUBJECT = /^[ \t]*\*?Subject:\*?(?:[ \t]|$)/i;

/** The lines after a From: line in which its Sent:/Date: and Subject: lines must be. */
const HEADER_BLOCK_LINES = 5;

/** A line of underscores: Outlook's rule above a header block, and a mailing list's above its footer. */
const UNDERSCORES = /^[ \t]*_{5,}[ \t]*$/;

/** Rule 2: a quoted line, and the attribution lines above a quote. */
const QUOTED = /^[ \t]*>/;

const WROTE = /wrote:[ \t]*$/i;

const ON_LINE = /^[ \t]*On[ \t]/;

const ADDRESS_WROTE = /<[^<>\s@]+@[^<>\s]+>[ \t]*wrote:[ \t]*$/i;

/**
 * Rule 3: the signature delimiter (RFC 3676) and the sign-offs, each alone on its line. No pattern in this module has
 * two quantifiers next to each other that can match the same characters, nested or one after the other with only
 * optional parts between (2.3 audit, RS1: SIGN_OFF's `[ \t]*[,!]?[ \t]*` was quadratic on a long run of spaces), and
 * every line is measured before a pattern runs on it.
 */
const SIGNATURE_DELIMITERS = new Set(["-- ", "--"]);

const SIGN_OFF =
	/^[ \t]*(?:thanks|thank you|regards|best regards|kind regards|best|cheers|sincerely|sent with thanks)[ \t]*(?:[,!][ \t]*)?$/i;

/** Rule 4: the mobile and client footers, each alone on its line near the end. */
const FOOTERS = [
	/^[ \t]*Sent from my [^ \t].*$/i,
	/^[ \t]*Get Outlook for (?:iOS|Android)[ \t]*(?:<[^<>\s]*>[ \t]*)?$/i,
	/^[ \t]*Sent from Mail(?:[ \t]*<[^<>\s]*>)? for Windows(?:[ \t]+(?:\d+[ \t]*)?)?$/i,
	/^[ \t]*Sent from Yahoo Mail(?:[ \t].*)?$/i,
	/^[ \t]*Sent from Proton Mail(?:[ \t].*)?$/i,
];

/** Whether `line` is blank: nothing but white space, or nothing. */
const blank = (line: string): boolean => !/\S/.test(line);

/** Whether `line` is quoted: a `>` after any leading spaces and tabs. */
const quoted = (line: string): boolean => QUOTED.test(line);

/** Whether `line` is a footer: one of FOOTERS, at most 80 characters (measured before any pattern runs). */
const footer = (line: string): boolean => line.length <= MAX_FOOTER_LINE_CHARS && FOOTERS.some((re) => re.test(line));

/**
 * A row's line. Defensive: every caller's loop keeps `i` within `0 <= i < rows.length`, so the row is there; one past the
 * end would throw TypeError reading `line`, as the JavaScript's `rows[i].line` did.
 *
 * @param rows The text's rows.
 * @param i Which one (0-based).
 * @return Its text without its line ending.
 */
const lineAt = (rows: readonly Row[], i: number): string => (rows[i] as Row).line;

/**
 * Split a text into rows, one per line.
 * @param text The text, with LF or CR LF line endings (a lone CR ends no line).
 * @return The rows in order, each `{ raw, line }`: `raw` with its line ending (so the rows join back to the text),
 *   `line` without; none for an empty text.
 */
function rowsOf(text: string): Row[] {
	const rows: Row[] = [];
	for (let i = 0; i < text.length;) {
		const nl = text.indexOf("\n", i);
		const end = nl === -1 ? text.length : nl + 1;
		const raw = text.slice(i, end);
		rows.push({ raw, line: raw.replace(/\r?\n$/, "") });
		i = end;
	}
	return rows;
}

/** The characters (UTF-16 code units) the rows hold, line endings included. */
const charsOf = (rows: readonly Row[]): number => rows.reduce((n, r) => n + r.raw.length, 0);

/**
 * Find rule 1's header block: where the first one starts, above `limit` (the first forward marker, whose own
 * From:/Date:/Subject: lines are the forwarded message's): a -----Original Message----- line, or a From: line with a
 * Sent: (or Date:) and a Subject: line in its next 5 lines (HEADER_BLOCK_LINES), from the line of underscores above it
 * when there is one. Bounded: each row is read once, with at most 5 after it.
 * @param rows The text's rows.
 * @param limit The first row not searched (0-based; at most rows.length).
 * @return The block's first row (0-based), or -1 for none.
 */
function headerBlockStart(rows: readonly Row[], limit: number): number {
	for (let i = 0; i < limit; i++) {
		const line = lineAt(rows, i);
		if (ORIGINAL_MESSAGE.test(line)) return i;
		if (!HEADER_FROM.test(line)) continue;
		const next = rows.slice(i + 1, i + 1 + HEADER_BLOCK_LINES).map((r) => r.line);
		if (!next.some((l) => HEADER_SENT.test(l)) || !next.some((l) => HEADER_SUBJECT.test(l))) continue;
		let j = i - 1;
		while (j >= 0 && blank(lineAt(rows, j))) j--;
		return j >= 0 && UNDERSCORES.test(lineAt(rows, j)) ? j : i;
	}
	return -1;
}

/**
 * Find rule 3's sign-off above row `k`: the first line of a sign-off (Thanks, Regards, …) followed, up to `k`, by at
 * most 4 lines (MAX_SIGN_OFF_LINES) that aren't blank, each of at most 40 characters (MAX_SIGN_OFF_LINE_CHARS), none of
 * them quoted. Bounded: the search ends after 5 lines that aren't blank, and each line is measured before SIGN_OFF
 * reads it (RS1).
 * @param rows The text's rows.
 * @param k The first row below the search (0-based; at most rows.length).
 * @return The sign-off's row (0-based), or -1 for none.
 */
function signOffStart(rows: readonly Row[], k: number): number {
	let found = -1;
	let after = 0;
	for (let i = k - 1; i >= 0 && after <= MAX_SIGN_OFF_LINES; i--) {
		const line = lineAt(rows, i);
		if (blank(line)) continue;
		if (quoted(line)) break;
		// Measured first: a sign-off is short, so a longer line ends the search before any pattern reads it (RS1).
		if (line.trim().length > MAX_SIGN_OFF_LINE_CHARS) break;
		if (SIGN_OFF.test(line)) found = i;
		after++;
	}
	return found;
}

/**
 * Find the last signature delimiter line ("-- " or "--", alone on its line) above row `k` with no quoted line between.
 * @param rows The text's rows.
 * @param k The first row below the search (0-based; at most rows.length).
 * @return The delimiter's row (0-based), or -1 for none (or when a quoted line comes first).
 */
function delimiterAbove(rows: readonly Row[], k: number): number {
	for (let i = k - 1; i >= 0; i--) {
		if (SIGNATURE_DELIMITERS.has(lineAt(rows, i))) return i;
		if (quoted(lineAt(rows, i))) return -1;
	}
	return -1;
}

/**
 * Find rule 2's trailing quote: the last run of quoted lines (blank lines inside it included) that reaches the end,
 * past blank lines, footers and a signature below it, with the attribution above it ("On … wrote:", over 1 or 2 lines,
 * or "<name> <<address>> wrote:"). Bounded: at most 4 signatures (MAX_TAIL_PASSES) are looked past, and an attribution
 * line over 400 characters (MAX_MARKER_LINE_CHARS) is measured out before a pattern reads it.
 * @param rows The text's rows.
 * @return The quote as `[start, end)` rows (0-based), its attribution included; null for none.
 */
function trailingQuote(rows: readonly Row[]): QuoteSpan | null {
	/** How many of the first `k` rows are left once the blank rows and footers at their end are passed over. */
	const pastBlanksAndFooters = (k: number): number => {
		while (k > 0 && (blank(lineAt(rows, k - 1)) || footer(lineAt(rows, k - 1)))) k--;
		return k;
	};
	let k = pastBlanksAndFooters(rows.length);
	// A few signatures at most: each pass reads up to the whole text, so the passes are bounded.
	for (let pass = 0; pass < MAX_TAIL_PASSES; pass++) {
		const delimiter = delimiterAbove(rows, k);
		const start = delimiter !== -1 ? delimiter : signOffStart(rows, k);
		if (start === -1) break;
		k = pastBlanksAndFooters(start);
	}
	const end = k;
	let start = end;
	while (start > 0 && (quoted(lineAt(rows, start - 1)) || blank(lineAt(rows, start - 1)))) start--;
	while (start < end && blank(lineAt(rows, start))) start++;
	if (start === end) return null;
	let j = start - 1;
	while (j >= 0 && blank(lineAt(rows, j))) j--;
	const line = j >= 0 ? lineAt(rows, j) : "";
	if (j >= 0 && line.length <= MAX_MARKER_LINE_CHARS && WROTE.test(line)) {
		if (ON_LINE.test(line) || ADDRESS_WROTE.test(line)) start = j;
		else if (
			j > 0 &&
			lineAt(rows, j - 1).length <= MAX_MARKER_LINE_CHARS &&
			ON_LINE.test(lineAt(rows, j - 1)) &&
			!WROTE.test(lineAt(rows, j - 1))
		) {
			// A wrapped attribution carries its date or address ("On Mon, Dec 14, 2026 at 9:02 AM Alice <" / "alice@…> wrote:");
			// two lines of the sender's own ("On the plans:" / "Here is what Alice wrote:") don't.
			if (/[\d@]/.test(lineAt(rows, j - 1) + line)) start = j - 1;
		}
	}
	return [start, end];
}

/**
 * Trim a message's plain text, with what was cut counted in characters (UTF-16 code units, as get_email's windows
 * count). The rules, in order:
 * 1. a header block (headerBlockStart) cuts from it to the end (header_block);
 * 2. the trailing quote and its attribution (trailingQuote) are cut (quoted); quoted lines with the sender's own text
 *    below them stay, and kept_inline_quotes says so;
 * 3. the last "-- " (or "--") line cuts to the end, or to a line of underscores below it (a mailing list's footer, kept),
 *    then a sign-off with only a short block below it (signOffStart) cuts to the end (signature);
 * 4. a footer as the last line that isn't blank is cut, repeatedly (footer).
 * Text from a forward marker on is never cut, except by rule 1 above it (a reply quoting a forward), and a message whose
 * `subject` says it is a forward (Fwd:, Fw:, WG:) is not trimmed (trim_skipped), nor is a text over MAX_TRIM_CHARS ("too long
 * to trim"). Trailing blank lines go after a cut, uncounted. When nothing but blanks would be left, the text comes back
 * whole with trim_skipped: "nothing would be left". The text is the sender's, untrusted: the rules only cut from it,
 * every loop is bounded by its rows, and no pattern is quadratic (RS1).
 * @param text The message's plain text; a value that isn't a string is read as "".
 * @param options The message's `subject`, which tells a forward: any value, read with `String()`; none when not given.
 * @return `{ text, cut: { quoted, header_block, signature, footer }, kept_inline_quotes }`, the text trimmed; or, when
 *   it was not trimmed, the text whole (`""` for a value that isn't a string), every count 0, `kept_inline_quotes`
 *   false and `trim_skipped` the reason. Throws TypeError when `options` is null, or when `String()` can't convert the
 *   subject (an object with no prototype, say); a subject whose own `toString` throws throws its error.
 */
export function trimText(text: unknown, { subject }: TrimOptions = {}): TrimResult {
	const source = typeof text === "string" ? text : "";
	const cut: TrimCut = { quoted: 0, header_block: 0, signature: 0, footer: 0 };
	/** The text with nothing cut, and why it isn't trimmed. */
	const whole = (reason: TrimSkipReason): TrimResult => ({
		text: source,
		cut: { quoted: 0, header_block: 0, signature: 0, footer: 0 },
		kept_inline_quotes: false,
		trim_skipped: reason,
	});
	if (FORWARD_SUBJECT.test(String(subject ?? ""))) return whole("a forwarded message");
	if (source.length > MAX_TRIM_CHARS) return whole("too long to trim");
	let rows = rowsOf(source);
	/** The row of the first forward marker, or the number of rows when there is none. */
	const forwardAt = (list: readonly Row[]): number => {
		const i = list.findIndex((r) => FORWARD_MARKER.test(r.line));
		return i === -1 ? list.length : i;
	};
	/** Cuts the rows from `start` to before `end`, and counts their characters as `key`. */
	const remove = (key: CutKind, start: number, end: number = rows.length): void => {
		cut[key] += charsOf(rows.slice(start, end));
		rows = [...rows.slice(0, start), ...rows.slice(end)];
	};

	// 1. Header blocks, above any forward marker.
	const block = headerBlockStart(rows, forwardAt(rows));
	if (block !== -1) remove("header_block", block);

	// Rules 2 to 4 cut at the end, which a forward marker left above makes the forwarded text: none of them applies.
	if (forwardAt(rows) === rows.length) {
		// 2. The trailing quote.
		const quote = trailingQuote(rows);
		if (quote) remove("quoted", quote[0], quote[1]);

		// 3. The signature: the last delimiter (to a mailing list's footer, if one follows), then a sign-off.
		const delimiter = delimiterAbove(rows, rows.length);
		if (delimiter !== -1) {
			let stop = rows.length;
			for (let i = delimiter + 1; i < rows.length; i++) {
				if (UNDERSCORES.test(lineAt(rows, i))) {
					stop = i;
					break;
				}
			}
			remove("signature", delimiter, stop);
		}
		const signOff = signOffStart(rows, rows.length);
		if (signOff !== -1) remove("signature", signOff);

		// 4. Footers, each the last line that isn't blank once the ones below it are gone.
		const footers = new Set<number>();
		for (let k = rows.length; k > 0; k--) {
			if (blank(lineAt(rows, k - 1))) continue;
			if (!footer(lineAt(rows, k - 1))) break;
			footers.add(k - 1);
		}
		if (footers.size) {
			cut.footer += charsOf(rows.filter((_, i) => footers.has(i)));
			rows = rows.filter((_, i) => !footers.has(i));
		}
	}

	// 5. Never cut to nothing.
	if (!rows.some((r) => !blank(r.line))) return whole("nothing would be left");
	if (Object.values(cut).some((n) => n > 0)) {
		let k = rows.length;
		while (k > 0 && blank(lineAt(rows, k - 1))) k--;
		rows = rows.slice(0, k);
	}
	return { text: rows.map((r) => r.raw).join(""), cut, kept_inline_quotes: rows.some((r) => quoted(r.line)) };
}

/**
 * Give a trimmed text's result fields, as get_email and get_thread's include_text give them.
 * @param result trimText's result for the text.
 * @param untrimmedChars The whole text's length, in characters (UTF-16 code units).
 * @return `trimmed`, the non-zero counts (`{}` when nothing was cut); `text_untrimmed_chars`, the whole text's length;
 *   `kept_inline_quotes` and `trim_skipped` only when they say something (true; a reason). Throws nothing for a
 *   trimText result.
 */
export function trimFields(result: TrimResult, untrimmedChars: number): TrimFields {
	return {
		trimmed: Object.fromEntries(Object.entries(result.cut).filter(([, n]) => n > 0)),
		text_untrimmed_chars: untrimmedChars,
		...(result.kept_inline_quotes ? { kept_inline_quotes: true } : {}),
		...(result.trim_skipped ? { trim_skipped: result.trim_skipped } : {}),
	};
}
