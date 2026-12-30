# Sole local Paddle OCR candidate (asset version 3, not production)

This is the PP-OCRv5 Cyrillic candidate replacing the old OCR engine.
Candidate builds prepare pinned Paddle assets; neither model weights nor generated runtimes are committed.
Do not enable on a public Preview or Production until fresh actual-photo
holdout, mobile memory/lifecycle and distribution notice review pass.

Reproduce in this directory on the pinned Node/npm toolchain (local,
explicitly requested free downloads; no account or private image access):

1. `python3 prepare.py` — verify 41 public SDK source blobs at
   e5046169b225bcdfbe25d45b4e809ff0f1a69c2c, exact detector/Cyrillic
   model ONNX+YAML bytes, and available official notices.
2. `npm ci --ignore-scripts --no-audit --no-fund` using this exact lockfile.
3. `./node_modules/.bin/vite build --config vite.app.config.mjs`.
4. `python3 finish.py` — deterministic model tars, exact ORT WASM,
   pilot notice and strict comparison with the app's pinned asset manifest.

Then from repository root build with
`BM_PADDLE_ASSETS=<absolute dist-app path> npm run build` (optional existing cache). A fresh `npm run build` prepares and verifies assets with the pinned script.
A changed/missing/unexpected manifest or byte must fail, not be auto-accepted.
Vite emits to its resolved outDir; a missing cache triggers pinned public source/model downloads in prebuild, while a complete cache is verified locally. Runtime cache is versioned paddle-rd-v4 and excludes
precache. First actual scan fetched about 39 MB decimal; staged disk assets
also retain the SDK fallback WASM (~53 MB plus notices). No memory guarantee.
Controlled tests use mock boxes, actual local tests use generated text pixels.
Neither constitutes a fresh real-label holdout or physical iPhone test. Controlled and real-weight tests remain separately identified; real-device checks are separate.

`playwright.paddle-intake.config.ts` is the controlled dev harness.
`playwright.paddle-runtime-smoke.config.ts` runs only against an explicitly
started local pilot build at BM_PADDLE_SMOKE_PORT (default 5191). It checks
actual recognition, explicit field confirmation, worker cancellation/retry
and warmed native service-worker offline reload. No paid resources.

CI: the primary CI build/browser jobs cache only `dist-app` by OS and the
checked-in runtime manifest hash. The preparer revalidates every byte on every
cache hit and fails closed on a mismatch. No photographs, localStorage or
private data are cached. Windows cold generation is not verified locally;
CI must prove it before promotion. The PWA harness serves `.mjs` and `.wasm`
with their correct media types; a normal Vite preview is not a substitute for
this separate built PWA path.
