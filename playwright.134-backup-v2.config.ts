import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './qa',
  testMatch: '**/134-backup-v2.pw.ts',
  workers: 1,
  use: { ...config.use, serviceWorkers: 'block' },
  webServer: { ...config.webServer, reuseExistingServer: false },
})
