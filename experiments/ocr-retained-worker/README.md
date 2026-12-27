# #446 · retained Tesseract.js 7 worker R&D (isolated)

**Synthetic engineering experiment PASS, not production release.**
Tesseract remains the production engine. PP-OCRv5 was already rejected in the
separate #446 synthetic comparison; this slice measures only retaining one
existing Tesseract worker, no replacement model.

Exact source main `784a796e025c67425c6c3b7ef30d32ed77366b8a`,
tree `8072fe6fa20c4e82840e42bf306cec14540ee7da`. No app/root runtime,
dependency, storage, schema or workflow changes. No real photos, model
binaries, generated assets, or new root dependencies in this handoff.

## Reproduce

On exact main, install existing root lockfile (`npm ci` at root), then add this
directory `experiments/ocr-retained-worker`. Node 24, Vite 8.4.1, Playwright
1.65.2 in measured run, actual pinned Tesseract.js/Core 7.0.0, eng/rus data
1.0.0. Existing root lockfile pins all dependencies; there is no separate npm
dependency tree. Browser binaries must be installed with Playwright, or set
`CHROMIUM_EXECUTABLE` / `WEBKIT_EXECUTABLE`.

```sh
cd experiments/ocr-retained-worker
npm run prepare-assets
npm test
npm run build
WARM_REPEATS=2 npm run bench
node verify-evidence.mjs evidence.json
node summarize.mjs evidence.json
```

Preparation checks production npm asset versions and SHA-256 of the six
authored synthetic PNGs and manifest; files are byte-identical to the previous
#446 benchmark fixtures (explicit English/Russian, mixed script, missing
fields, conflicting values, small synthetic glare). Existing root
`scripts/prepare-local-ocr.mjs` generates ignored local-ocr assets (no source
changes), copied to experiment public directory. No separate model downloads or
network during inference. Generated files ignored. `unit.test-node.mjs` is
intentionally not a Vitest-discoverable `.test.mjs`.

## Contract and limitations

- Primary fresh path calls the actual production `readLabelOnDevice`.
  Retained adapter uses the same local Tesseract 7 paths, eng/rus,
  `OEM.LSTM_ONLY`, `PSM.SPARSE_TEXT`, same 45s deadline and text trim/4000
  cut. Both use exact production `prepareLabelImage` and
  `localLabelFields`. Candidate accepts only prepared JPEG data URLs, never a
  URL that Tesseract would fetch. Actual local WASM worker in both browsers.
- One controller current generation; read accepts one request at a time,
  explicit `OCR_BUSY` refusal, not a queued result from another request.
  Tesseract configuration once per generation, not on each recognized image.
  Every accepted response checked against active request, generation and
  abort signal before publishing text. No partial result on failure.
- Abort/timeout/failure retires generation before settling result and
  terminates the returned worker; app cancellation and 45s deadline combine
  with `AbortSignal.any`. Request/action callback scoped to generation;
  errors from retired workers cannot kill a later worker. Termination failure
  permanently closes controller instead of reusing an uncertain worker.
  `dispose` closes controller and cancels in-flight request, called on pagehide
  in this demo. Production integration must tie its lifetime to form/session
  ownership and support clean fresh controller on remount or restoration.
- **Important unresolved library boundary:** public Tesseract.js v7
  `createWorker` exposes no worker handle until initialization resolves.
  A cancelled initialization is retired, and a late delivered real worker
  is terminated immediately (tested). A permanently hung or failed opaque
  initialization cannot be forcibly terminated via this public API.
  One replacement is allowed while an old init is pending/opaque; after two
  such unresolved/opaque initializations, further allocation is refused
  (`OCR_INIT_CLEANUP_PENDING`) rather than accumulating hidden workers.
  A later resolved handle is cleaned; opaque failures require resetting the
  controller/page. This is a conservative safety guard, not proof of no
  resource leak in Tesseract's hidden initialization. Solve before production
  adoption (or obtain an upstream cancellable worker handle); baseline itself
  has the same hidden-init boundary.
- Pinned v7 runtime actual `worker` field used for optional native
  error/messageerror detection after init (not public TS contract). Native
  idle failure test injects an ErrorEvent on actual worker, not a physical
  crash. Actual bad-image action rejection separately verified; if the
  native handle is unavailable, timeout remains fallback. Do not rely on an
  undeclared field blindly in production; review a public API/fenced worker
  before integration.
