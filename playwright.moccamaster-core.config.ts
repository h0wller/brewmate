import { defineConfig, devices } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  testMatch: '**/first-bag.pw.ts',
  grep: /Moccamaster pack to two cups/,
  outputDir: 'test-results/moccamaster-core',
  use: {...config.use, video: 'on'},
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
})
