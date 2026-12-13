import { defineConfig } from 'vitest/config';

// Booting Pyodide with pandas and statsmodels takes seconds, more when parallel agents share the machine.
export default defineConfig({ test: { testTimeout: 120_000, hookTimeout: 120_000 } });
