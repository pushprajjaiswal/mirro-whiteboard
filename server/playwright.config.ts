import { defineConfig } from '@playwright/test';

// Runs against a live server: E2E_URL=https://your-app npm run e2e (defaults to local).
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: process.env.E2E_URL ?? 'http://localhost:4100', viewport: { width: 1280, height: 800 } },
});