- Browser lifecycle six cases per engine: cancel during actual init and
  deterministic delayed delivery of real old worker, subsequent healthy
  worker + old termination; cancel while actual recognize promise active,
  repeat; concurrent BUSY and exact first/next outputs; caller short timeout
  via same composite signal and healthy next; real Tesseract image action
  error and healthy recreate; injected native idle error event and recreate.
  Unit controls separately cover actual controller 45s/default deadline
  mechanism (shortened 20ms in test), late stale result, init/configure errors,
  dispose, stale callbacks, bounded pending/opaque failures, failed termination.
- Offline guarded by same isolated lab-only asset cache, browser network
  emulation and a real loopback server hard 503 gate. Existing page/warm
  assets, not production PWA offline reload or cold install. All incoming
  requests during gate logged, external URLs observed by harness. No cloud
  API, no raw photos sent; actual data URLs derived in browser only.
- Timing from supplied File decode/JPEG preparation to parsed fields; fixture
  fetch and debug JPEG hash outside timed path. Cold first English fixture
  per fresh browser context, n=1 per model/browser; warm two passes all six,
  n=12, offline one pass n=6. Fresh worker every read; retained exactly one
  generation across 19 reads per browser then disposed. Reverse model order
  across Chromium/WebKit, but shared host/cache/order variance remains.
  Median ordinary middle, p95 nearest-rank. Not statistical significance or
  guaranteed mobile reduction. Compare exact raw strings and parsed object,
  strict field score and same JPEG hash, not merely CER.

## Actual run · 24 Dec 2026

76/76 successful browser reads (4 cold, 48 warm, 24 offline), 12/12 browser
lifecycle scenarios (6 each), 15/15 Node lifecycle tests, targeted lint/build
exit 0, verifier PASS. Full raw/field/JPEG exact equality in all 12
browser×fixture groups across all phases and repetitions. Zero external
URLs, zero incoming requests during hard offline gate; all offline reads passed.
Retained per browser: 1 created, 1 loaded, 1 terminated at dispose, 0
termination failures, 0 opaque init failures, no pending retirements.

| Browser | Engine | Cold whole ms (n=1) | Warm median/p95 ms (n=12) | Offline median/p95 ms (n=6) |
|---|---|---:|---:|---:|
| Chromium 159 desktop | fresh production | 1614.9 | 501.5 / 895.6 | 404.3 / 597.8 |
| Chromium 159 desktop | retained | 659.5 | 141.1 / 236.7 | 133.3 / 278 |
| WebKit 27.2 desktop | fresh production | 1184 | 508.5 / 843 | 421.5 / 732 |
| WebKit 27.2 desktop | retained | 940 | 181 / 311 | 127 / 212 |

Observed warm median/p95 reduction Chromium 71.9% / 73.6%, WebKit
64.4% / 63.1%. Cold n=1/order/cache effects, **not** a claimed improvement.
Retained warm init 0 ms; recognition median 133.5 / 153.5 ms respectively.
Fresh direct production wrapper does not expose init breakdown; the prior
separate instrumented #446 profile found cached fresh init median 177.6 /
315 ms on one control fixture, not a same-run timing split.

Both fresh and retained warm matrices exactly 38/42 expected present fields,
4 missing (same two glare fields, twice), 0 wrong, 0 false fills into
18 absent fields, micro-CER 0.588%. No OCR quality improvement claimed;
same existing glare problem. No known critical regression in this narrow
fixture/lifecycle matrix, but no real data, actual iOS/Android, memory,
cold offline reload, concurrent application tabs, idle TTL or app lifecycle
integration coverage. **Next:** review opaque-init/native-worker contract and
bounded lifetime/idle memory policy; test 50 authorized labelled package photos
and actual target phone performance before any production change. No
mobile >30% claim. Keep production Tesseract and #452 confirmation path.

## Modern Web Guidance

- `custom-ml-model-inference`: retained worker remains off the UI thread;
  “Run one inference at a time” enforced by explicit BUSY refusal.
- `js`: use `Promise.withResolvers()` for cancellation gate / late events,
  and “combine user-initiated cancellation ... with a deadline using
  AbortSignal.any” (distinct TimeoutError/AbortError).

