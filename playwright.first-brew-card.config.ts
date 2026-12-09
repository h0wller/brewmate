import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './qa',
  testMatch: '**/first-brew-card-231.pw.ts',
  timeout: 20_000,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4174',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4174 --strictPort',
    url: 'http://127.0.0.1:4174/qa/first-brew-card-231/',
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
