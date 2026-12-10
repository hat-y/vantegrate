import { defineConfig, devices } from '@playwright/test';

/**
 * Frontend e2e against the Rust backend (T54, S2, S32). The suite is black box: real browser ->
 * `next dev` (BFF) -> `vantegrate-core-api` -> Postgres, with the acme / globex / bravik-tool
 * seeds. It does NOT start any server: `scripts/e2e/run-e2e.sh` builds and seeds everything,
 * starts the API and `next dev`, then runs `playwright test` with these variables:
 *   E2E_WEB_PORT    port of `next dev`; tenants are http://<slug>.localhost:<port> (default 3950)
 *   E2E_API_URL     the Rust API, for the public web-chat calls (default http://127.0.0.1:3948)
 *   E2E_PASSWORD    the SEED_PASSWORD of the seeded users
 *   E2E_OUTPUT_DIR  where traces / failure artifacts go (default test-results)
 *   E2E_<SLUG>_URL  optional full base URL of one tenant (ACME, GLOBEX, BRAVIK_TOOL)
 *
 * Only `tests/e2e/rust/**` runs here. The older specs next to it (`tests/e2e/*.spec.ts`) were
 * written for the TypeScript backend (username login, port 3010, "Confirmar" disabled) and are
 * not part of this suite.
 */
export default defineConfig({
  testDir: './tests/e2e/rust',
  testMatch: '**/*.spec.ts',
  outputDir: process.env.E2E_OUTPUT_DIR ?? 'test-results',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  // `next dev` compiles each route on first use: be generous, but never sleep.
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
