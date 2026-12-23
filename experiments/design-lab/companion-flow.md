# Companion flow v0.6 · A and B

Two self-contained original HTML prototypes, dark theme only. Download and open locally in a browser:
- `BrewMate-companion-flow.html`: A, light beneath glass, persistent single entity in reserved instrument module.
- `BrewMate-companion-free.html`: B, same rounded open contour without the rectangular window, relocates between safe perches near bean, relevant water context, timer and journal. View Transition progressively enhanced, immediate fallback/ reduced motion.

Both use fixed synthetic data at 1:00; no real timer, BLE, storage/network, AI, measurement or inference about taste. Follow confirm lot → optional hint/dismiss → brew demo → pause/resume → finish → repeat. "What do you see?" reveals only current static demo context. Leaving a screen treats old suggestion as ignored, no same-context repeat. Toggle disables initiative. Active timer quiet, no modal, no repeated animation. Same DOM object per prototype. Free perches reserve space and cannot intercept pointer.

Checks in actual Chromium/WebKit, 320/390 px × reduce/no-preference × both versions: 16/16, no requests, no horizontal overflow, controls >=44px, keyboard navigation/heading focus, entity identity, context change, opt-out, no repeated dismissed/ignored hint, B test no overlap of entity with controls and semantic perch movement. Axe 0 on recipe/timer/journal both at 390 reduced in Chromium. Real devices and task completion with users not validated. Earlier ignored-hint RED reproduced then fixed; label-content-name mismatch fixed rather than ignored. Screen recordings are from actual browser. No app/runtime or production changes. 

From the repository root with existing npm deps and Playwright installed:
```sh
node experiments/design-lab/companion-flow-check.mjs flow
node experiments/design-lab/companion-flow-check.mjs free
```
Evidence: `test-results/design-companion-flow/` or BM_DESIGN_EVIDENCE_DIR. User choice not final. Further motion/behavior research pending.

Modern Web Guidance: same-document-transitions (one unique view-transition-name before/after, feature detect and route focus), motion (bounded event-driven transitions, default static/reduced motion, no persistent flashing). No new dependencies.
