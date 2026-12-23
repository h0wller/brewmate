import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './e2e',
  testMatch: ['**/mukera-switch.pw.ts', '**/coffee-lab-loop.pw.ts', '**/ocr-partial-label.pw.ts'],
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }, { name: 'webkit', use: { browserName: 'webkit' } }],
})
