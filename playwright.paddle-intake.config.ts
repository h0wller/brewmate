import { defineConfig } from '@playwright/test'

// Standalone controlled checks. No staged models, CI registration or optical score.
const enabled = process.env.VITE_BM_PADDLE_EXPERIMENT === '1'
const port = enabled ? 5184 : 5185
const baseURL = 'http://127.0.0.1:'+port
export default defineConfig({
  testDir:'./e2e', testMatch:'paddle-variety.pw.ts', workers:1, timeout:90_000,
  use:{baseURL, serviceWorkers:'block'},
  projects:[
    {name:'chromium',use:{browserName:'chromium',launchOptions:{executablePath:process.env.BM_CHROMIUM_PATH}}},
    {name:'webkit',use:{browserName:'webkit'}},
  ],
  webServer:{
    command:'node_modules/.bin/vite --host 127.0.0.1 --port '+port+' --strictPort',
    url:baseURL, reuseExistingServer:false, gracefulShutdown:{signal:'SIGTERM',timeout:5000},
    env:{VITE_BM_PADDLE_EXPERIMENT:enabled?'1':'0',VITE_BM_RECIPE_STUDY:'0'},
  },
})
