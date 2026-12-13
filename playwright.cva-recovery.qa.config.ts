import { defineConfig } from '@playwright/test'
import base from './playwright.config'
export default defineConfig({ ...base, testMatch: ['**/cupping.pw.ts', '**/cva-draft-recovery.qa.pw.ts'] })
