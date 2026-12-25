# #454 — independent synthetic saved-cup recovery pilot

**DONE for this isolated contract. STOP integration/cutover.** Reimplemented
from the actual Draft #465 `f61db8ae19d2d2ef6322a45bee025d4f1dccd7b8`
(tree `05d16a77615ea0ef152b47d0990514dc62a3d544`), not from any external
agent's untransferred patch or report. Uses unchanged `bagRecovery.ts` and
the real `src/beans/bagInventory.ts` reducer. Eight new files in the
experimental directory; existing #465 files, src, runtime, backup/sync,
AppData/BrewLog, UI, CI, dependencies and deployment untouched.

## Run

From repository root with installed project dependencies/Playwright 1.65.2
and Chromium/WebKit, on Node 24 (tested 24.24.0):

```sh
npx tsc -p experiments/bag-recovery/tsconfig.pilot.json
npx oxlint experiments/bag-recovery/bagCupPilot.ts experiments/bag-recovery/pilot-*.mjs
npx vitest run experiments/bag-recovery/bagRecovery.test.ts src/beans/bagInventory.test.ts
cd experiments/bag-recovery
node pilot-check.mjs
node pilot-mutations.mjs
```

The standalone loopback test server at http://127.0.0.1:43149/ serves only
literal allowlisted sources, stripping TypeScript syntax using Node's
experimental stripTypeScriptTypes API; no product application loads. The
page is a test witness, not user UI. Dedicated synthetic DB name
`bm454-independent-synthetic-pilot-v1`, origin/controlling-SW guard, CSP
denies connections/workers/forms/resources outside the allowlist. No local
storage or real profile, no dependency installation in the experiment.
Separate fresh browser context with two actual tabs for every case. Do not
run against a real app or browser profile.

Optional absolute `PLAYWRIGHT_MODULE`, `CHROMIUM_EXECUTABLE`,
`WEBKIT_EXECUTABLE` permit use of installed engine binaries.
`BAG_PILOT_QA_PATH` / `BAG_PILOT_MUTATION_QA_PATH` route evidence outside
checkout. `BAG_PILOT_CASE` selects a literal named case in both engines;
unfiltered run is required for full evidence. Reports start incomplete and
success requires all expected executions passing. Mutations modify only
disposable copies and require actual numeric assertion failure in both
engines; original working source is unchanged.

## Contract and limitations

- The durable intent + pending ledger, confirmed historical cup, and
  recover/ledger debit are **three different commits**. Each native IDB
  transaction is atomic within its own scope; there is no cross-commit
  atomicity, global exactly-once, real multi-device ordering or durability
  after arbitrary eviction/power loss. Exactly one tested reconciled movement
  for a known cup after accepted retry, not exactly-once workflow delivery.
  If recovery conflicts or dose/history is unknown, it may not debit.
- `savePilotCup(db, input, fault?)` requires base prototype's stable
  `savedCupOperationId(bag,anchor)`, no random event IDs. Explicit response
  loss injection at before/after-ledger, before/after-cup, before/after-recover
  yields `status:'response-lost'` and no fabricated deducted/balance result.
  Tests inspect actual durable state at each cut, reload page, retry twice
  in two tabs, require one stable saved-cup event and integer remaining
  mass. This models lost responses, not browser/OS crash or actual quota.
- `writePilotCup` checks exact original intent payload/status and global
  anchor under the same IDB transaction used to write the cup. A cancelled
  intent cannot write via this adapter. Existing confirmed record retains
  first reconciliation witness, dose and deletion state. A conflicting
  same-ID anchor, bag/source/dose, or witnessed orphan/cross-bag event
  closes only its own exact pending intent as conflict, never overwrites
  another intent. A subsequent recovery cannot debit that refused intent.
  Unmodified prior prototype's historical writer can still create an
  isolated raw cup after cancellation; cancelled recovery does not debit it.
  No claim of fencing externally written or missing/tampered old data.
- `cancelPilotCup`: checks exact original payload before status. Durable
  cancelled intent can be created before initial intent write. Cancellation
  **committed** before the cup commit prevents movement; once a cup exists
  it refuses cancellation or reports already committed (no refund). For
  conservative global ID safety, cancel also refuses when another cup with
  the same cupId but different timestamps exists (cup-already-saved is a
  conflict reservation, not proof it is the same physical cup). A later
  write correctly identifies same-id-multiple-anchors, terminal conflict,
  no second movement. No timestamp-only dedupe or weaker identity. This is
  not a physical undo/correction; separate product contract required for void.
