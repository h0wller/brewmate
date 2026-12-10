import { defineConfig } from '@playwright/test'
import base from './playwright.config'
export default defineConfig({...base,testDir:'./qa',testMatch:'**/142-grind-ui-integration.pw.ts',workers:1,retries:0,use:{...base.use,serviceWorkers:'block'}})
