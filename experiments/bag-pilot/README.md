# Synthetic bag lab (#454)

Local-only pilot; **not** production inventory, real BrewLog integration, synchronization, or accounting of real beans. It uses integer milligrams and reuses the reviewed reducer and anchor identities rather than duplicating their arithmetic. Port 43150, loopback only; own IDB database, explicit allowlist and strict CSP. The SW caches only the synthetic shell. Never point the lab at product data.

## Run

Use Node 24 and the repository's existing Playwright/TypeScript/oxlint dependencies. No new dependencies or paid APIs.

- `node experiments/bag-pilot/server.mjs` — open http://127.0.0.1:43150
- `node experiments/bag-pilot/lab-check.mjs` — all eleven scenarios in both engines, serially.
- `BAG_PILOT_EVIDENCE=./pilot-evidence node experiments/bag-pilot/lab-check.mjs` — persist reports/screenshots.
- `node experiments/bag-pilot/lab-mutations.mjs` — isolated copies, six deliberate corruptions, requires both engines.
- `npx tsc -p experiments/bag-pilot/tsconfig.json`; `npx oxlint experiments/bag-pilot`.

Do not run these servers/checks in parallel on the fixed port. Browser binary paths may be supplied by environment as documented in the runner. Browser-specific selectors use the real rendered DOM. Chromium captures screenshots; WebKit executes the same assertions, including layout geometry, but does not call Playwright screenshot (WebKit's capture helper injects an inline stylesheet rejected by the lab's CSP). No console error is suppressed and CSP remains strict.

## Contract

Known dose debits once after a confirmed synthetic cup; unknown dose is explicitly unknown, never zero. Stable cup identity and ordered ledger are preserved through retry, failure boundary, cancellation before cup, late reconciliation, and two native IDB tabs. Cancellation after cup is refused. Reconciliation is a measured observation, not an inferred consumption. Manual corrections record a reason. Export/import refuses conflicting or malformed copies; pending work blocks export/import. Offline reload works only after the shell is cached. Test inputs are all synthetic.

Source provenance: original #465 f61db8ae19d2d2ef6322a45bee025d4f1dccd7b8 (tree 05d16a77615ea0ef152b47d0990514dc62a3d544); verified original patch SHA256 40aa38546f3a4e21a673b8115684224f2b45e087e2d3019cf2c28a332a27d017 and incremental SHA256 789e320669aaf8c439b46a6529705f87ea20b76a833d639c0ddf84fc6754ced3 reconstruct exact tree d889cfd27acb7a138a8f31a30a01292c85d66cb5 (17 immutable domain/recovery files); only new experiments/bag-pilot files are added. Original uploaded ZIP SHA256 b577bfd185d94221268e5639bb4d852b14bb2ab3e9b5ddde9c9245ebdd6146d8. Fixes: preserve portion selection on refresh (read actual control ID), explicitly report dose confirmation, assert refresh cannot change selected portion. Browser screenshot limitations do not change product acceptance assertions.

No production or remote changes, no physical-device test, no claims of distributed exactly-once. Real AppData/BrewLog integration requires separate design and acceptance.

## Two independent synthetic bags (stand follow-up)

Choose A (100 g) or B (60 g) explicitly before any operation. Each tab keeps its own selected bag in the URL hash; reload restores that explicit choice. A has four 20 g freeze portions, B two, with independent p1 identities. Switching clears only unsaved fields and old result messages; already persisted cup intent/anchor/portion stays attached to its original bag. While a DB transaction is running selection is locked. A durable lost-response intent is shown only under its bag; before-ledger faults have no durable intent and do not debit, so no recovery after a full reload is promised for that boundary. There is no blend or cross-bag consumption.

Native transactions scope views, events, operation IDs, pending warnings, and prefix export/import to the selected bag. A reused operation ID belonging to another bag refuses, even with identical parameters; a cup anchor cannot be imported/reused against another bag, including a forged valid prefix extension. Explicit target required for mutating API calls (and export/import); no default A debit. Prior v1 synthetic DB schema is unchanged; v2 stand shell cache is separate, no cache-wide deletion. Existing loaded old pilot must reload deliberately to see updated UI. This remains a synthetic stand, with no AppData/BrewLog/sync integration.

## Refreshed #465 integration witness

Base `8f4902b1eb0003f36330f526124199af9f81d9a3` (tree `8fd6ca388d4ea897317a9bd4ba6cf18616612b99`). Original two-bag tree `10f4708e8f92a1be9ebdd91b77adf99c399ca30f` reconstructed exactly from the verified cumulative patch. Shared domain and existing recovery support match by Git blob except `bagRecovery.ts`, which still appends identical conflict witnesses on each retry. Native RED: repeat 3 vs 1, concurrent 2 vs 1, abort/retry 2 vs 1, each browser. Carry the previously verified transaction-scoped witness deduplication and both independent synthetic stands into this base; domain files unchanged. This is local proof only, not product integration.
