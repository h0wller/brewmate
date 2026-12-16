import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './experiments/cupping-room',
  testMatch: '**/entry.pw.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4140' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(process.env.BREWMATE_TEST_WEBKIT === '1' ? [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }] : []),
  ],
  webServer: [
    {
      command: 'node experiments/cupping-room/room.mjs',
      env: { PORT: '4138' },
      url: 'http://127.0.0.1:4138',
      timeout: 10000,
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 4140 --strictPort',
      env: { VITE_CUPPING_ROOM_ORIGIN: 'http://127.0.0.1:4138' },
      url: 'http://127.0.0.1:4140',
      timeout: 25000,
    },
  ],
})
