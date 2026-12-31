import { defineConfig, devices } from '@playwright/test'

// Test-only config for the Moccamaster dryness contract. Deliberately outside the CI testMatch.
// Dev server: the scenario needs no OCR runtime. PW_EXE: optional preinstalled Chromium.
export default defineConfig({
  testDir: './e2e', testMatch: ['**/enso-moccamaster-dryness-dilution.pw.ts'], workers: 1, reporter: 'list',
  use: { baseURL: 'http://localhost:5199' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.PW_EXE } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: { command: 'npx vite --port 5199 --strictPort', url: 'http://localhost:5199', reuseExistingServer: false, timeout: 120_000 },
})
