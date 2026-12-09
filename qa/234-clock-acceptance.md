# #234 timer clock-rollback — browser acceptance evidence (PARTIAL)

Base: `cf0fcb2da780756944ec083b15e916dc55f515fd` (origin/main).
Branch: `qa/234-timer-browser-acceptance`.

## Hash gate — FAILED
Author candidate blob `8f1e26cd51926d780cc9210fefd953b491fb06dc` is not reachable from
public refs and was not reproducible from the published description. Independent
reconstruction = `c0c04426f4600249627fa64c1b95d63ce04c0bdd`
(`qa/234-reconstruction-c0c0442.patch`). Another agent's reconstruction
(`origin/qa/234-clock-rollback`, `qa/234-clock-candidate.txt`) also yields `c0c04426`.
Therefore the behavior below belongs to the reconstruction, not to the author blob.

## Browser run (Chromium, Playwright 1.65.2, React 19, native localStorage/Web Locks)
- Baseline (no source change): `qa/234-evidence/baseline-run.log` — 1 failed, exit 1.
  Display `-1:-2`; `paused.elapsed = 0`; after reload `0:00` + recovery banner.
  Not an infrastructure failure: Playwright clock produced `0:05` before the rollback.
- Reconstruction `c0c04426`: `qa/234-evidence/candidate-run.log` — 1 passed, exit 0 (2.9 s).
- Neighboring timer regressions: `qa/234-evidence/neighbors-run.log` — 3 passed, exit 0
  (pause/resume journal, forced reload restore, deferred SW update).

## Not verified
- The author's exact `8f1e26cd` file.
- Explicit `npm run build` / standalone typecheck; the e2e webServer ran
  `tsc -b && vite build` for v1/v2 with exit 0, but its build output was not captured.
- Installed PWA, physical Android/iOS, BLE/hardware, native cross-tab.

Exact candidate source or full diff from the owner is required to close the hash gate.
