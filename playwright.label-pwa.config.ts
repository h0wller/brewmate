import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
 testDir:'./e2e',testMatch:['**/ocr-scan-cycle.pw.ts','**/276-draft-update.pw.ts','**/bean-create-confirm.pw.ts','**/coffee-lab-loop.pw.ts'],workers:1,reporter:'list',
 use:{baseURL:'http://127.0.0.1:4173',serviceWorkers:'allow',video:'off'},
 projects:[{name:'chromium',use:{...devices['Desktop Chrome']}},{name:'webkit',use:{...devices['Desktop Safari']}}],
 webServer:{command:'node scripts/e2e/pwa-server.mjs',url:'http://127.0.0.1:4173/__e2e/health',reuseExistingServer:false,timeout:180000}
})
