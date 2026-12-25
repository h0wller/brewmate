# #446 · isolated browser WASM benchmark (R&D, synthetic)

**Do not replace production OCR.** This is an isolated experiment, not a feature,
not a new root dependency or deployment. The repository Draft preserves the standalone evidence. Actual 50-package corpus
and physical iPhone/Android tests are unavailable here. No photos or recognized
text are transmitted to a cloud API. Fixtures are generated from authored
synthetic text only (see `make-fixtures.py`, PNGs + manifest).

## Reproduce

Use the exact BrewMate source commit
`784a796e025c67425c6c3b7ef30d32ed77366b8a` (tree
`8072fe6fa20c4e82840e42bf306cec14540ee7da`), copy this directory to
`experiments/ocr-bench`, then install the existing root lockfile normally (`npm ci`
at root, no changes to it). Node 24, Vite 8.4.1, Playwright 1.65.2 in measured run.
The browser binaries must already be installed with Playwright, or explicitly
set `CHROMIUM_EXECUTABLE` / `WEBKIT_EXECUTABLE` to compatible binaries.

From the experiment directory:

```sh
npm run prepare-assets
npm test
npm run build
WARM_REPEATS=2 npm run bench
node verify-evidence.mjs evidence.json
node summarize.mjs evidence.json
```

Preparation uses curl and tar, requests only pinned public model/config and
runtime package URLs, checks official upstream digests before extraction/copy,
copies root's exact production local-ocr assets using the existing script.
Downloaded files, generated assets, and compiled output are gitignored.
It never stores model weights in Git. For optional measured initialization
breakdown of baseline, use `node ../../node_modules/vite/bin/vite.js build --config
profile.vite.config.mjs`, then `node profile-run.cjs`. Its instrumented copy is
not the direct production baseline and reports equivalence to the original
output separately.

## Model / runtime provenance

