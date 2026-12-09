import { defineConfig } from '@playwright/test'
import lifecycleConfig from './playwright.config'

// Separate from the lifecycle/Service Worker suite: no SW interception
// is needed here, and all synthetic sync requests must be observable.
export default defineConfig({
  ...lifecycleConfig,
  testDir: './qa',
  testMatch: ['**/journal-recovery.pw.ts', '**/232-unseen-marker.pw.ts', '**/recipe-only-opaque.pw.ts'],
  workers: 1,
  use: {
    ...lifecycleConfig.use,
    serviceWorkers: 'block',
  },
})
