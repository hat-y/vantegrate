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
  // `@vantegrate/api-types` is a tsconfig path to generated TYPES with no runtime module: a value
  // import (e.g. an enum) passes tsc and vitest but breaks the Next build. Tests may import values.
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: ["src/**/__tests__/**", "src/**/*.test.ts", "src/**/*.test.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@vantegrate/api-types",
              allowTypeImports: true,
              message:
                "@vantegrate/api-types has no runtime module: use `import type` (compare enum values as string literals).",
            },
          ],
        },
      ],
    },
  },
  // Architecture guard: `src/custom` is gone (T14, docs/architecture/02); no file may bring it back.
  // Covers static imports, re-exports and dynamic import() of `@/custom/**`
  // and relative paths that climb into `src/custom`.
  {
    files: ["src/**/*.ts", "src/**/*.tsx", "tests/**/*.ts", "tests/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].map(
          (node) => ({
            selector: `${node}[source.value=/^(@\\/custom|(\\.\\.\\/)+custom)(\\/|$)/]`,
            message: "src/custom was removed (T14). Put the code in src/core/modules/<module>/ or src/core/lib.",
          }),
        ),
        {
          selector: `CallExpression[callee.object.name="vi"][callee.property.name=/^(mock|doMock)$/][arguments.0.value=/^(@\\/custom|(\\.\\.\\/)+custom)(\\/|$)/]`,
          message: "src/custom was removed (T14); do not mock or depend on it.",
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
