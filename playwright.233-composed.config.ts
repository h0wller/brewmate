import base from './playwright.config'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  ...base,
  testDir: './qa',
  testMatch: '**/233-composed.pw.ts',
  use: { ...base.use, serviceWorkers: 'block' },
})
