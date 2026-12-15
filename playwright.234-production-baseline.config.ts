import { defineConfig } from '@playwright/test'
import lifecycleConfig from './playwright.config'
export default defineConfig({ ...lifecycleConfig, testDir: './qa', testMatch: '**/234-production-baseline.pw.ts', workers: 1, retries: 0, reporter: 'list' })
