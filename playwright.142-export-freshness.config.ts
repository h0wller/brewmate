import { defineConfig } from '@playwright/test'
import journal from './playwright.journal-recovery.config'

export default defineConfig({
  ...journal,
  testMatch: '**/142-export-freshness.pw.ts',
  retries: 0,
  workers: 1,
  reporter: 'list',
  webServer: { ...journal.webServer, reuseExistingServer: false },
})
