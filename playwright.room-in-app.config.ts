import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir:'./qa/room-cva',testMatch:'in-app.pw.ts',workers:1,timeout:80_000,
  use:{baseURL:'http://127.0.0.1:4189'},
  projects:[
    {name:'chromium',use:{...devices['Pixel 7']}},
    {name:'webkit',use:{...devices['iPhone 13']}},
  ],
  webServer:{
    command:'node node_modules/vite/bin/vite.js --config qa/room-cva/vite.room.config.ts',
    url:'http://127.0.0.1:4189',
    reuseExistingServer:false,
  },
})
