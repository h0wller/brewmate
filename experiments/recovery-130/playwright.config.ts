import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './qa', testMatch: '**/recovery-130-roundtrip.pw.ts',
  workers: 1, retries: 0, forbidOnly: true, timeout: 60000,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:4173', serviceWorkers: 'block', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: { command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort', url: 'http://127.0.0.1:4173', reuseExistingServer: false, timeout: 60000 },
})
