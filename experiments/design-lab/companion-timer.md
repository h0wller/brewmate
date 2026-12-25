# Companion 08 — living timer

Owner feedback: v07 feels restless and is not accepted. No more shrinking into a dot and running along the edge. He explicitly wants an idle animation and suggested turning the same entity into a timer. This experimental alternative stays with the 06B material/shape; its live behavior is an original implementation, not a release.

- Rest: one open contour, nine-second gentle non-directional luminance cycle, 1.8% scale variation. No spin or path travel. Explicit separate breathing control, static on reduced motion and when backgrounded. A finite glow after user-confirmed events.
- Timer: same DOM/SVG entity becomes the timer. Single visible elapsed number inside the contour, open dim track and brighter arc proportional to elapsed time. No duplicate digits or decorative breathing on the timer. Native progress with value text for accessibility. Ready, running, paused and plan elapsed are explicit. User starts and saves explicitly; planned time ending does not automatically save a cup. Demo is accelerated 10×, driven by performance.now; tick interval while actually running, paused during background, reconciled on return. No BLE or TDS/EY invented.
- Journal: same entity returns at the completed local demonstration. No claim this is real coffee evidence. Navigation morph via feature-detected View Transition, static fallback including reduced motion/animation control. No motion when disabled. This is intentionally a focused concept; no background AI, real persistence, physical-device or usability claim.

Modern Web Guidance: progress-ring ("Using the native <progress> element as the semantic foundation"); SVG visual retained for the existing identity, all displayed and semantic quantities from one elapsed source. Motion ("Provide a pause mechanism") and "Always respect reduced motion preferences" applied to decorative idle and interaction transitions, not to the underlying essential clock value.

QA: Chromium and WebKit × widths 320/390 (568/844 height) × normal/reduced motion = 8 passed. Identity, breathing switch, no horizontal overflow, no HTTP/network or page errors, start at 0, running arc equals elapsed fraction, pause freezes, resume advances, stop and repeat. 2 more 320×568 checks: Start in viewport y=444.17 to 492.17, Finish disabled before start, deterministic full elapsed 3:00, frozen after plan end, explicit save. Capture 17.52s actual Chromium clicks, 10× demonstration, pause in video. No physical iPhone or user test claimed. Qwen's proposed no duplicate value aligns with this single functional readout (we place it inside the ring rather than beside it). Perplexity's progress and idle distinction is a useful hypothesis; human acceptance still open.

Run from the design-lab directory using repo Playwright installation:
 node companion-timer-check.mjs
 node companion-timer-completion.mjs
HTML SHA-256 57f2b32f7b5015a185ca0fc45e3e3474fb853d4a33a36b756df6913aeceea323
Video SHA-256 0aa2931ab7f0e0cebacba060d94d110599f9a6635be60019049ed8744e2cb4c7
