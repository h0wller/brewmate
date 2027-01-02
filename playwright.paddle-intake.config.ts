import {defineConfig,devices} from '@playwright/test'
const port=Number(process.env.BM_PADDLE_SMOKE_PORT??5191)
export default defineConfig({testDir:'./e2e',testMatch:'paddle-variety.pw.ts',workers:1,timeout:60000,use:{baseURL:'http://127.0.0.1:'+port,serviceWorkers:'block'},projects:[{name:'chromium',use:{...devices['Desktop Chrome']}},{name:'webkit',use:{...devices['Desktop Safari']}}]})
