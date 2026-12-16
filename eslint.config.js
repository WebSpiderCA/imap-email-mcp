import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import prettierPlugin from "eslint-plugin-prettier";
import globals from "globals";

export default [
	// Kept in sync with .prettierignore: a path added or removed here is added or removed there too. Only the paths
	// that can hold code are listed; ESLint ignores node_modules/ itself.
	{
		ignores: ["node_modules/", "dist/", "coverage/", ".run/", "docs/backlog/", "docs/ops/", "test/fixtures/"],
	},
	{
		files: ["**/*.js"],
		languageOptions: {
			ecmaVersion: "latest",
			sourceType: "module",
			globals: globals.node,
		},
		plugins: { prettier: prettierPlugin },
		rules: {
			...js.configs.recommended.rules,
			"prettier/prettier": "error",
			"no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
		},
	},
	// Last, so it turns off every rule that Prettier's formatting would contradict.
	eslintConfigPrettier,
];
