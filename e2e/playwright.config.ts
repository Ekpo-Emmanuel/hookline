/**
 * Browser tests of the dashboard against a real API and worker. Build both first:
 * `pnpm typecheck && pnpm build:web`.
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  globalSetup: './global-setup.ts',
  outputDir: './.results',
  // The tests share one seeded stack, and some change it.
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:3101',
    trace: 'retain-on-failure',
  },
});
