import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir:'./e2e',testMatch:'**/compact-label-entry.pw.ts',workers:1,reporter:'list',
  use:{baseURL:'http://127.0.0.1:4173',serviceWorkers:'block',video:'off'},
  projects:[{name:'chromium',use:{...devices['Desktop Chrome']}},{name:'webkit',use:{...devices['Desktop Safari']}}],
  webServer:{command:'node scripts/prepare-local-ocr.mjs && node_modules/.bin/vite build --configLoader runner && node_modules/.bin/vite preview --configLoader runner --host 127.0.0.1 --port 4173 --strictPort',url:'http://127.0.0.1:4173',reuseExistingServer:false,timeout:180000}
})
