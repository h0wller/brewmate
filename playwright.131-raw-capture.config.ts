import {defineConfig} from '@playwright/test'
import base from './playwright.131-idb-spike.config'
export default defineConfig({...base,testMatch:'**/131-raw-capture.pw.ts',webServer:{command:'node qa/131-raw-capture-server.mjs',url:'http://127.0.0.1:4173/__health',reuseExistingServer:false,timeout:30000}})
