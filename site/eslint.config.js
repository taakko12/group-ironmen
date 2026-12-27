// Flat config, translated from .eslintrc.json when eslint went 7 -> 10.
// eslint 9 dropped .eslintrc entirely and eslint 10 dropped --ext, so the
// lint script is now `eslint src` and the file patterns live here.
const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  js.configs.recommended,
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: "module",
      globals: globals.browser,
    },
    rules: {
      // Deprecated in eslint 8.53 and still shipped in 10; if a future major
      // drops them, @stylistic/eslint-plugin carries the same two rules.
      "padding-line-between-statements": [
        "error",
        { blankLine: "always", prev: "function", next: "function" },
        { blankLine: "always", prev: "*", next: "class" },
        { blankLine: "always", prev: "*", next: "export" },
        { blankLine: "always", prev: "import", next: "function" },
        { blankLine: "always", prev: "import", next: "const" },
        { blankLine: "always", prev: "import", next: "let" },
      ],
      "lines-between-class-members": ["error", "always"],
      "no-unused-vars": "error",
      "no-console": ["error", { allow: ["warn", "error"] }],
      "no-empty": "off",
    },
  },
];
