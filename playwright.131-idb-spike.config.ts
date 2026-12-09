import {defineConfig} from '@playwright/test'
import base from './playwright.config'
export default defineConfig({...base,testDir:'./qa',testMatch:'**/131-idb-spike.pw.ts',workers:1,retries:0,reporter:'list',use:{...base.use,serviceWorkers:'block'},webServer:{command:'node qa/131-idb-spike-server.mjs',url:'http://127.0.0.1:4173/__health',reuseExistingServer:false,timeout:30000}})
