import base from './playwright.config'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  ...base,
  testDir: './qa',
  testMatch: '**/233-attribution-browser.pw.ts',
  use: { ...base.use, serviceWorkers: 'block' },
})
