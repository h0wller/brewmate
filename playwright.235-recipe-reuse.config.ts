import base from './playwright.config'
import { defineConfig } from '@playwright/test'
export default defineConfig({ ...base, testDir: './qa', testMatch: '**/235-recipe-reuse.pw.ts', use: { ...base.use, serviceWorkers: 'block' } })
