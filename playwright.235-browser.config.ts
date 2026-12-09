import base from './playwright.config'
import { defineConfig } from '@playwright/test'
export default defineConfig({ ...base, testDir: './qa', testMatch: '**/235-sieve-browser.pw.ts', use: { ...base.use, serviceWorkers: 'block' } })
