# Enso advice-quality · repeat capture at 50cd796

Candidate (checkpoint only, not Draft or production): `50cd796c0206c25d345e6c3f7e7556aebba68e2d`, tree `f790ffe8a356816cedfb104d0d6b47cf39e122ce`.
Frozen corpus: same 32 inputs and unchanged SHA-256 `7a83563cb899e766cadb3a37689495e3a832791838ef3bffe81bc7d820f99892`.
Prior product capture: `bcbd5620057966c75acdeb3f02f9c0fcda50622d`, product SHA-256 `dd1571f6dd22e9e1a6c199e5ddb044333d93d9dce3fb80c74132b9b5e234ced1`.

## Verified capture

- Exported product source with git archive of the exact full SHA above from fetched repository. Used Vite dev, Study ON, upstream Playwright Chromium 159.0.8154.6 at 390×844, Node 24.24.0. Original capture used system Chromium 156; the previous system binary was unavailable on rerun.
- Ran `capture-ui-rerun.mjs` with DRAFT pointing to that archive and PRODUCT_SHA set to the exact commit, CAPTURE_DIR a fresh directory, PLAYWRIGHT_BROWSERS_PATH pointing to installed project browser. Vite listened on 127.0.0.1:4396. Capture loop and all input selections unchanged from layer 2, except browser binary, local origin and output directory. Original source SHA verified by git before archive export.
- 32/32 captured, 32/32 localStorage snapshots identical before/after advice, max 137 words. This does not prove no intermediate writes or equivalence of physical taste. M07 measurement was seeded via the same manual UI before the initial snapshot.
- 30/32 advice texts byte-identical to old capture. Exactly E04 and V03 changed; actions and missing controls for these cases matched the earlier audit.
  - E04: new optional isolated preparation/distribution control while keeping strength goal and parameters; no numeric change or guarantee. Original response was a bare unchanged repeat.
  - V03: a known setting on a different physical grinder now asks for an explicit new baseline, never transfers numbers or re-requests a setting already recorded.
- New hot/cooled control exists but the frozen E03 prompt says only "then", not explicitly cooled-only. Do not invent that input. E03 remains NOT EVALUABLE as in layer 2.
- Same 17 previously eligible IDs: E04 E05 V01 V02 V03 V05 V06 V07 V09 S01 S02 S03 S06 M02 M03 M04 M05. Remaining 15 are diagnostic only. This is a conservative unchanged eligibility decision, not a new independent measurement.
- Actual result files: product SHA-256 `7880c52053461726d9f120638b56a9320a068755f01f68f3ef086ae8962b92d4`; audit SHA-256 `0640bbc3fd55092464aec08ef8967448b7fafd86d57fb59d900b9c60083ef330`.
- Independent blinded rating of this new capture is NOT RUN. The first judge's earlier verdict must not be applied to the changed responses. Baseline answers and randomization keys kept outside the repository. No paid calls, physical device, real tasting, production or Preview.

## Reproduce

From the same Git source, fetch and archive the product SHA above into an isolated folder; install its lockfile dependencies and use the pinned Playwright Chromium. In that folder run `VITE_BM_RECIPE_STUDY=1 node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4396 --strictPort`. In the benchmark folder (same frozen cases.json) run:

```sh
DRAFT=/exact/product/archive PRODUCT_SHA=50cd796c0206c25d345e6c3f7e7556aebba68e2d \
CAPTURE_DIR=/fresh/output PLAYWRIGHT_BROWSERS_PATH=/installed/browser node capture-ui-rerun.mjs
```

Read and validate one JSON per case, preserve innerText without truncation. For audit, record each row's ID, endpoint, actions, missing, unchanged, whitespace-delimited word count, and SHA-256 of exact UTF-8 text. Validate all 32 IDs and 150-word budget before any scoring.