| Component | Pinned revision / version | Expected published digest |
|---|---|---|
| [PaddlePaddle detector](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx) | e6f4fa85f00e168c862bc462aebca69eef9b3d3d | LFS SHA-256 a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d |
| [PaddlePaddle East Slavic recognizer](https://huggingface.co/PaddlePaddle/eslav_PP-OCRv5_mobile_rec_onnx) | 9a32171fc5718746875e1a261818884517975013 | LFS SHA-256 b3018ef2b09a0250b6e0c8e871c927098363e5fd4df890cc68e8358eb0aaf1bd |
| [ONNX Runtime Web npm](https://registry.npmjs.org/onnxruntime-web/1.31.1) | 1.31.1 | npm integrity SHA512-5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw== |

Model metadata from official HF API `?blobs=true` lists Apache-2.0 for both.
The two configs have published Git blob IDs det `579d10695d2dd6e85c5ecba02d151ae5c077aa49`
and rec `0015bad9206cf19af608e629518a3bbb581772c1`; verified locally before deriving
SHA-256 and the rec 517-character dictionary JSON. Both weights verified
against the published LFS hashes, not trust-on-first-use. Dictionary is
derived from the pinned YAML with unchanged ordering; CTC class count observed
519 = blank + 517 + space. Derived dictionary included with copyright/license
attribution; no weights or ORT runtime binaries in this delivery. ORT package
metadata MIT, upstream exact tag license checked. Full third-party distribution
not approved by this experiment. Apache and MIT upstream license texts are
included for the derivative dictionary and source attribution. Production
Tesseract.js/Core versions 7.0.0, language packages eng/rus 1.0.0 as in root
lockfile, source and license notices from existing production assets.

Raw selected assets in local server: Tesseract worker + one core + language
data about 9.65 MB (all three cores and notices 17.47 MB); ORT selected three
files 14,927,315 B + models/dict 12,716,846 B = 27,644,161 B excluding tiny
experiment scripts, ~2.86x larger selected payload. Not compressed CDN
traffic or memory usage. No additional production startup load.

## Measurement contract

- Actual compiled browser page `#run` button, worker-based ORT Web
  single-thread WASM, Tesseract exact `readLabelOnDevice` from source; same
  `prepareLabelImage` and `localLabelFields` production functions. Candidate
  starts a fresh worker/session per label like baseline. Timer from supplied
  File preparation through extracted fields; fixture fetching and debug hash
  calculation not timed. No mocked inference.
- **Candidate DB approximation:** BGR normalization, resize_long 960 to
  multiples of 32; actual probability map from detector, bounded connected
  components, rectangular score/area-perimeter unclip & aligned box merging;
  resize crop to 48px height, BGR [-1,1], pad normalized zero; model CTC blank
  collapse and dictionary decode. This is not official polygon contour
  unclip, orientation classifier, perspective or multilingual document-layout
  postprocessor. Rotation/columns/perspective not validated; development
  candidate, not full PaddleOCR parity.
- Cold run first English label per fresh browser context; warm two passes
  of all six authored labels after cold. Both models create new workers per
  request. Asset cache separate experiment service worker; model/dict assets
  verified on every load and stored only after successful hash. Offline warm
  pass all six per browser/engine, browser network emulation **and** server
  hard gate returns HTTP503 for every incoming request. Current page only,
  not reload/new installation. Logs preserve blocked network attempts.
- Median ordinary middle, p95 nearest-rank (small sample n=12, descriptive);
  failures explicitly counted and excluded only from descriptive successful
  timing, never represented as success. Cold n=1 per model/browser, warm
  n=12, offline n=6. CPU/shared headless host not physical phone, measurements
  do not prove mobile performance or stable wall-time gains; order reversed
  across browsers to modestly reduce bias. Workload limited to horizontal
  synthetic labels, not real packaging, no statistical claim.
- Strict exact field scoring (NFC + whitespace only, no fuzzy/casefold or
  substring), separate absent-correct vs missing vs wrong vs false-fill.
  CER Unicode code points with whitespace runs normalized; raw texts kept in
  JSON, micro-CER total edits / total chars. Cyrillic/Latin confusables are
  **different** code points. JPEG SHA256 from the exact data URL all pairings.
- Candidate init/download, det prep/inference/post, rec crop/inference/decode
  in raw JSON; parser and whole elapsed available for both. Browser console
  warnings about ONNX unused initializers are not errors. Baseline direct
  wrapper does not expose init timing; separate profile instrument adds
  timestamps to same options and verifies output equality.
- Hash mismatch and explicit Cancel negative checks do not expose partial
  fields. More robust interrupted fetch, quota/eviction, offline cold install,
  real package/phone, full production PWA and safe reused-worker comparator
  remain separate future gates. No model selection or data schema changes.

## Modern Web Guidance

Applied `custom-ml-model-inference`: “Run the runtime in a Web Worker, load
the model on demand, and cache model files.” ORT runs in a dedicated local
module worker, only WASM selected, one thread even without cross-origin
isolation. Explicit SHA verification is stricter than ordinary caching.
`performance` guide checked for module loading; no production loading changes.

## 24 Dec 2026 — measured result (exact source above)

**PARTIAL / NO-GO for production substitution.** Final browser run 76/76
successful reads (4 cold, 48 warm, 24 offline), 4/4 negative guards, 6/6 unit
tests. 12/12 browser×fixture group input hashes identical for every run across
both engines. 0 external URLs observed; local server hard offline gate denied
7 Chromium PP service-worker update requests (/sw.js), no inference asset
request escaped the gate, all 24 offline reads succeeded.

| Browser | Engine | Cold whole ms (n=1) | Warm median / p95 whole ms (n=12) | Offline ok (n=6) | Warm exact present fields | Wrong | Missing | Micro CER |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Chromium 159 | production Tess 7 | 1346 | 429.9 / 778.8 | 6/6 | 38/42 | 0 | 4 | 0.588% |
| Chromium 159 | PP-OCRv5 | 2507 | 1410.5 / 1727.8 | 6/6 | 40/42 | 2 | 0 | 0.196% |
| WebKit 27.2 desktop | production Tess 7 | 845 | 695 / 962 | 6/6 | 38/42 | 0 | 4 | 0.588% |
| WebKit 27.2 desktop | PP-OCRv5 | 2863 | 2441.5 / 3119 | 6/6 | 40/42 | 2 | 0 | 0.196% |

All warm matrices correctly kept 18/18 absent fields absent; no false fill into
absent fields. Baseline missed process/date twice in the glare-small image;
PP recognized them but repeatedly replaced the Latin 'a' in 'Luna 12' with
Cyrillic 'а', a real strict-name discrepancy in mixed-language input. This
fails the no-new-critical-wrong-field requirement, even though its aggregate
CER and total correct fields improve. It also fails the speed and cold start
gates by a wide margin in this synthetic run. These are desktop observations,
not proof of physical mobile speed or real-label CER.

Additional instrumented baseline profile (same source options, n=1 cold +
2 cached warm English runs per browser, each verified identical raw result
with original production function, 6/6 equivalent): Chromium init cold
1000.2 ms, warm median 177.6 ms, recognize warm median 254.6 ms.
WebKit init cold 865 ms, cached median 315 ms, recognize warm median
203 ms. Candidate warm init median 422.3 ms Chromium / 940.5 ms WebKit
(full matrix, not same narrow fixture profile). This supports investigating
safe Tesseract worker reuse with lifecycle/abort protection before swapping
models, but no measured reuse improvement claimed here.

Actual following gates remain open: 50 authorized real labels; physical
iOS/Android, mobile cold/offline reload/installation; quota/eviction and
interrupted download; full DB contour/perspective parity; safe retained-worker
comparator. Preserve the current production Tesseract and #452 confirmation
flow. No new runtime production dependencies or files were modified.

For exact fixture-byte comparison, `fixtures/SHA256SUMS` records all six
generated PNGs and manifest. They are synthetic only. No user photos.
The experiment uses the existing root lockfile, not a second npm dependency
tree; ORT tarball integrity and model revisions/digests are pinned in
`prepare-assets.mjs`. The handoff ZIP also contains raw evidence/logs outside
the proposed source patch; keep those out of Git by default.

## Independent coordinator check

Raw run manifest verified independently: all 76 cases are unique by engine/browser/phase/fixture/repeat, no external URLs, 24 offline successes and 4 negative guards. Fixture SHA-256, 6/6 Node tests, and evidence verifier pass. Independent compiled Chromium reproduction on the mixed synthetic label: identical prepared JPEG hash, production Tesseract returns Latin “Luna 12”; PP-OCR returns Cyrillic а in “Lunа 12”. Do not use the single additional cold timing to infer performance. Real uploaded coffee labels could not be materialized from Library; no user photos in repository or archive. No production substitution.
