import {defineConfig} from '@playwright/test'
import base from './playwright.131-idb-spike.config'
export default defineConfig({...base,testMatch:'**/131-recovery-envelope.pw.ts'})
