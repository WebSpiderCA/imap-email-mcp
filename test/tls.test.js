// B64: certificate checking stays on unless *_TLS_REJECT_UNAUTHORIZED=false. This half reads the source; the half that
// runs the server against untrusted certificates is in test/config.test.js ('STARTTLS required').
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const CONFIG = "lib/config.ts";

/** The two things that open a connection: the config section each reads, the name that makes it, its only file. */
const CLIENTS = [
	{ section: "imap", maker: "ImapFlow", file: "lib/imapClient.ts" },
	{ section: "smtp", maker: "createTransport", file: "lib/smtpClient.ts" },
];

/** Names no source file may use: each weakens TLS for the whole process or for one connection. */
const FORBIDDEN = ["NODE_TLS_REJECT_UNAUTHORIZED", "minVersion", "DEFAULT_MIN_VERSION"];

/** Every .ts file under src/, as its path from there (with /) and its text. */
const readSources = () =>
	new Map(
		readdirSync(SRC, { recursive: true })
			.filter((path) => path.endsWith(".ts"))
			.map((path) => [path.replaceAll("\\", "/"), readFileSync(join(SRC, path), "utf8")]),
	);

/** The name a node spells: an identifier, or a string (a quoted key, x["key"], a module path). */
const nameOf = (node) => (node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined);

/** The `new X(…)` or `x.y(…)` whose callee this name is, or undefined. */
function madeBy(node) {
	const callee = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
	const made = callee.parent;
	return (ts.isNewExpression(made) || ts.isCallExpression(made)) && made.expression === callee ? made : undefined;
}

/** True for a name used as a type, or imported: type-only anywhere, as a value only in `file` and not renamed. */
function isTypeOrImport(node, path, file) {
	const { parent } = node;
	if (ts.isTypeReferenceNode(parent)) return true;
	if (!ts.isImportSpecifier(parent)) return false;
	return parent.isTypeOnly || parent.parent.parent.isTypeOnly || (path === file && !parent.propertyName);
}

/**
 * What breaks the rule in `files` (path to text), one line each; none when it holds. The rule: ImapFlow and
 * createTransport are used only in their own file, each given one object literal whose `tls` is exactly
 * `{ rejectUnauthorized: config.<section>.rejectUnauthorized }`; config.ts sets that from its own variable, on unless
 * it is "false"; and `tls`, `rejectUnauthorized` (a type's field aside) and the FORBIDDEN names appear nowhere else in
 * the code.
 */
