import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const fullResults = {
  group: ['@ceteris/contracts/engine', '@ceteris/engine-bridge/*', '**/contracts/src/engine*', '**/engine-bridge/src/**'],
  message: 'Full engine results stay behind the bridge (rule 5): import from @ceteris/engine-bridge.',
};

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
    // Rule 5: the UI reaches the engine only through the bridge's masked views, and only the store holds the bridge.
    files: ['apps/desktop/renderer/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [fullResults, { group: ['**/state/*'], message: 'The store’s parts are private to it, the bridge among them (rule 5): import from its index.' }],
          paths: [
            {
              name: '@ceteris/engine-bridge',
              importNames: ['createBridge', 'Bridge'],
              message: 'Only the store holds the bridge (rule 5): use its actions and engine.',
            },
          ],
        },
      ],
    },
  },
  {
    // An input method's Enter and Escape are its own (SPEC section 10), and only ui/keys.ts asks whether one is composing.
    files: ['apps/desktop/renderer/src/**'],
    ignores: ['**/ui/keys.ts', '**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: ':matches(Literal[value=/^(Enter|Escape)$/], Property[key.name=/^(Enter|Escape)$/])', message: 'Ask isEnter or isEscape (ui/keys.ts), which leave the key to an input method that is composing.' },
      ],
    },
  },
  { files: ['apps/desktop/renderer/src/state/**'], rules: { 'no-restricted-imports': ['error', { patterns: [fullResults] }] } },
]);
