import {defineConfig} from '@playwright/test'
import base from './playwright.131-sw-navigation.config'
export default defineConfig({...base,testMatch:'**/131-sw-excluded-route.pw.ts',timeout:90000,webServer:{command:'node qa/131-sw-excluded-route-server.mjs',url:'http://127.0.0.1:4173/__health',reuseExistingServer:false,timeout:30000}})
