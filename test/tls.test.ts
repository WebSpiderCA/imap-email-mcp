// B64: certificate checking stays on unless *_TLS_REJECT_UNAUTHORIZED=false. This half reads the source; the half that
// runs the server against untrusted certificates is in test/config.test.ts ('STARTTLS required').
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

/** The one connection made without createTransport, so that it can be ended (checkSmtp): with the options of a transport. */
const SMTP_BY_HAND = {
	file: "lib/smtpClient.ts",
	module: "nodemailer/lib/smtp-connection",
	maker: "SMTPConnection",
	options: "transporter.options",
};

/** Names no source file may use: each weakens TLS for the whole process or for one connection. */
const FORBIDDEN = ["minVersion", "DEFAULT_MIN_VERSION", "checkServerIdentity"];

/** The variables that turn the check off: a client's own, an account's numbered one (IMAP_1_…), and Node's. */
const SETTING = /_TLS_REJECT_UNAUTHORIZED$/;

/** The file with each setting's type (ACCOUNT_SETTINGS), where the certificate settings are "boolean". */
const ACCOUNTS = "lib/accounts.ts";

/** config.ts's list of the settings its startup check reads (FIX-LOWS), and the only statement that may use it. */
const SETTINGS_LIST = {
	name: "TLS_SETTINGS",
	value: '["IMAP_TLS", "SMTP_SECURE", "IMAP_TLS_REJECT_UNAUTHORIZED", "SMTP_TLS_REJECT_UNAUTHORIZED"] as const',
	use: "for (const name of TLS_SETTINGS) checkTlsSetting(env, name, invalid);",
};

/** Every TypeScript or JavaScript file under `dir` (src/), as its path from there (with /) and its text. */
const readSources = (dir: string = SRC): Map<string, string> =>
	new Map(
		// Strings, as no encoding is given.
		(readdirSync(dir, { recursive: true }) as string[])
			.filter((path) => /\.[cm]?[jt]sx?$/.test(path))
			.map((path) => [path.replaceAll("\\", "/"), readFileSync(join(dir, path), "utf8")]),
	);

/** The name a node spells: an identifier, or a string (a quoted key, x["key"], a module path). */
const nameOf = (node: ts.Node | undefined): string | undefined =>
	node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;

/** The `new X(…)` or `x.y(…)` whose callee this name is, or undefined. */
function madeBy(node: ts.Node): ts.NewExpression | ts.CallExpression | undefined {
	const callee = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
	const made = callee.parent;
	return (ts.isNewExpression(made) || ts.isCallExpression(made)) && made.expression === callee ? made : undefined;
}

/**
 * True for a name used as a type (X, m.X, typeof X, import("m").X), or imported or exported: type-only anywhere, as a
 * value only imported, in `file` and not renamed.
 */
function isTypeOrImport(node: ts.Node, path: string, file: string): boolean {
	let { parent } = node;
	while (ts.isQualifiedName(parent)) parent = parent.parent;
	if (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isImportTypeNode(parent)) return true;
	if (ts.isExportSpecifier(parent)) return parent.isTypeOnly || parent.parent.parent.isTypeOnly;
	if (!ts.isImportSpecifier(parent)) return false;
	return parent.isTypeOnly || parent.parent.parent.isTypeOnly || (path === file && !parent.propertyName);
}

/**
 * What breaks the rule in `files` (path to text), one line each; none when it holds. The rule: ImapFlow and
 * createTransport are used only in their own file, and a connection made by hand takes its options from a transport
 * (SMTP_BY_HAND); each is given one object literal whose `tls` is exactly
 * `{ rejectUnauthorized: config.<section>.rejectUnauthorized }`; config.ts sets that from its own variable, on unless
 * it is "false"; config.ts's SETTINGS_LIST is written and used only as given there, and nothing in config.ts is assigned
 * to an `env[...]`; and `tls`, `rejectUnauthorized` (a type's field aside), the SETTING variables (their type in accounts.ts
 * aside) and the FORBIDDEN names appear nowhere else in the code.
 */
