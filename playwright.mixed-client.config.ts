import { defineConfig } from '@playwright/test'
import config from './playwright.config'

if (!process.env.BREWMATE_E2E_BASE_DIR) throw new Error('Mixed-client evidence requires an actual pre-feature checkout')
export default defineConfig({
  ...config,
  testDir: './qa',
  testMatch: '**/mixed-client.pw.ts',
  workers: 1,
  webServer: { ...config.webServer, reuseExistingServer: false },
})
