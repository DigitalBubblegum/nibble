import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import security from "eslint-plugin-security";
import tseslint from "typescript-eslint";

const modules = "egress|policy|reader|snapshot|browser|vault|recipes|handoff|engine|daemon|cli|mcp";

export default defineConfig(
  { ignores: ["dist/", "test/fixtures/", "site/"] },
  js.configs.recommended,
  security.configs.recommended,
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      // node:test returns promises that the runner awaits itself.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["test", "it", "describe", "suite"] },
          ],
        },
      ],
      // These two flag ordinary typed lookups and every computed path.
      "security/detect-object-injection": "off",
      "security/detect-non-literal-fs-filename": "off",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: `^(\\.\\./)+(src/)?(${modules})/(?!index\\.ts$)`,
              message: "Import another module only through its index.ts.",
            },
          ],
        },
      ],
    },
  },
);
