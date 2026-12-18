import { defineConfig, devices } from '@playwright/test'

const origin = 'http://127.0.0.1:' + 4197

export default defineConfig({
  testDir:'./qa/room-cva',testMatch:'host.pw.ts',workers:1,timeout:80_000,
  grep:process.env.BM_HOST_TEST_CODE_ONLY === '1' ? /@code-only/ : /^(?!.*@code-only)/,
  use:{baseURL:origin},
  projects:[
    {name:'chromium',use:{...devices['Pixel 7']}},
    {name:'webkit',use:{...devices['iPhone 13']}},
  ],
  webServer:{
    command:'node node_modules/vite/bin/vite.js --bypass-lock --config qa/room-cva/vite.host.config.ts',
    url:origin,
    reuseExistingServer:false,
  },
})
