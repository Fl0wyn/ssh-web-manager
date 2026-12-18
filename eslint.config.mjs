import { defineConfig, globalIgnores } from "eslint/config";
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
    // Module Go du mode desktop : pas de JS à nous, mais desktop/out/ contient
    // la copie de l'export statique (bundles minifiés).
    "desktop/**",
    // Runtime JS généré par Wails quand on compile sans -skipbindings.
    "wailsjs/**",
  ]),
]);

export default eslintConfig;
