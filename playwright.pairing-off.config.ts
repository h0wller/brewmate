import { defineConfig, devices } from '@playwright/test'

/* Сборка без VITE_BM_PAIRING: QR-обмен должен быть полностью скрыт.
   Отдельный сервер (4192), чтобы не пересекаться с QA-стендом обмена (4191). */
export default defineConfig({
  testDir: './qa/pairing',
  testMatch: '**/flag-off.pw.ts',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4192' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4192 --strictPort',
    url: 'http://127.0.0.1:4192/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
