import { defineConfig, globalIgnores } from "eslint/config";
import localPlugin from "./eslint-plugin-local/index.js";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  // Tight override for test files: recognize the `_`-prefix convention
  // for intentionally-unused args / vars (e.g. Playwright `page` /
  // `context` fixtures in describe/it callbacks, stub callbacks whose
  // signature must match an interface but whose body ignores args).
  // Scoped to test globs only \xe2\x80\x94 production code keeps the strict rule.
  {
    files: [
      "**/__tests__/**",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      "**/*.spec.js",
    ],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["src/**/*.tsx", "src/**/*.ts"],
    plugins: { local: localPlugin },
    rules: {
      "local/modal-description-required": "error",
    },
  },
]);

export default eslintConfig;
