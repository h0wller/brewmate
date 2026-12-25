import { defineConfig } from '@playwright/test'
import config from './playwright.config'

/* Изолированный стенд mixed-version (#146): только этот файл тестов.
   BREWMATE_OLD_CHECKOUT=<checkout> дополнительно поднимает реальную старую
   сборку на 127.0.0.1:4174 (паттерн playwright.134-current-saved-read.config.ts).
   Production-код не меняется: стенд использует существующий pwa-server main. */
const old = process.env.BREWMATE_OLD_CHECKOUT
const current = config.webServer
const oldBase = typeof config.use?.baseURL === 'string' ? new URL(config.use.baseURL) : undefined
if (oldBase) oldBase.port = '4174'
export default defineConfig({
  ...config,
  testDir: './e2e',
  testMatch: '**/mixed-version.pw.ts',
  workers: 1,
  webServer: old && current && oldBase && !Array.isArray(current) ? [
    current,
    { command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4174 --strictPort',
      cwd: old, url: oldBase.origin, timeout: 180_000 },
  ] : current,
})
