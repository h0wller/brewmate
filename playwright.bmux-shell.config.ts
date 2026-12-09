import { defineConfig } from '@playwright/test'

const origin = 'http://127.0.0.1:43185'

export default defineConfig({
  testDir: './qa',
  testMatch: '**/bmux-shell.pw.ts',
  outputDir: './test-results/bmux-shell',
  reporter: 'list',
  forbidOnly: true,
  workers: 1,
  use: {
    baseURL: origin,
    browserName: 'chromium',
    serviceWorkers: 'allow',
    viewport: { width: 390, height: 844 },
    launchOptions: { executablePath: process.env.BMUX_CHROMIUM_PATH },
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 43185 --strictPort',
    url: origin,
    reuseExistingServer: false,
    timeout: 30_000,
  },
})
