// Proposed separate QA-only config at repository root; does not edit registered suites.
import { defineConfig } from '@playwright/test'
import base from './playwright.config'
export default defineConfig({ ...base, testDir: './qa', testMatch: '**/prebrew-acceptance.pw.ts', fullyParallel: false })
