import { defineConfig, devices } from '@playwright/test'
const origin='http://127.0.0.1:4189'
export default defineConfig({testDir:'./qa/room-cva',testMatch:'self-service-oauth.pw.ts',workers:1,timeout:80_000,
  use:{baseURL:origin,serviceWorkers:'block',trace:'retain-on-failure'},
  projects:[{name:'chromium',use:{...devices['Pixel 7']}},{name:'webkit',use:{...devices['iPhone 13']}}],
  webServer:{command:'node node_modules/vite/bin/vite.js --config qa/room-cva/vite.room.config.ts',url:origin,reuseExistingServer:false},
})
