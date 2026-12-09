import base from './playwright.config'
import { defineConfig } from '@playwright/test'
export default defineConfig({ ...base, testDir: './qa', testMatch: '**/236-editor-instructions.pw.ts', use: { ...base.use, serviceWorkers: 'block' } })
