import { defineConfig, devices } from '@playwright/test'

// Run with VITE_BM_PADDLE_EXPERIMENT=1 and BM_PADDLE_ASSETS=... to check
// the opt-in build, or with the flag unset to check its OFF boundary.
const port = 4281
export default defineConfig({
  testDir: './e2e', testMatch: '**/experimental-label-crop.pw.ts', workers: 1, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:' + port, serviceWorkers: 'block' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: process.env.BM_QA_CHROMIUM ? { executablePath: process.env.BM_QA_CHROMIUM } : undefined } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: 'node scripts/prepare-local-ocr.mjs && node_modules/.bin/vite build --configLoader runner && node_modules/.bin/vite preview --configLoader runner --host 127.0.0.1 --port ' + port + ' --strictPort',
    url: 'http://127.0.0.1:' + port, reuseExistingServer: false, timeout: 180_000,
  },
})
