import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.BM_QR_PORT ?? 4197)
const origin = `http://127.0.0.1:${port}`
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.pw.ts',
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: 'node node_modules/vite/bin/vite.js build --config experiments/qr-label-scan/vite.config.ts && node node_modules/vite/bin/vite.js preview --config experiments/qr-label-scan/vite.config.ts --host 127.0.0.1 --port ' + port + ' --strictPort',
    cwd: repoRoot,
    url: origin,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