- `confirmPilotDose`: known positive integer mg with confirmed source only;
  validates exact original intent, current unique cup identity, not deleted,
  and immutable previously confirmed dose/source. Explicit confirmation
  updates cup in its own transaction and recovery follows. Repeat same
  confirmation is harmless; conflicting confirmation is refused. Original
  unknown input retry never downgrades a recorded confirmed dose. Pending
  unknown makes balance unknown; after physical reconcile, correction
  changes only historical consumption through base `correct-cup` event,
  retaining measured balance. Deleting a previously accounted cup does not
  refund. Deletion before confirming unknown cup blocks confirmation.
- `saveUnassignedCup`: test-only reserved unassigned bag marker (no ledger
  or intent) represents cup with no bag. No automatic reassignment/debit.
  A non-existent referenced bag intentionally **still saves the historical
  cup** (journal-first, not an inventory debit); history-unavailable remains
  pending with no ledger/event and no fictional stock. Do not lose the
  historical cup merely because bag history is unavailable. If the ledger
  later appears without original witnesses, recovery refuses as
  reconcile-order-unknown and preserves that cup. Late intent/cup across
  physical reconcile also conflicts without changing measured remainder.
- Test transactions scan all three small synthetic stores, not a scalable
  production adapter. Request snapshots use structuredClone; no plan
  `doseG` enters ledger. Existing prototype reducer handles milligrams,
  historical correction and stable event dedup; no duplicated math.

## Verified evidence (2026-12-24)

Initial **54/54 native browser checks** (27 Chromium 159.0.8154.6 and 27
WebKit 27.2, no skips), including six boundaries/reload/retry, durable
cancel-before-intent/cup, stale cancellation payload, cancel<->write race,
same/different dose two-tab saves, cross-bag collision, concurrent unknown
confirmation, known deletion/unknown deleted refusal, after-weighing
history-only correction, unassigned/missing-bag cases, late intent/cup,
source mismatch, and localStorage sentinels. An existing #465 browser test
assumes the first scheduled Promise wins a conflicting dose race; that
ordering is not guaranteed. The new two-tab test asserts one actual winner
and uses the winner's dose for mass, without weakening the one-event
invariant or editing the old test.

Actual deliberate mutation RED in both engines, then unchanged GREEN suite:

| Mutation | Wrong remaining mg | Required mg |
| --- | ---: | ---: |
| Duplicate saved-cup debit on committed retry | 76000 | 88000 |
| Ignore terminal cancellation with late historical cup | 88000 | 100000 |
| Replace history-only dose correction with fresh debit after reconcile | 68000 | 80000 |

**3/3 mutation families caught, 6/6 actual numeric invariant failures**,
not missing-module failures. Mutation runner never writes base checkout
or adds random IDs to candidate. Existing reducer and recovery/backup
unit suites **27/27**; strict typecheck exit 0, targeted oxlint zero
diagnostics, new script syntax checks. No full app build/CI, existing
Playwright suite, physical iPhone, real ledger, production database,
sync, backup integration, multi-device or real quota/power-loss tested.
No integration or release approval. Independent QA of the candidate is
the next gate before any publication.

## Grok static review follow-up (2026-12-24)

Rechecked exact original local candidate
`44b65d701648e0ec31cd3f96a45b7118b7f34ec4` (tree
`1eaeeb31dd37856e3052a30f48634a08753baa96`) against actual #465 base
`f61db8ae19d2d2ef6322a45bee025d4f1dccd7b8`. The static reviewer did not
have base code. It already checks existing operation payload/status before
creating pending intent, and native transactions overlap in the same stores.

- **G1 hypothetical lost cancellation not reproduced.** Seven added
  witness tests, including six scheduling cases and the same-ID/different
  anchor refusal below, passed on the unchanged implementation. A no-op
  chained IDB get holds an actual native readwrite lock on the first tab
  until the competing transaction in the second tab has been submitted;
  no application write is intercepted or reordered. Both cancel-first
  and begin-first empty-intent orders, cancel-first full save, save begun
  first then cancellation lock before the queued cup commit, and cup-lock
  first with queued cancel are deterministic; also an ungated concurrent
  full save/cancel. Cancellation commits before cup -> cancelled terminal,
  remaining 100000 mg, no ledger movement; cup commits first -> cancel
  refuses, recovery exactly one tested movement, 88000 mg. This does not
  promise cancellation wins when the cup already committed, and it is not
  cross-commit atomicity or a fence on noncooperative external writers.
- **G2 intentional journal-first contract**, not a defect: missing named
  bag still has a confirmed historical cup, no known inventory movement,
  pending history-unavailable; later ledger appears, recovery refuses
  reconcile-order-unknown and original cup raw/dose/witness stays unchanged.
  The strengthened executable case verifies this separately from unassigned
  cup handling.
