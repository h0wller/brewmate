import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testDir: './qa',
  testMatch: '**/extraction.pw.ts',
  workers: 1,
  use: { ...config.use, serviceWorkers: 'block' },
})
