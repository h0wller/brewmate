import { defineConfig } from '@playwright/test'
import shell from './playwright.bmux-shell.config'

export default defineConfig({
  ...shell,
  testMatch: '**/bmux-s01.pw.ts',
  outputDir: './test-results/bmux-s01',
  use: { ...shell.use, hasTouch: true },
})
