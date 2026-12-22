import { defineConfig, devices } from '@playwright/test'

/* Два независимых браузерных контекста на одном стенде: QR-обмен между устройствами.
   Стенд хранит сессии файлами во временном каталоге: они переживают перезапуск Vite,
   но удаляются по TTL 24 часа и остаются временными. */
export default defineConfig({
  testDir: './qa/pairing',
  // flag-off.pw.ts проверяется отдельной конфигурацией без VITE_BM_PAIRING.
  testMatch: '**/two-devices.pw.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  use: { baseURL: 'http://127.0.0.1:4191' },
  projects: [
    { name: 'chromium-320', use: { ...devices['Desktop Chrome'], viewport: { width: 320, height: 720 } } },
    { name: 'chromium-390', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } } },
    { name: 'webkit-320', use: { ...devices['Desktop Safari'], viewport: { width: 320, height: 720 } } },
    { name: 'webkit-390', use: { ...devices['Desktop Safari'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: 'npm run dev -- --config qa/pairing/vite.pairing.config.ts',
    url: 'http://127.0.0.1:4191/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