- **G3 conservative same-cupId collision** confirmed: an existing cup with
  the same cupId but different timestamp pair reserves the identity;
  cancellation of the new ambiguous request refuses without writes, then
  write/recover remains terminal conflict and the original cup/88000 mg
  retained. No weakening to timestamp-only or anchor-only identity. UI
  label precision for collision vs exact saved cup remains a future contract.
- **G4 no test or implementation defect**: the existing winner assertion
  first requires exactly one committed and one explicit payload-mismatch
  result, then indexes the actual winner, never scheduling order. This
  is not the older #465 fixed-order test concern.
- Dependency proof: unchanged `bagRecovery.ts` SHA-256
  `d70925e98e49b40cd6a95efb77a812d0f711891f99b7f3fa6b83d0cd1d5e9bc1`;
  unchanged `src/beans/bagInventory.ts` SHA-256
  `d4c46eb4ae06a67bd2aca52717c90607c3fef60f2208e1dea440bb4e3a80aa2b`.
  Both byte-identical to exact #465, both mutation anchors unique (count 1);
  `source-needles.json` records the exact source anchors and hashes.

Original implementation needed no change. Final expanded **68/68 native
browser tests** (34 each Chromium 159.0.8154.6 and WebKit 27.2, no skips);
7 added review cases **14/14** on the exact unchanged implementation; no
actual product RED claimed. Three deliberate mutations rerun **6/6 actual
numeric RED**, 76000 vs 88000, 88000 vs 100000, 68000 vs 80000 mg on each
engine. Unit 27/27, strict typecheck and targeted lint exit 0. Only
`README-pilot.md` and `pilot-check.mjs` changed relative to the original
candidate. The isolated proof still does not authorize runtime integration,
production, migration, sync, backup, real ledger, user devices or release.

## Conflicting-payload witness idempotency (independent Mistral follow-up)

Base pilot candidate `178e6d82950bb0f0f0306e723c832f1a1189a624`,
tree `81d274820d610dbd360c36d5f9c7474c3fe1820d`. The faulty inherited
`bagRecovery.ts` was byte-identical to exact #465 `f61db8ae19d2d2ef6322a45bee025d4f1dccd7b8`
(blob `4287d384063615c86bde378ab4cf01c4e9456f58`). Direct native browser
probe against the two unmodified #465 modules reproduced mismatch witness
counts 1→2→3 in Chromium and WebKit, balance 100000 mg, events empty,
original intent pending 12000 mg.

The review reproduced the same defect on the exact prior pilot with new
tests only: lost reply after stale ledger commit, reload and two retries
(3 rather than 1 witness); two actually overlapping native transactions
(2 rather than 1); injected native abort after successful ledger put, then
retry and repeat (2 rather than 1). **6/6 semantic RED** across both engines.

Fix: in the existing `beginSavedCup` readwrite transaction, match the
full previously recorded witness tuple: operationId, kind=saved-cup,
status=conflict, reason=payload-mismatch, and exact normalized
`inputFingerprint` string (bag, anchor, dose and source). An already
recorded exact mismatch returns the same conflict result without another
row or ledger write. Distinct dose/source/unknown payloads still create
distinct evidence; no clock, hash collision, generated identifier, mass
movement, or intent replacement. Existing duplicate rows are preserved,
not silently compacted. If a ledger is absent, the old behavior is
unchanged (no witness row to persist in that absent ledger); this is not
a new universal durable evidence log or integration policy.

After fix:
- Full native browser suite **74/74** (37 Chromium 159.0.8154.6 and 37
  WebKit 27.2; all previous 68 plus 6 new; no skips).
- Four mutation families caught (8/8 semantic assertions): original
  double debit 76000 vs 88000 mg; cancelled debit 88000 vs 100000 mg;
  mistaken correction 68000 vs 80000 mg; duplicate mismatch 3 vs 1
  witnesses with named REPLAY_WITNESS_COUNT marker.
- Existing unit suites **27/27**, strict pilot TypeScript, targeted
  oxlint, syntax and diff checks exit 0.
- The stale cancel is a no-op; original valid save still debits exactly
  once to 88000 mg; exact cancellation in the separate concurrent
  scenario leaves 100000, no cups/events. Native rollback after successful
  put leaves all stores identical. A committed mismatch response is not a
  successful brew. Retry remains conflict, not a fictional accepted debit.

Modern Web Guidance: searched for IndexedDB transaction deduplication
and atomic storage writes. No directly applicable guide was returned; the
existing native transaction boundary was deliberately retained unchanged.

Only experimental files modified. No runtime, production, sync, actual
backup/ledger, physical iPhone, permanent old-data migration, quota,
power-loss or cross-device claims. No push, PR, deploy or merge.
