import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Ley 1581: la cédula cifrada solo la abre el código de facturación.
  {
    files: ["src/**/*.{ts,tsx}"],
    // Las pruebas pueden comprobar el cifrado.
    ignores: ["src/server/invoicing/**", "src/server/crypto/**", "src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/crypto/pii"],
              importNames: ["openResidentDocument", "decryptPii"],
              message: "Solo el código de facturación descifra la cédula del residente.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
