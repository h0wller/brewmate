# Companion 07 — attention and travel

Owner selected free-light 06B, enjoyed the flow logic and video; motion needs refinement. This isolated concept retains the same synthetic cup data, UI and primary actions. No production integration.

One persistent SVG open contour. The gap turns toward a real local target: heading, unknown-water notice, timer, or saved-cup text. Finite departure (220ms) gathers the light in place, slides into the reserved right margin, then arrival (570ms) follows the margin to a safe perch, expands and settles. No auto-loop, no automatic AI calls, no overlays intercepting input. Active-timer pause/resume is static. Hidden/scrolling (wheel/touch), resized or reduced-motion cancels in-progress movement; no movement when initiative is off. Off-screen departure falls back to static placement. The experiment is not a real timer or live BLE, and its visual appeal is not proof of UX benefit.

Guidance consulted (modern-web-guidance): motion ("Prefer to animate opacity and transform"), physics-based-easing ("Always respect user preferences by reducing or disabling these animations"). Fixed SVG filters, finite transform/opacity frames, reduced-motion bypass, no introduced dependency.

QA: Chromium and WebKit, 320/390 × 844px × no-preference/reduce = 8 runs. No errors/network/overflow at rest, one DOM identity, travel/settle, pause/resume no animation, suppressed motion when initiative disabled. Sampled 612 travel frames across the four motion runs: zero intersections of conservative central ink bound with sampled content/controls; this is sampled geometric evidence, not exhaustive pixel occlusion or physical-device performance. Two additional 320×568 reduced-motion runs passed. Earlier over-conservative flight implementation suppressed most travel and rotated SVG overflow at 320; corrected before final. Earlier fixed 1400ms settle check flaked under WebKit load; final checks wait for actual completion with a 3500ms limit, then confirm stillness. No claims of physical iPhone, true usability testing, production data or real BLE. Recording 9.76s actual Chromium clicks.

Qwen proposed counterbalanced A/B with identical data and tasks, subjective annoyance and comprehension, missed signals, errors, task duration, non-obstruction, reduced motion. Perplexity suggested event boundaries rather than idle timers. Treat both as design hypotheses; user acceptance and human study remain future work. Reduced motion is not a ban on static contextual help.

Local run from this directory within the repo (with existing Playwright installed):
  node companion-attention-check.mjs
  node companion-attention-narrow.mjs

HTML SHA-256 bdbe5c773533d25b4384914bf701da44d48efcf07de4d5ae7e188ba0b21bfe9b
Video SHA-256 3f5be64b3975b7d6ee14f80049670cd25a6a7d0e00083f8c5026b0ef475d7de3
