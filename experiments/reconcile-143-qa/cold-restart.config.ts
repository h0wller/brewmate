import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './qa', testMatch: '**/recovery-130-roundtrip.pw.ts',
  workers: 1, retries: 0, forbidOnly: true, timeout: 90000,
  reporter: 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
