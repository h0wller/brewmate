import { defineConfig } from '@playwright/test'
import journal from './playwright.journal-recovery.config'

export default defineConfig({
  ...journal,
  testMatch: '**/142-local-writers.pw.ts',
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/writers',
  webServer: { ...journal.webServer, reuseExistingServer: false },
})
