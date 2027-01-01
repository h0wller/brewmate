import { defineConfig, devices } from '@playwright/test'
import { nativePwaPort, pwaOrigin } from './scripts/e2e/pwaPort.mjs'

const selectedPort = process.env.BM_E2E_PORT
const port = nativePwaPort(selectedPort)
const origin = pwaOrigin(port)

export default defineConfig({
  testDir: './e2e',
  testMatch: ['**/primary-entries.pw.ts', '**/bean-method.pw.ts', '**/beanview-async-protection.pw.ts', '**/276-draft-update.pw.ts', '**/brew-lifecycle.pw.ts', '**/companion-local-history.pw.ts', '**/enso-guidance.pw.ts', '**/enso-timing.pw.ts', '**/enso-liked-criteria.pw.ts', '**/enso-cooling-preserve-aroma.pw.ts', '**/enso-strength-comparison.pw.ts', '**/enso-sweetness-comparison.pw.ts', '**/moccamaster-phase.pw.ts', '**/enso-moccamaster-strength-comparison.pw.ts', '**/enso-switch-strength-comparison.pw.ts', '**/switch-sweetness.pw.ts', '**/moccamaster-sweetness-memory.pw.ts', '**/enso-moccamaster-strength-save.pw.ts', '**/enso-moccamaster-strength-memory.pw.ts', '**/moccamaster-water-advice.pw.ts', '**/moccamaster-actual-water.pw.ts', '**/moccamaster-repeat-lineage.pw.ts', '**/body-strength.pw.ts', '**/body-other-methods.pw.ts', '**/enso-guided-cue.pw.ts', '**/enso-linked-review-cue.pw.ts', '**/acid-slow.pw.ts', '**/enso-dryness.pw.ts', '**/enso-dryness-save.pw.ts', '**/enso-dryness-memory.pw.ts', '**/enso-outcome-v2-mixed.pw.ts', '**/enso-strength-outcome-backup.pw.ts', '**/enso-strength-save.pw.ts', '**/enso-strength-memory.pw.ts', '**/brew-observation.pw.ts', '**/brew-observation-backup.pw.ts', '**/guided-first.pw.ts', '**/in-cup-trial.pw.ts', '**/cupping.pw.ts', '**/journal-comparison.pw.ts', '**/journal-return.pw.ts', '**/journal-safe-actions.pw.ts', '**/settings-journal-readability.pw.ts', '**/settings-operation.pw.ts', '**/v60-manual-extraction.pw.ts', '**/journal-rating-filter.pw.ts', '**/journal-rating-filter-contrast.pw.ts', '**/bean-library-search.pw.ts', '**/bean-create-confirm.pw.ts', '**/library-rows.pw.ts', '**/lab-groups.pw.ts', '**/first-brew-intent.pw.ts', '**/switch-next.pw.ts', '**/today-weekly.pw.ts', '**/today-workspace.pw.ts', '**/living-enso-continuity.pw.ts', '**/grind-setup-mobile.pw.ts', '**/redclix-guard.pw.ts', '**/ai-settings-clarity.pw.ts', '**/first-bag.pw.ts', '**/paddle-variety.pw.ts', '**/qr-intake.pw.ts', '**/paddle-runtime-smoke.pw.ts', '**/same-lot-recipe.pw.ts', '**/roaster-plan.pw.ts', '**/v60-offline-repeat.pw.ts', '**/v60-series.pw.ts', '**/v60-series-report.pw.ts', '**/scale-bluefy.pw.ts', '**/134-current-saved-read.pw.ts', '**/134-saved-comparison-clarity.pw.ts', '**/134-comparison-restore.pw.ts', '**/coffeejson-share-preview.pw.ts', '**/recipe-grind-clicks.pw.ts', '**/glossary-browser.pw.ts', '**/protected-sections.pw.ts', '**/recipe-save-conflicts.pw.ts', '**/data-freshness.pw.ts', '**/coffee-lab-loop.pw.ts', '**/ocr-partial-label.pw.ts', '**/ocr-enhance-evidence.pw.ts', '**/grind-boundaries.pw.ts', '**/ocr-scan-cycle.pw.ts', '**/compact-label-entry.pw.ts', '**/manual-recipe-required-amount.pw.ts', '**/recipe-navigation-draft.pw.ts', '**/water-navigation-draft.pw.ts', '**/recipe-editor-form.pw.ts', '**/bag-intake.pw.ts', '**/espresso-lab.pw.ts', '**/espresso-journal.pw.ts', '**/espresso-grind-memory-reader.pw.ts'],
  fullyParallel: false,
  // All lifecycle files share one server and switch its active service worker.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]]
    : 'list',
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    serviceWorkers: 'allow',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: selectedPort === undefined ? 'node scripts/e2e/pwa-server.mjs' : `node scripts/e2e/pwa-server.mjs --port=${port}`,
    url: `${origin}/__e2e/health`,
    reuseExistingServer: !process.env.CI && selectedPort === undefined,
    timeout: 180_000,
  },
})
