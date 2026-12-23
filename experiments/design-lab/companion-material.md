# Companion 09 — material breathing, ring timer with overtime

Owner liked v08 functional transformation; idle too subtle and transition rough. Keep v08's useful timer role; v07 rapid edge-travel remains rejected. Qwen's material-direction is a hypothesis, not a measured accept. This design adjusts light (not position/scale) and separates actual demo elapsed from completion of plan. No runtime application integration.

- Idle: fixed geometrical contour with a brighter core and halo, 5.6-second slow non-directional luminance cycle (core opacity 0.46→1→0.46; halo 0.27→0.88→0.27). No scale/position/rotation; finite attention gesture, explicit breathing switch, reduced-motion/background stop.
- Transform: same SVG geometry/viewBox across sizes, shared view transition name on only the light shape, not the readout. Pause ongoing decorative motion before snapshot; name removed afterward; reveal numerical ink separately after arrival; gentle local appearance when source offscreen. Immediate fallback for unsupported API/reduced motion/disabled light. Focus routed to current heading. No roaming during active timer.
- Timer: single readout is actual demo elapsed (10× speed), arc and native progress saturate at plan 180s. At 3:00 plan expires, elapsed continues; clear overtime/pause text, no claim of actual extraction or automatic save. Unknown water/scale/TDS remain unknown, no derivation from time. No real BLE or persistence. One state source for elapsed, progress and accessible text. 
- Research proposals: retain actual elapsed even without BLE, unlike Qwen's suggestion to freeze on disconnect. Perplexity's method-specific completion distinctions remain for future implementation; user confirms real end, not expiration.

Modern Web Guidance: same-document-transitions ("DO NOT transition elements with active animations"), unique temporarily named visual and separate text, focus on current heading; motion ("Prefer to animate opacity and transform"), animation switch, reduced-motion static, fixed SVG filters. No dependencies.

Actual checks: Chromium and WebKit × widths 320/390 (568/844 height) × standard/reduced = 8 passed. Core opacity from ~0.46 to 0.86/0.91 at 1.5s, identical geometry; reduced fixed 0.87. Controls stop breathing, ready zero, single node, no horizontal overflow/network/page errors, paused value stable, resumes, no animation in active timer, manual save and repeat. Two additional 320x568 overtime tests: both continued 3:07 to 3:17, arc/progress remains 180, pause stable, manual journal time exact. Start available without scroll. No physical iPhone, BLE response, perceptual user acceptance or production claim. Video 32.16s exact actual Chromium clicks with idle, morph, pause, plan expiry and save; demo time acceleration clearly marked.

Run from experiments/design-lab repo directory:
  node companion-material-check.mjs
  node companion-material-overtime.mjs

HTML SHA-256 ba443ec68f5ab5a91b35d13d59cb4e7317345fa74f0c0260d748936bf1165f26
Video SHA-256 ec7a448a9b639be4f0faa97e9411d7394a8041e2d25d28f3812c7a5814af7452
