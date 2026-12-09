import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './qa', testMatch: '**/142-bean-native-lock.pw.ts', workers: 1, retries: 0, timeout: 45000,
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:4173', serviceWorkers: 'block', trace: 'retain-on-failure' },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort', url: 'http://127.0.0.1:4173/qa/142-bean-native-lock.html', reuseExistingServer: false },
})
