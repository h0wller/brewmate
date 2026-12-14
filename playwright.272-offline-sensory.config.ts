import { defineConfig } from '@playwright/test'
import lifecycleConfig from './playwright.config'
export default defineConfig({ ...lifecycleConfig, testDir: './qa', testMatch: '**/272-offline-sensory.pw.ts', workers: 1, retries: 0, reporter: 'list' })
