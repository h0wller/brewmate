# BrewMate local analytics R&D — 2027-01-01

**Decision: keep a small zero-dependency TypeScript/JavaScript analytics projection in the product; leave SQLRooms, DuckDB-WASM, and Arquero as separately loadable experimental tools.** This is an isolated source-and-lockfile benchmark, not a feature integration or migration.

Base BrewMate Draft #537 candidate: `41d89f8ed76f01f3c844f136a698e708a13c942b`. No app sources, root dependencies, sync, backup, CI, Preview or production changed.

## Reproduce

Node 24 (observed 24.24.0). Run inside this experiment only:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npx playwright install chromium webkit
npm run benchmark
```

The runner starts an ephemeral loopback-only static server and closes it. External requests are blocked and any observed external attempt fails the case. Local WASM and worker URLs are explicit, not CDN. `results.json` is the recorded final run. Exclude `dist/` and `node_modules/` from Git. No AI provider or paid endpoint is called.

## What was measured

A deterministic SYNTHETIC flat projection of 100 / 1,000 / 10,000 / 100,000 cups, 96 possible groups (method + test lot); count cups, valid TDS/EY, average separately from each null, and count selected comparable better verdicts. No personal backup parser, no tasting, no inference of causal group differences. V2 without TDS remains null; an entire group has missing values. If an engine differs from the canonical single-pass JS result the run fails. Query includes result conversion and normalization; common fixture generation/reference calculation and browser navigation are excluded. Five timed queries after two warm-ups, one cold initialization per engine/browser; times are indicative, not a p95 or controlled hardware comparison. JS load is just a reference to the already-existing rows. DuckDB and SQLRooms construction includes Arrow conversion and table load; SQLRooms is its real WASM connector, not RoomShell, not the entire UI kit.

## Final observed results (milliseconds)

Headless Playwright Chromium 159.0.8154.6 and WebKit 27.2 (390×844, **not an iPhone or Android handset**). All 8 engine/browser runs, 32/32 size parity, no browser page errors or observed blocked external requests.

| Engine | Cold engine C / W | 1k query C / W | 10k query C / W | 100k query C / W | 100k import C / W |
|---|---:|---:|---:|---:|---:|
| JS one pass | 0.1 / 0* | 0.2 / <1 | 1.1 / 2 | 11 / 12 | 0 / 0* |
| Arquero 8.0.3 | 16.7 / 17 | 1.2 / 2 | 2.9 / 6 | 28.2 / 32 | 19.1 / 14 |
| DuckDB-WASM 1.32.0 | 1018 / 1603 | 2.7 / 3 | 4.3 / 5 | 9.6 / 10 | 578 / 334 |
| SQLRooms connector 0.29.0 | 782 / 1827 | 4.3 / 4 | 5.3 / 6 | 10.4 / 11 | 675 / 351 |

*JS engine is already in the common module; 0 means at/below timer resolution, not literally zero cost. Browser performance clock resolution differs (WebKit integer ms).

Vite 8.4.1 built: common entry 5.71 KB raw / 2.58 KB gzip; Arquero lazy entry 226.43 / 72.47 KB; shared DuckDB/Arrow lazy JS 212.65 / 49.82 KB; SQLRooms connector incremental JS 96.97 / 28.59 KB. EH WASM 34,242.58 KB raw / 7,781.60 KB gzip; MVP fallback 39,362.65 / 8,863.96 KB. Worker files 772.75–844.64 KB raw. Two bundles are emitted, only selected one loaded. These are build asset sizes, not a measured mobile-download speed, battery or memory figure.

## Recommendation

1. **Now:** use plain TS/JS for journal summary, repeatability and descriptive comparison. Existing `weeklySummary.ts`, `seriesReport.ts` and typed evidence model are not replaced. A later real journal view should share existing strict cup identity, selected measurements and comparable conditions; unknown/staged records are not authority. Output needs counts and missing-data distinctions, not only averages.
2. **Later:** DuckDB-WASM in a lazy, read-only workbench for genuinely large/ad-hoc query/join workloads (e.g. anonymized hundreds of thousands of cups or scale traces). SQLRooms could then accelerate custom views/SQL panels. Do not load either on timer or main PWA startup and do not install full RoomShell merely to get a chart. No cloud model is implied by SQLRooms.
3. Arquero is an expressive transformation API, not a measured improvement for this task. No dependency adoption.
4. For charts, benchmark [uPlot](https://github.com/leeoniya/uPlot) only if a real long/high-frequency trace becomes expensive; current LiveBrewChart uses accessible SVG, limits live trace to 2,400 points and existing saved curve downsampling to 240. [Observable Plot](https://observablehq.com/plot/) is useful for a separate offline exploratory analytics view, not a reason to replace existing chart rendering.
5. Native QA: see [mobile QA plan](mobile-qa-plan.md). Browser emulation is not device or Bluetooth evidence.

Limitations: no large joins, streaming or many repeated complex SQL queries benchmarked; no full SQLRooms shell installed, no actual mobile hardware memory/thermal/persistence/cold-offline test, no production PWA service worker or data/feature migration. A future benchmark should measure import plus selected task, cold start, memory, offline refresh and explicit source provenance. Results do not establish an absolute winner for all workloads.

Sources: [SQLRooms architecture](https://sqlrooms.org/modular-architecture), [local/offline](https://sqlrooms.org/offline-use.html), [DuckDB-WASM limits](https://duckdb.org/docs/stable/clients/wasm/troubleshoot), [Arquero API](https://idl.uw.edu/arquero/), [OpenJS SQLRooms announcement](https://openjsf.org/blog/sqlrooms-joins-openjs).
