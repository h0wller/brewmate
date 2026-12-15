import { defineConfig } from '@playwright/test'
import lifecycleConfig from './playwright.config'

// Separate from the lifecycle/Service Worker suite: no SW interception
// is needed here, and all synthetic sync requests must be observable.
export default defineConfig({
  ...lifecycleConfig,
  testDir: './qa',
  testMatch: ['**/journal-recovery.pw.ts', '**/131-d1-d6.pw.ts', '**/142-bean-edit-conflict.pw.ts'],
  workers: 1,
  use: {
    ...lifecycleConfig.use,
    serviceWorkers: 'block',
  },
})
