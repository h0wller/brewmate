import { defineConfig, devices } from '@playwright/test'

// Chromium and WebKit on touch devices for the cupping flows; the specs set their
// own width and theme. Isolated acceptance run: never change the general browser
// suite or deploy.
export default defineConfig({
  testDir: './e2e',
  testMatch: ['**/cupping.pw.ts'],
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  outputDir: './test-results/cupping-matrix',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    serviceWorkers: 'allow',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'cupping-chromium-touch', use: { ...devices['Pixel 7'], browserName: 'chromium' } },
    { name: 'cupping-webkit-touch', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
  ],
  webServer: {
    command: 'node scripts/e2e/pwa-server.mjs',
    url: 'http://127.0.0.1:4173/__e2e/health',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
