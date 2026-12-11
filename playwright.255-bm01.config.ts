import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({ ...config, testDir: './qa', testMatch: '**/255-bm01-core-loop.pw.ts' })
