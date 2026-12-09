import { defineConfig } from '@playwright/test'
import journalConfig from './playwright.journal-recovery.config'
export default defineConfig({
  ...journalConfig,
  testMatch: '**/232-unseen-marker.pw.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { ...journalConfig.use, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
})
