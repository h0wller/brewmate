import {defineConfig,devices} from '@playwright/test'
const port=Number(process.env.BM_PADDLE_SMOKE_PORT??5191)
if(!Number.isSafeInteger(port)||port<1024||port>65535)throw Error('Invalid local pilot port')
export default defineConfig({testDir:'./e2e',testMatch:'paddle-runtime-smoke.pw.ts',workers:1,timeout:90000,
  use:{baseURL:'http://127.0.0.1:'+port,serviceWorkers:'block'},
  projects:[{name:'chromium',use:{...devices['Desktop Chrome']}},{name:'webkit',use:{...devices['Desktop Safari']}}]})