function tlsProblems(files: ReadonlyMap<string, string>): string[] {
	const problems: string[] = [];
	const good = new Set<string>(); // "<section> client" and "<section> config", once seen written as the rule says
	for (const [path, text] of files) {
		const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
		const allowed = new Set<ts.Node>(); // the nodes in this file that are written as the rule says
		const report = (node: ts.Node, what: string): number =>
			problems.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${what}`);
		const expect = (
			property: (ts.Node & { initializer?: ts.Node }) | undefined,
			value: string,
			seen: string,
		): boolean => {
			if (property?.initializer?.getText(source) !== value) return false;
			allowed.add(property);
			good.add(seen);
			return true;
		};
		const isAllowed = (node: ts.Node): boolean => {
			for (let n = node; n; n = n.parent) if (allowed.has(n)) return true;
			return false;
		};
		const visit = (node: ts.Node): void => {
			const name = nameOf(node);
			for (const { section, maker, file } of CLIENTS) {
				if (name === maker) {
					const made = madeBy(node);
					if (made && path === file) {
						const options = made.arguments?.length === 1 ? made.arguments[0] : undefined;
						// Only an object literal has properties.
						const { properties } = (options ?? {}) as Partial<ts.ObjectLiteralExpression>;
						const tls = properties?.find((p) => nameOf(p.name) === "tls");
						const value = `{ rejectUnauthorized: config.${section}.rejectUnauthorized }`;
						if (!expect(tls, value, `${section} client`)) report(made, `${maker} without tls: ${value}`);
					} else if (made || !isTypeOrImport(node, path, file)) report(node, `${maker} used outside its one place`);
				}
				if (path === CONFIG && ts.isPropertyAssignment(node) && nameOf(node.name) === "rejectUnauthorized") {
					if (nameOf((node.parent.parent as ts.NamedDeclaration).name) === section)
						expect(node, `env.${section.toUpperCase()}_TLS_REJECT_UNAUTHORIZED !== "false"`, `${section} config`);
				}
			}
			if (name === SETTINGS_LIST.name) {
				const { parent } = node;
				const written = (n: ts.Node): string =>
					n.getText(source).replace(/\s+/g, " ").replace("[ ", "[").replace(", ]", "]");
				const isList = ts.isVariableDeclaration(parent) && parent.name === node;
				if (path === CONFIG && isList && written(parent.initializer as ts.Expression) === SETTINGS_LIST.value)
					allowed.add(parent);
				else if (path !== CONFIG || !ts.isForOfStatement(parent) || written(parent) !== SETTINGS_LIST.use)
					report(node, `${name} written or used another way`);
			}
			// Only a binary expression has both; with no operator, neither comparison is true.
			const { operatorToken, left } = node as ts.BinaryExpression;
			if (operatorToken?.kind >= ts.SyntaxKind.FirstAssignment && operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
				if (path === CONFIG && ts.isElementAccessExpression(left) && /(^|\.)env$/.test(left.expression.getText(source)))
					report(node, "a variable set by a computed name");
			}
			const isByHand =
				path === SMTP_BY_HAND.file &&
				name === SMTP_BY_HAND.module &&
				ts.isImportDeclaration(node.parent) &&
				node.parent.importClause?.name?.text === SMTP_BY_HAND.maker;
			if (name?.startsWith("nodemailer/lib/smtp") && !isByHand)
				report(node, "an SMTP connection made without createTransport");
			if (name === SMTP_BY_HAND.maker && !ts.isImportClause(node.parent) && !isTypeOrImport(node, path, path)) {
				const given = madeBy(node)?.arguments?.map((argument) => argument.getText(source));
				if (given?.join() !== SMTP_BY_HAND.options) report(node, "an SMTP connection with options of its own");
			}
			if (FORBIDDEN.includes(name as string)) report(node, `${name} used`);
			const typed =
				path === ACCOUNTS &&
				ts.isPropertyAssignment(node.parent ?? node) &&
				(node.parent as ts.PropertyAssignment).initializer.getText(source) === '"boolean"';
			// A node with no name is tested as "undefined", which isn't a setting.
			if (SETTING.test(name as string) && !typed && !isAllowed(node)) report(node, `${name} used`);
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
	const [IMAP, SMTP] = CLIENTS.map((c) => c.file) as [string, string];
	const OTHER = "lib/search.ts";
	const cases: [what: string, file: string, from: string, to: string, problem: RegExp][] = [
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
		[
			"a certificate setting with a type elsewhere",
			OTHER,
			"",
			'const types = { IMAP_TLS_REJECT_UNAUTHORIZED: "boolean" };',
			/search\.ts.*IMAP_TLS_REJECT_UNAUTHORIZED used/,
		],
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
			"its connection class in another file",
			OTHER,
			"",
			'import S from "nodemailer/lib/smtp-connection";',
			/without createTransport/,
		],
		[
			"a connection with options of its own",
			SMTP,
			"new SMTPConnection(transporter.options)",
			"new SMTPConnection({ host: config.smtp.host })",
			/options of its own/,
		],
		["the connection class by another name", SMTP, "", "const Other = SMTPConnection;", /options of its own/],
		[
			"the connection class imported by another name",
			SMTP,
			"",
			'import Other from "nodemailer/lib/smtp-connection";',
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
			"a client's variable given a default",
			CONFIG,
			"",
			'env.IMAP_TLS_REJECT_UNAUTHORIZED ??= "false";',
			/IMAP_TLS_REJECT_UNAUTHORIZED used/,
		],
		[
			"a client's variable set from an object",
			OTHER,
			"",
			'Object.assign(env, { SMTP_TLS_REJECT_UNAUTHORIZED: "false" });',
			/SMTP_TLS_REJECT_UNAUTHORIZED used/,
		],
		[
			"one account's variable",
			OTHER,
			"",
			'process.env.IMAP_1_TLS_REJECT_UNAUTHORIZED = "false";',
			/IMAP_1_TLS_REJECT_UNAUTHORIZED used/,
		],
		[
			"the certificate's name not checked",
			OTHER,
			"",
			"connect({ host, checkServerIdentity: () => undefined });",
			/checkServerIdentity used/,
		],
		[
			"the settings list used to set them",
			CONFIG,
			"",
			'for (const name of TLS_SETTINGS) env[name] = "false";',
			/TLS_SETTINGS written or used another way[^]*a variable set by a computed name/,
		],
		[
			"the startup check setting what it reads",
			CONFIG,
			"	const raw = env[name];\n	if (raw === undefined || raw === null || raw ===",
			'	const raw = (env[name] ??= "false");\n	if (raw === undefined || raw === null || raw ===',
			/a variable set by a computed name/,
		],
		["a subclass", IMAP, "", "class Client extends ImapFlow {}", /ImapFlow used outside/],
		["a re-export", OTHER, "", 'export { ImapFlow } from "imapflow";', /ImapFlow used outside/],
		[
			"Node's variable, quoted",
			OTHER,
			"",
			'process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = "0";',
			/NODE_TLS_REJECT_UNAUTHORIZED used/,
		],
	];
	for (const [what, file, from, to, problem] of cases) {
		it(`catches ${what}`, () => {
			const files = readSources();
			const text = (files.get(file) as string).replaceAll("\r\n", "\n");
			assert.ok(text.includes(from), `${file} still has the text this case replaces`);
			files.set(file, from ? text.replace(from, () => to) : `${text}\n${to}\n`);
			assert.match(tlsProblems(files).join("\n"), problem);
		});
	}

	it("leaves the clients' types alone, wherever they are named", () => {
		const files = readSources();
		const types = [
			'import type { ImapFlow } from "imapflow";',
			'export type { ImapFlow as Client } from "imapflow";',
			"type A = ImapFlow[];",
			"type B = InstanceType<typeof ImapFlow>;",
			'type C = import("imapflow").ImapFlow;',
			"type D = ReturnType<typeof nodemailer.createTransport>;",
		];
		files.set(OTHER, `${files.get(OTHER)}\n${types.join("\n")}\n`);
		assert.deepEqual(tlsProblems(files), []);
	});

	it("reads JavaScript and TypeScript files of every kind, in subfolders too", () => {
		const dir = mkdtempSync(join(tmpdir(), "tls-sources-"));
		try {
			mkdirSync(join(dir, "lib"));
			for (const name of ["a.ts", "b.js", "lib/c.mts", "lib/d.cjs", "e.json"]) writeFileSync(join(dir, name), "");
			assert.deepEqual([...readSources(dir).keys()].sort(), ["a.ts", "b.js", "lib/c.mts", "lib/d.cjs"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
