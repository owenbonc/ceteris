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
    // A leading underscore marks a parameter a signature needs and the body doesn't use, as in stubs.
    rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
  },
  {
    // Rule 5: the UI reaches the engine only through the bridge's masked views.
    files: ['apps/desktop/renderer/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@ceteris/contracts/engine', '@ceteris/engine-bridge/*', '**/contracts/src/engine*', '**/engine-bridge/src/**'],
              message: 'Full engine results stay behind the bridge (rule 5): import from @ceteris/engine-bridge.',
            },
          ],
        },
      ],
    },
  },
]);