Raw logs separate from repo delta in the handoff ZIP, compact measured
summary under evidence. Model assets and previous experiment archive unchanged.

## Independent coordinator check

Verified archive and patch SHA-256, 15/15 Node tests, fixture SHA-256, evidence
verifier, all 76 unique raw rows and 12 exact JPEG/text/field groups by separate
JSON recomputation. Warm median/p95 values independently match the table.
Pinned v7 actual terminate() calls terminateWorker directly and resolves; an
opaque never-returning initialization handle is still a documented blocker.
This proof is restricted to the isolated benchmark and its measured desktop
environment. The production library and application lifetime have not changed.

## Private corpus intake (27 Dec; real labels NOT RUN)

The fixed synthetic baseline above is unchanged. The new pilot mode lets an
operator evaluate authorized package photos without committing images,
transcriptions, raw results or filenames. It does **not** make a real dataset
and does not clear the production STOP. Use the same computer for runner and
corpus. The server binds to loopback only; images are not copied into Vite
public/dist or uploaded; each read checks the original SHA-256. Playwright
contexts (including the lab cache) are ephemeral. Do not expose this lab on a
LAN, static host or Preview. Do not upload the raw evidence.

Put a private `manifest.json` beside the JPEG/PNG files outside the repository.
For each **distinct physical label** choose a pseudonymous `id` and `labelKey`;
multiple photos of one label do not increase the count. Record owner-photo or
permission-granted before using a real photo. Transcribe the visible text and
mark `textComplete: false` if not complete (excluded from CER). Annotate all five
fields explicitly; an ambiguous field must stay blank, not be guessed. Date
values use the parser's ISO date, process uses its canonical label. No metadata
inferred from a roaster's product listing if not printed on the selected label.

Manifest example (illustrative, not a real corpus, hash intentionally omitted):

```json
{
  "version": 1,
  "kind": "real",
  "labels": [{
    "id": "label-001", "labelKey": "physical-001", "file": "001.jpg",
    "sha256": "REPLACE_WITH_FILE_SHA256", "permission": "owner-photo",
    "script": "mixed", "conditions": ["glare", "small-print"],
    "text": "Visible label text", "textComplete": false,
    "annotation": {
      "name": {"state": "present", "value": "Visible label text"},
      "origin": {"state": "absent", "value": null},
      "variety": {"state": "ambiguous", "value": null},
      "process": {"state": "absent", "value": null},
      "roastDate": {"state": "absent", "value": null}
    }
  }]
}
```

Real mode requires 50–200 independently annotated distinct labels, unique
photo SHA-256, RU/EN/mixed and glare/small-print coverage; this is a minimum,
not proof of a statistically representative sample. Synthetic mode accepts
2–200 and is always tagged synthetic. Allowed conditions: clear/glare/
small-print/curved/low-contrast/rotation. Never reclassify synthetic as real.
Actual photo rights/identity and annotation accuracy require separate review.

```sh
npm run prepare-assets
npm test
npm run build
PILOT_MANIFEST=/absolute/private/manifest.json WARM_REPEATS=2 npm run bench
npm run pilot-summary
```

`private-pilot/evidence.json` is ignored and local only, with raw fields,
transcription-derived grades and detailed errors. `pilot-summary` prints a
redacted aggregate without label IDs, raw text, hashes or values, including
failed/missing/duplicate trials, pairwise exactness, CER on complete
transcriptions, ambiguous false fill separately, median/p95 of successful
reads and network counters. A runtime comparison with errors is not a speed
success. Report is not release acceptance. Run original synthetic benchmark
separately for the lifecycle checks; private corpus mode does not repeat those
synthetic-only tests. No physical phone/memory/idle or actual 50-label result
claimed here.

`npm run pilot-smoke` exercises the new intake and actual browser OCR on three
existing **synthetic** fixtures, one warm repetition and one offline pass per
engine; it refuses missing, unequal or failed observations. It uses a temporary
corpus, then removes the images. Local validation on this change: 31/31 Node
checks, experiment build and diff-check PASS. Browser smoke NOT RUN: local
Chromium wrapper binary missing, Playwright pinned browser download HTTP 403.
Do not treat the previous browser benchmark as proof of this new intake path.
