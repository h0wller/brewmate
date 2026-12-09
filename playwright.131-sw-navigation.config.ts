import {defineConfig} from '@playwright/test'
import base from './playwright.131-raw-capture.config'
export default defineConfig({...base,testMatch:'**/131-sw-navigation.pw.ts',timeout:60000,use:{...base.use,serviceWorkers:'allow'}})
