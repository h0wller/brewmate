import { defineConfig, devices } from '@playwright/test'
import config from './playwright.config'
const old = process.env.BREWMATE_OLD_CHECKOUT
const current = config.webServer
export default defineConfig({
  ...config,
  projects: process.env.BREWMATE_TEST_WEBKIT === '1'
    ? [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }]
    : config.projects,
  testMatch: '**/134-current-saved-read.pw.ts',
  webServer: old && current && !Array.isArray(current) ? [
    current,
    { command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4174 --strictPort',
      cwd: old, url: 'http://127.0.0.1:4174', timeout: 180_000 },
  ] : current,
})
