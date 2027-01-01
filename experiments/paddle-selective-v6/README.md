# Selective second recognition · synthetic R&D, NOT integrated

2027-01-01. Finish the Crux Alpha public-documentation handoff, without sending photos to any external model. Second **OCR** candidate is Paddle PP-OCRv6 tiny Cyrillic; Crux is a coding/research assistant, not a recognizer. Current PP-OCRv5 main remains unchanged.

## Source verification and current app

- [ORT Web Supported Versions](https://onnxruntime.ai/docs/get-started/with-javascript/web.html#supported-versions) lists WASM CPU support on Safari/iOS, but marks WebGPU unsupported on Safari. [WebKit Safari 26 release notes](https://webkit.org/blog/17333/#webgpu) explicitly describe WebGPU shipping on iOS 26. This is inconsistent published guidance, not proof either way for our installed PWA or model. Check actual device and exact ORT build; keep WASM as baseline.
- [ORT environment options](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html): multiple WASM threads require platform support plus cross-origin isolation; a single thread disables this. Proxy worker helps main-thread responsiveness, not necessarily inference time; proxy with WebGPU is unsupported and CSP can prevent its creation. Current BrewMate pinned ORT 1.31.1 already uses its own module worker, WASM SIMD, one thread, batches of one, bounded detector size, abort/termination in experiments/paddle-runtime-v2/app-runtime.js. Do not add a nested proxy worker just because documentation mentions it.
- [ORT deployment guidance](https://onnxruntime.ai/docs/tutorials/web/deploy.html#model-files) suggests explicit model caching, and [large models](https://onnxruntime.ai/docs/tutorials/web/large-models.html) covers external data. Pin/cache exact same-origin artifacts and hashes; do not assume storage persistence, cache hit, or lower peak memory on iOS. No changes to the existing service worker, caching, security headers, dependencies or model resources here.
- Prior local CPU preliminary comparison: 174 same-crop fragments from 11 images; v6 smaller and faster recognition, but lost several correct Latin names and roast dates. It was not a held-out phone test and does not establish a production routing threshold.

## Proposed experiment

1. Run existing primary v5 once. Trusted local adapter supplies ephemeral unique photo/crop identifiers bound to the exact pixels and parser-known protected role (date, Latin name or protected field). No identity comes from OCR output. If actual crop bytes/identity cannot be retained safely, stop: the current full-photo worker does not provide a production second-model crop API yet.
2. On the same photo, only uncertain Cyrillic-majority nondigit text is eligible; high-confidence pure Cyrillic, Latin-majority/mixed ambiguous, date-like and protected rows are excluded. Mixed majority Cyrillic or score <0.85 are **synthetic hypotheses** to be calibrated. Do not compare v5/v6 confidence numerically; they need not share calibration. Input limit 256 rows/512 chars each and 16,000 chars total. Select at most 4 crops in source order. No work if unavailable, disabled, cancelled, malformed or duplicate.
3. No second inference in this prototype. A future adapter may lazily run the pinned v6 recognizer only on selected crops, after primary recognition, without re-running detection or retaining two complete inference sessions unboundedly. Terminate/release worker and tensors on cancellation/error/timeout; cap processing time and raw crop bytes; no model download without verified local asset/license, no automatic retry. On failure retain original result.
4. Only re-read on same exact photo/crop and live original ticket. The primary result is never changed. Alternative plain Cyrillic text can appear as review-only (not a parser patch, not a value applied to a bag). Equal text is agreement only, not additional authority. The caller must enforce one inference per selected crop/scan and call cancelSecondaryCrops on scan cancellation for unsubmitted tickets and discard stale references. Neither score nor script recognition proves correctness, protected roles and no numeric/date/Latin output are conservative filters, not a semantic defense.

## Reproduction

Node 24.24.0, no dependencies:
`node --test decision.test.mjs`

All fixtures synthetic. Tests exercise routing, malformed/oversize input, date/Latin protection, crop/scan identity, cancellation, score handling, ticket reuse, unchanged primary and review-only output. There is no ONNX model, real crop, network, browser, inference, accuracy, energy, memory or timing test. Not wired to app; no deployment. Do not treat 10 passes as OCR accuracy.

## Next device experiment (gate before runtime integration)

Use a fresh consented anonymized mixed-script holdout, separate from the 11 development photos. Freeze exact v5 detections/crop bytes, compare v5-only vs selected-v6 (separate recognition run with hashes), count field exact-match/character errors, trigger coverage, wrong alternatives and missed Cyrillic errors; require no worse protected Latin/date primary results and zero auto-applications. Measure cold/warm installed iPhone PWA end-to-end p50/p95, worker lifetimes, memory/termination, offline cold restart, opt-in and abort, with fixed same version/runtime and crop policy. Score distribution and trigger threshold tuned on training fixtures only. WebGPU can be an independent controlled experiment, not a required fallback. Keep v5-only if accuracy/latency/thermal/memory tradeoff fails; never expose photos to external coding models.
