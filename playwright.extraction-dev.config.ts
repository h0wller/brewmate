import { defineConfig } from '@playwright/test'
import config from './playwright.extraction.config'

// Run the actual React development build; production StrictMode does not
// replay effect setup/cleanup, so the preview test alone is insufficient.
export default defineConfig({
  ...config,
  grep: /StrictMode:/,
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
