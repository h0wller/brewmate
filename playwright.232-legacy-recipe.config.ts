import { defineConfig } from '@playwright/test'
import journal from './playwright.journal-recovery.config'
export default defineConfig({
  ...journal,
  testMatch: '**/232-legacy-recipe.pw.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  webServer: { command: 'node qa/232-legacy-recipe-server.mjs', url: 'http://127.0.0.1:4173/__e2e/health', reuseExistingServer: false, timeout: 30_000 },
})
