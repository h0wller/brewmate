import { defineConfig } from '@playwright/test'

// Uses the existing repository PWA preview harness; no production writes.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/first-brew-import-231.pw.ts',
  timeout: 260_000,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'allow',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'node scripts/e2e/pwa-server.mjs',
    url: 'http://127.0.0.1:4173/__e2e/health',
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
