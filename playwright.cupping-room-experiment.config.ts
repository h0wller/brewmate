import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './experiments/cupping-room',
  testMatch: '**/room.pw.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4137' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(process.env.BREWMATE_TEST_WEBKIT === '1' ? [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }] : []),
  ],
  webServer: {
    command: 'node experiments/cupping-room/room.mjs',
    url: 'http://127.0.0.1:4137',
    timeout: 10000,
  },
})
