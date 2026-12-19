import {defineConfig,devices} from '@playwright/test'
import config from './playwright.config'
export default defineConfig({...config,testDir:'./qa',testMatch:'recipe-grind-preservation.pw.ts',projects:[
{name:'chromium',use:{...devices['Pixel 7']}},
{name:'webkit',use:{...devices['iPhone 13']}},
]})
