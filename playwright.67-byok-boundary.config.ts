import { defineConfig } from '@playwright/test'
import lifecycle from './playwright.config'
export default defineConfig({
  ...lifecycle,
  testDir: './qa',
  testMatch: '**/67-byok-boundary.pw.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { ...lifecycle.use, serviceWorkers: 'block' },
})
