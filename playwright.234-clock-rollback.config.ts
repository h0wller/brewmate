import { defineConfig } from '@playwright/test'
import base from './playwright.config'
export default defineConfig({...base,testDir:'./qa',testMatch:'**/234-clock-rollback.pw.ts',workers:1,retries:0,reporter:'list',use:{...base.use,serviceWorkers:'block'}})
