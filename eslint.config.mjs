import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  // .claude/ holds other sessions' worktrees when this runs from the main checkout.
  globalIgnores(['**/dist/', '**/out/', '**/release/', '**/coverage/', '**/public/pyodide/', '.claude/', 'docs/', 'engine/']),
  js.configs.recommended,
  { files: ['**/*.{js,mjs,cjs}'], languageOptions: { globals: globals.node } },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
  },
]);
