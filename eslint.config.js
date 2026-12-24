import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import prettierPlugin from "eslint-plugin-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

const TS = ["**/*.ts"];

export default [
	// Kept in sync with .prettierignore: a path added or removed here is added or removed there too. Only the paths
	// that can hold code are listed; ESLint ignores node_modules/ itself.
	{
		ignores: ["node_modules/", "dist/", "coverage/", ".run/", "docs/backlog/", "docs/ops/", "test/fixtures/"],
	},
	{
		// The core rules for the .js files (the tests, scripts/ and this file) and for .ts; the TypeScript blocks below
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
		// These match control characters on purpose: the preview turns them into spaces, and the tests check that a
		// saved file name and an error message hold none.
		files: ["src/lib/messageParts.ts", "test/attachments.test.{js,ts}", "test/send.test.ts"],
		rules: { "no-control-regex": "off" },
	},
	// Last, so it turns off every rule that Prettier's formatting would contradict.
	eslintConfigPrettier,
];
