# Material study 10 — graphite / ceramic

Owner feedback: v09 improved the companion, but surrounding interface feels cheap and textures unfinished. Preserve the v09 timer, idle, actual elapsed vs plan, and geometry. Explore a single restrained instrument surface, not a reskin of many boxed cards. Neutral graphite or warm ceramic, original display hierarchy, editorial rows, precise typography, thin hairlines, less chrome; the companion light is the only saturated material. One optical panel in dark graphite independent of theme, subtle fixed scoped grain and layered shadows; avoid generic coffee brown, fake circuitry and noisy surfaces. No final logo or production direction approved.

Actual implementation: standalone HTML with theme switch and unchanged local demo timer. Theme variants use token overrides; only the instrument panel uses a static tiny grain, bounded blend and depth layers. No external images, font or AI dependencies. Modern Web Guidance visual-effects: "Layer multiple shadows for realistic soft depth effects", "limit scope with isolation: isolate"; contrast against each tone. CSS: core colors as custom properties, scoped component overrides, contrast/forced-color fallback.

Verified:
- Chromium/WebKit × 320×568 / 390×844 × dark/light = 8 actual runs; 24 recipe/timer/journal axe WCAG-tagged scans, zero reported violations after correcting the initial theme button label-content-name mismatch.
- One companion node, no horizontal overflow, enabled target bounds at least 44×44, Start within viewport (bottom 480.69 / 602.69), time beyond plan + exact manual pause/save, no HTTP/network or page errors.
- 2 extra normal-motion edge checks: 5 rapid start/pause pairs, theme change while timing, resize to 320, breathing off/reduced motion, pause freeze, single DOM identity, focus heading on completion, repeat. No physical installed PWA/background visibility test.
- Screenshots are actual 390×900 browser captures, juxtaposed as boards. Not a user test, final design system, physical OLED material simulation or real coffee application. Synthetic data, no actual BLE, no persistent journal.

Run from experiments/design-lab using repo Playwright and axe-core:
  node companion-instrument-check.mjs
  node companion-instrument-edges.mjs

HTML SHA-256 a03cc5ae2ecced995d4d2b94824c47d5cdb636648d989c7e31a5b3d065e5854f
