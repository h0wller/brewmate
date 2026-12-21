import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testMatch: ['**/water-profiles.pw.ts', '**/v60-water.pw.ts', '**/water-concentrates.pw.ts', '**/405-dose-picker.pw.ts'],
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }, { name: 'webkit', use: { browserName: 'webkit' } }],
})
