import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testMatch: ['**/grind-offline-cycle.pw.ts', '**/grind-setup-mobile.pw.ts', '**/redclix-guard.pw.ts'],
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }, { name: 'webkit', use: { browserName: 'webkit' } }],
})
