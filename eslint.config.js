import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/.turbo/**", "**/node_modules/**", "**/.next/**", "**/next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Only the PII package (and tests) may mint SanitizedText.
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { varsIgnorePattern: "^_" }],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@eei/core/internal", "**/internal.js"],
              message: "@eei/core/internal is restricted to packages/pii and tests.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/pii/**", "**/*.test.ts", "**/*.test-d.ts"],
    rules: { "no-restricted-imports": "off" },
  },
);
