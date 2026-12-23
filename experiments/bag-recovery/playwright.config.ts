import { defineConfig, devices } from '@playwright/test'

// Isolated experiment only: run from the repository root with
// npx playwright test --config experiments/bag-recovery/playwright.config.ts
export default defineConfig({
  testDir: '.',
  testMatch: ['bagRecovery.pw.ts'],
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4180',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4180 --strictPort',
    url: 'http://127.0.0.1:4180/',
    reuseExistingServer: false,
    timeout: 180_000,
    cwd: process.cwd(),
  },
})
