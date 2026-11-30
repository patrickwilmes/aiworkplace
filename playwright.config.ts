import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const PORT = 4173;
// Shared with the server process (webServer.env) and the tests, which inspect the fixture repos.
process.env.E2E_DIR ??= path.join(os.tmpdir(), 'aiworkplace-e2e');

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // Drives the Chrome that is already installed; no browser download needed.
    channel: process.env.E2E_BROWSER === 'chromium' ? undefined : 'chrome',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npx tsx e2e/server.ts',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { E2E_DIR: process.env.E2E_DIR, E2E_PORT: String(PORT), NODE_ENV: 'production' },
  },
});
