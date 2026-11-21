import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * `fileURLToPath`, not `new URL(...).pathname`: on Windows the latter yields
 * "/C:/Users/..." with a leading slash, which no resolver accepts.
 */
const contractsEntry = fileURLToPath(
  new URL('../../packages/contracts/src/index.ts', import.meta.url),
);

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    // The schema verification harness boots a PostgreSQL WASM instance and
    // applies ten migrations, so it needs more than the default budget.
    testTimeout: 240_000,
    hookTimeout: 240_000,
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/db/migrations/**'],
    },
  },
  resolve: {
    alias: { '@haemos/contracts': contractsEntry },
  },
});
