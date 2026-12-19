import { defineConfig } from '@playwright/test'
import config from './playwright.config'

export default defineConfig({
  ...config,
  grep: /reusing a profile name|V60 profile change|bean card opens|three paused V60|V60 saved grinder|WebKit cold offline V60|V60 editor|only V60 trial|quick local decision|two actual journal writes|trial checks fresh source/,
  use: { ...config.use, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // The two-write test explicitly launches Chromium.
    { name: 'webkit', use: { browserName: 'webkit' }, grepInvert: /two actual journal writes/ },
  ],
})
