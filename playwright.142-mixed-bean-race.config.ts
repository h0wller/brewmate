import { defineConfig } from '@playwright/test'
import journal from './playwright.journal-recovery.config'
export default defineConfig({
  ...journal,
  testMatch: '**/142-mixed-bean-race.pw.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
})
