import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.PF_PORT || 8090);
const baseURL = process.env.PF_URL || `http://127.0.0.1:${PORT}/`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180000,
  expect: { timeout: 30000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: process.env.PF_CHROME || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    },
  },
  webServer: process.env.PF_URL
    ? undefined
    : {
        command: `PORT=${PORT} node serve.mjs`,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 30000,
      },
});
