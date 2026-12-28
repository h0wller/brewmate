import { defineConfig } from '@playwright/test'

// Run against a build produced with the same VITE_BM_WEBMCP value.
const native = process.env.BM_WEBMCP_NATIVE === '1'
const executablePath = process.env.BM_WEBMCP_TEST_EXECUTABLE
export default defineConfig({
  testDir: './qa/webmcp',
  testMatch: '**/readonly-timer.pw.ts',
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4269',
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name:'chromium', use:{browserName:'chromium', launchOptions:{
      ...(executablePath ? {executablePath} : {}),
      ...(native ? {args:['--enable-features=WebMCPTesting','--enable-blink-features=WebMCP,WebMCPTesting']} : {}),
    }} },
    ...(!native ? [{name:'webkit',use:{browserName:'webkit' as const}}] : []),
  ],
  webServer: {
    command:'npm run preview -- --host 127.0.0.1 --port 4269 --strictPort',
    url:'http://127.0.0.1:4269',
    reuseExistingServer:false,
    timeout:120_000,
  },
})
