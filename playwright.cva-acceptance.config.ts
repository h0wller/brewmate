import { defineConfig, devices } from '@playwright/test'

// Isolated acceptance run: never change the general browser suite or deploy.
export default defineConfig({
  testDir: '.',
  testMatch: ['**/e2e/cupping.pw.ts', '**/qa/cva-acceptance.pw.ts'],
  grep: /CVA-103/,
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  outputDir: './test-results/cva-acceptance',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    serviceWorkers: 'allow',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'cva-chromium-touch', use: { ...devices['Pixel 7'], browserName: 'chromium' } },
    { name: 'cva-webkit-touch', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
  ],
  webServer: {
    command: 'node scripts/e2e/pwa-server.mjs',
    url: 'http://127.0.0.1:4173/__e2e/health',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
