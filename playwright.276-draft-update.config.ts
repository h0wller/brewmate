import { defineConfig } from '@playwright/test'
import lifecycle from './playwright.config'
export default defineConfig({ ...lifecycle, testDir: './qa', testMatch: '**/276-draft-update.pw.ts', workers: 1, reporter: 'list' })
