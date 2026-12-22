import { defineConfig } from '@playwright/test';

/**
 * The browser walk-through: `npm run e2e --workspace @haemos/web`.
 *
 * It starts its OWN servers on their own ports — a throwaway API on a fresh
 * embedded database, and a web app built into its own directory — so it can
 * run beside a developer's `npm run dev` without touching its data. Nothing it
 * records outlives the run: the database is created empty each time
 * (`e2e/serve-api.mjs`), and the seeder there loads reference data only.
 *
 * One worker, in order. The walk is one story — a donor's donation becoming a
 * released unit, then a cold-chain excursion and a stock count against it —
 * and each step depends on the record the last one made.
 *
 * Browser: the installed Microsoft Edge on Windows (no download), Playwright's
 * Chromium elsewhere (CI installs it). HAEMOS_E2E_CHANNEL overrides.
 */

const WEB_PORT = 3100;
const API_PORT = 3101;
const channel =
  process.env['HAEMOS_E2E_CHANNEL'] ?? (process.platform === 'win32' ? 'msedge' : undefined);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Dev-mode compilation of each screen on first visit is most of the time.
  timeout: 30 * 60_000,
  expect: { timeout: 120_000 },
  reporter: process.env['CI'] === undefined ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${String(WEB_PORT)}`,
    ...(channel === undefined ? {} : { channel }),
    reducedMotion: 'reduce',
    actionTimeout: 120_000,
    navigationTimeout: 180_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/serve-api.mjs',
      url: `http://127.0.0.1:${String(API_PORT)}/api/v1/health`,
      env: { PORT: String(API_PORT) },
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'pipe',
    },
    {
      command: `npx next dev --turbopack --port ${String(WEB_PORT)} --hostname 127.0.0.1`,
      url: `http://127.0.0.1:${String(WEB_PORT)}/inventory/counts`,
      env: {
        RAYON_NUM_THREADS: '2',
        HAEMOS_API_URL: `http://127.0.0.1:${String(API_PORT)}/api/v1`,
        HAEMOS_NEXT_DIST_DIR: '.next-e2e',
      },
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: 'pipe',
    },
  ],
});
