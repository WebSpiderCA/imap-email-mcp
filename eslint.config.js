import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import jsdocPlugin from "eslint-plugin-jsdoc";
import prettierPlugin from "eslint-plugin-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

const TS = ["**/*.ts"];

/**
 * The most statements a small helper's body has: one that is a single expression, or has at most this many statements at its
 * top level, may have a one-line comment without tags (AGENTS.md, "Documentation"; B65).
 */
const SMALL_HELPER_STATEMENTS = 4;

/** A function in any form; a method's or a constructor's is a FunctionExpression. */
const FUNCTION = ":matches(ArrowFunctionExpression, FunctionDeclaration, FunctionExpression)";
const LARGE = `[body.body.length>${SMALL_HELPER_STATEMENTS}]`;

/** The functions whose comment must name every parameter and the result: all but a small helper with a one-line comment. */
const FULLY_DOCUMENTED = [
	FUNCTION + LARGE,
	// endLine counts the comment's own lines from 0, so this is a comment of two lines or more.
	{ context: `${FUNCTION}:not(${LARGE})`, comment: "JsdocBlock[endLine>0]" },
];
const EVERY_COMMENT = { contexts: ["any"] };

export default [
	// Kept in sync with .prettierignore: a path added or removed here is added or removed there too. Only the paths
	// that can hold code are listed; ESLint ignores node_modules/ itself.
	{
		ignores: [
			"node_modules/",
			"dist/",
			"coverage/",
			".run/",
			"docs/api/",
			"docs/backlog/",
			"docs/ops/",
			"test/fixtures/",
		],
	},
	{
		// The core rules for the .js files (scripts/ and this file) and for .ts; the TypeScript blocks below
		// adjust them for .ts.
		files: ["**/*.js", ...TS],
		languageOptions: {
			ecmaVersion: "latest",
			sourceType: "module",
			globals: globals.node,
		},
		plugins: { prettier: prettierPlugin },
		rules: {
			...js.configs.recommended.rules,
			"prettier/prettier": "error",
			// ignoreRestSiblings: `const { _raw, ...rest } = m` is how the code leaves a key out of a copy.
			"no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
		},
	},
	// typescript-eslint's parser and recommended rules, for .ts files only: `base` and `recommended` carry no `files`,
	// and `eslint-recommended`'s (.ts, .tsx, .mts, .cts) is narrowed to .ts, the only kind this project writes.
	...tseslint.configs.recommended.map((config) => ({ ...config, files: TS })),
	{
		files: TS,
		languageOptions: {
			// Type information from tsconfig.json (test/tsconfig.json for the tests), for the rules that need it.
			parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
		},
		rules: {
			"no-unused-vars": "off",
			"@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
			"@typescript-eslint/no-explicit-any": "warn",
			"@typescript-eslint/ban-ts-comment": ["error", { "ts-ignore": "allow-with-description" }],
		},
	},
	{
		// The server prints through its logger only (B61): stdout carries the protocol, and only the logger redacts.
		files: ["src/**/*.ts"],
		ignores: ["src/lib/logger.ts"],
		rules: { "no-console": "error" },
	},
	{
		// AGENTS.md's "Documentation", as far as a rule can check it (B65): that a comment is there and complete. That it is
		// true, no rule can tell. The tests' helpers follow the same standard unchecked.
		files: ["src/**/*.ts"],
		plugins: { jsdoc: jsdocPlugin },
		settings: { jsdoc: { mode: "typescript", tagNamePreference: { returns: "return" } } },
		rules: {
			// Every class, type and method, and every function that is declared or is the value of a variable or a property, inside
			// another function too. The rule never asks about one that stands anywhere else: given to a call (a name of its own
			// makes no difference), returned, in a list, a default value.
			"jsdoc/require-jsdoc": [
				"error",
				{
					// The fixer adds an empty comment, which only hides what is missing.
					enableFixer: false,
					exemptEmptyConstructors: false,
					require: {
						ArrowFunctionExpression: true,
						ClassDeclaration: true,
						ClassExpression: true,
						FunctionDeclaration: true,
						FunctionExpression: true,
						MethodDefinition: true,
					},
					contexts: ["TSTypeAliasDeclaration"],
				},
			],
			"jsdoc/require-description": ["error", EVERY_COMMENT],
			// A description that only says the name again.
			"jsdoc/informative-docs": "error",
			"jsdoc/require-param": ["error", { contexts: FULLY_DOCUMENTED, checkDestructured: false, enableFixer: false }],
			// The declared names, in the signature's order. A destructured parameter has one @param, whose name isn't checked.
			"jsdoc/check-param-names": ["error", { checkDestructured: false }],
			"jsdoc/require-param-description": ["error", EVERY_COMMENT],
			// No hyphen: `@param name What`.
			"jsdoc/require-hyphen-before-param-description": ["error", "never"],
			// Also for a promise of nothing ("A promise that resolves when ..."); a plain void function has no @return.
			"jsdoc/require-returns": ["error", { contexts: FULLY_DOCUMENTED, forceReturnsWithAsync: true }],
			"jsdoc/require-returns-check": "error",
			"jsdoc/require-returns-description": ["error", EVERY_COMMENT],
			// The signature has the types: no {type} in @param and @return. It has its default contexts: with EVERY_COMMENT's it
			// misses exported function declarations, class declarations, and the functions of properties and class fields.
			"jsdoc/no-types": "error",
			// @return and not @returns (tagNamePreference), no misspelt tag, and none that TypeScript makes needless, such as @type.
			"jsdoc/check-tag-names": ["error", { typed: true }],
			// The comment's form, which AGENTS.md only shows by its example.
			"jsdoc/empty-tags": "error",
			"jsdoc/check-alignment": "error",
			"jsdoc/multiline-blocks": "error",
			// A block with tags that starts with /* isn't read by any of these rules.
			"jsdoc/no-bad-blocks": "error",
		},
	},
	{
		// These match control characters on purpose: the preview turns them into spaces, and the tests check that a
		// saved file name and an error message hold none.
		files: ["src/lib/messageParts.ts", "test/attachments.test.ts", "test/send.test.ts"],
		rules: { "no-control-regex": "off" },
	},
	// Last, so it turns off every rule that Prettier's formatting would contradict.
	eslintConfigPrettier,
];
