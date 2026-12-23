import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const noComments = {
  create: (context) => ({
    Program() {
      for (const { loc } of context.sourceCode.getAllComments()) {
        context.report({ loc, message: "Say this in a name, a type, a test's title or the folder's README, not in a comment." });
      }
    },
  }),
};

export default defineConfig([
  globalIgnores([
    "**/node_modules/**", "**/dist/**", "**/out/**",
    ".git/**", ".toolchain/**", ".cursor/**",
  ]),
  {
    files: ["{desktop/src,desktop/test,extension/src,shared}/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: ["tsconfig.desktop.json", "extension/tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-floating-promises": ["error", {
        allowForKnownSafeCalls: [{
          from: "package", package: "node:test", name: ["test", "it", "describe", "suite"],
        }],
      }],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": ["error", {
        "ts-ignore": true, "ts-expect-error": true, "ts-nocheck": true, "ts-check": false,
      }],
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/require-await": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
      "eqeqeq": ["error", "always", { null: "ignore" }],
      "no-debugger": "error",
      "no-unreachable": "error",
      "no-unsafe-optional-chaining": "error",
      "no-constant-condition": ["error", { checkLoops: false }],
      "use-isnan": "error",
      "valid-typeof": "error",
      "no-loss-of-precision": "error",
    },
  },
  {
    files: [
      "desktop/src/app/**/*.ts",
      "desktop/src/cdp-live/**/*.ts",
      "desktop/src/engines/**/*.ts",
      "desktop/src/extension/**/*.ts",
      "desktop/src/login-import/**/*.ts",
      "desktop/src/mcp/**/*.ts",
      "desktop/src/profiles/**/*.ts",
      "desktop/src/proxy/**/*.ts",
      "desktop/src/recording/**/*.ts",
      "desktop/src/v1/**/*.ts",
      "extension/src/**/*.ts",
      "shared/**/*.ts",
    ],
    plugins: { bao: { rules: { "no-comments": noComments } } },
    rules: { "bao/no-comments": "error" },
  },
]);