function tlsProblems(files) {
	const problems = [];
	const good = new Set(); // "<section> client" and "<section> config", once seen written as the rule says
	for (const [path, text] of files) {
		const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
		const allowed = new Set(); // the property assignments in this file that are written as the rule says
		const report = (node, what) =>
			problems.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${what}`);
		const expect = (property, value, seen) => {
			if (property?.initializer?.getText(source) !== value) return false;
			allowed.add(property);
			good.add(seen);
			return true;
		};
		const isAllowed = (node) => {
			for (let n = node; n; n = n.parent) if (allowed.has(n)) return true;
			return false;
		};
		const visit = (node) => {
			const name = nameOf(node);
			for (const { section, maker, file } of CLIENTS) {
				if (name === maker) {
					const made = madeBy(node);
					if (made && path === file) {
						const options = made.arguments?.length === 1 ? made.arguments[0] : undefined;
						const tls = options?.properties?.find((p) => nameOf(p.name) === "tls");
						const value = `{ rejectUnauthorized: config.${section}.rejectUnauthorized }`;
						if (!expect(tls, value, `${section} client`)) report(made, `${maker} without tls: ${value}`);
					} else if (made || !isTypeOrImport(node, path, file)) report(node, `${maker} used outside its one place`);
				}
				if (path === CONFIG && ts.isPropertyAssignment(node) && nameOf(node.name) === "rejectUnauthorized") {
					if (nameOf(node.parent.parent.name) === section)
						expect(node, `env.${section.toUpperCase()}_TLS_REJECT_UNAUTHORIZED !== "false"`, `${section} config`);
				}
			}
			if (name?.startsWith("nodemailer/lib/smtp")) report(node, "an SMTP connection made without createTransport");
			if (FORBIDDEN.includes(name)) report(node, `${name} used`);
			const declared = ts.isPropertySignature(node.parent ?? node); // a field in a type: it sets nothing
			if ((name === "tls" || name === "rejectUnauthorized") && !declared && !isAllowed(node))
				report(node, `${name} set or read here`);
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	for (const { section } of CLIENTS) {
		for (const part of ["client", "config"]) {
			if (!good.has(`${section} ${part}`)) problems.push(`no ${section} ${part} written as the rule says`);
		}
	}
	return problems;
}

describe("TLS certificate checking, by reading the source (B64)", () => {
	it("every client's rejectUnauthorized comes from the config, and nothing else touches it", () => {
		assert.deepEqual(tlsProblems(readSources()), []);
	});

	// Each changes the real source one way that breaks the rule: [what, file, the text replaced, its replacement, the
	// problem reported]. No text to replace: the replacement is added at the end of the file.
	const IMAP_TLS = "tls: { rejectUnauthorized: config.imap.rejectUnauthorized },";
	const SMTP_TLS = "tls: { rejectUnauthorized: config.smtp.rejectUnauthorized },";
	const [IMAP, SMTP] = CLIENTS.map((c) => c.file);
	const OTHER = "lib/search.ts";
	for (const [what, file, from, to, problem] of [
		["IMAP: no tls option", IMAP, IMAP_TLS, "", /ImapFlow without tls/],
		["SMTP: no tls option", SMTP, SMTP_TLS, "", /createTransport without tls/],
		["IMAP: a literal false", IMAP, IMAP_TLS, "tls: { rejectUnauthorized: false },", /ImapFlow without tls/],
		["SMTP: a literal false", SMTP, SMTP_TLS, "tls: { rejectUnauthorized: false },", /createTransport without tls/],
		["IMAP: the option inverted", IMAP, "d: config.imap.r", "d: !config.imap.r", /ImapFlow without tls/],
		["SMTP: the option inverted", SMTP, "d: config.smtp.r", "d: !config.smtp.r", /createTransport without tls/],
		["SMTP: IMAP's setting", SMTP, "d: config.smtp.r", "d: config.imap.r", /createTransport without tls/],
		[
			"config: IMAP inverted",
			CONFIG,
			"env.IMAP_TLS_REJECT_UNAUTHORIZED !==",
			"env.IMAP_TLS_REJECT_UNAUTHORIZED ===",
			/no imap config/,
		],
		[
			"config: SMTP inverted",
			CONFIG,
			"env.SMTP_TLS_REJECT_UNAUTHORIZED !==",
			"env.SMTP_TLS_REJECT_UNAUTHORIZED ===",
			/no smtp config/,
		],
		["config: SMTP from IMAP's variable", CONFIG, "env.SMTP_TLS_REJECT", "env.IMAP_TLS_REJECT", /no smtp config/],
		["a later spread that replaces tls", SMTP, "...NO_CONTENT_ACCESS,", "...{ tls: {} },", /: tls set or read here/],
		[
			"one more tls option",
			IMAP,
			"imap.rejectUnauthorized }",
			'imap.rejectUnauthorized, minVersion: "TLSv1" }',
			/minVersion used/,
		],
		["a connection URL", SMTP, "", 'nodemailer.createTransport("smtps://h");', /createTransport without tls/],
		["a second ImapFlow elsewhere", OTHER, "", "new ImapFlow({ host });", /search\.ts.*ImapFlow used outside/],
		[
			"a second transport elsewhere",
			OTHER,
			"",
			"nodemailer.createTransport({ host });",
			/search\.ts.*createTransport used/,
		],
		[
			"ImapFlow imported by another name",
			OTHER,
			"",
			'import { ImapFlow as C } from "imapflow";',
			/ImapFlow used outside/,
		],
		[
			"createTransport by another name",
			SMTP,
			"",
			"const make = nodemailer.createTransport;",
			/createTransport used outside/,
		],
		[
			"nodemailer's own SMTP class",
			OTHER,
			"",
			'import S from "nodemailer/lib/smtp-transport";',
			/without createTransport/,
		],
		[
			"the setting changed later",
			OTHER,
			"",
			"config.imap.rejectUnauthorized = false;",
			/rejectUnauthorized set or read here/,
		],
		[
			"Node's variable",
			OTHER,
			"",
			'process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";',
			/NODE_TLS_REJECT_UNAUTHORIZED used/,
		],
		[
			"Node's variable, quoted",
			OTHER,
			"",
			'process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = "0";',
			/NODE_TLS_REJECT_UNAUTHORIZED used/,
		],
	]) {
		it(`catches ${what}`, () => {
			const files = readSources();
			const text = files.get(file);
			assert.ok(text.includes(from), `${file} still has the text this case replaces`);
			files.set(file, from ? text.replace(from, () => to) : `${text}\n${to}\n`);
			assert.match(tlsProblems(files).join("\n"), problem);
		});
	}
});
