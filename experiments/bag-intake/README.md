# #454 · saved-cup accounting boundary

Base b8b432b. Uses the composite identity and physical revision rules of
#465 acfb42e. This pilot begins after a saved cup is available. Unlike the
earlier crash-recovery experiment it never writes a cup, pending intent,
AppData or production storage. All physical bags share one test IDB record.
Retries with the original revision are inert. Reusing a journal ID with a
different anchor requires resolution. A later weighing supersedes the balance
without erasing consumed identities. No deletion or refund command exists.

## Historical IDB pilot at 55c78c2

The existing V1 measurement reader silently discards a sibling bagLedgers
section. See compatibility.test.ts. A missing ledger must preserve local
events. Journal deletion must never remove a consumption event. An older
history can only supply an exact prefix. A divergent history needs explicit
resolution. The pilot recover function only compares internal event arrays.

Before enabling writes, agree a separately discriminated backup envelope
that legacy readers reject, validate the entire ledger before any restore,
include it in rollback and verify V1/V2/V3 imports with V1–V4 outcome records.
Do not repurpose an outcome record version. The eventual command must verify
the live saved cup and the user's selected physical bag under the mutation
lock. The isolated transaction cannot establish that cross-store guarantee.
No cloud sync, migration, or UI registration here.

## Local checks from repository root

    npx vitest run experiments/bag-intake src/brewlog/backupStrengthOutcomes.test.ts
    npx oxlint experiments/bag-intake
    npx vite --host 127.0.0.1 --port 5197 --strictPort

In another terminal run the following commands with installed Playwright browsers.

    node experiments/bag-intake/browser.mjs
    node experiments/bag-intake/browser.mjs --webkit

BM_CHROMIUM_PATH can select a system Chromium. The harness opens a seeded
journal entry and reports button availability. It exercises the pilot by
direct import through Vite, with two IDB connections, then reopens the store.
It does not simulate a product button, actual backup restore or journal deletion.

## Backup checkpoint after 55c78c2

The IDB pilot above remains isolated. No production records are migrated.
A future local command must use the journal mutation lock and a single
brewmate.bag-ledger.v1 localStorage value containing a nonempty JSON event array.
At ae8d944 there was no consumption UI, cloud writer or automatic debit.

Settings wraps a normal export only when that key exists. Outer measurement
backup version 4 carries the original wire and ledger as strings. Earlier
readers reject this version. Legacy imports leave local inventory untouched.
The application replays both histories and accepts only equality or forward
extension. A missing cup is allowed. A conflicting live anchor is rejected.
Recovery-only files retain their restrictions. An emergency memory download
explicitly excludes inventory.

Import is a sequence under the existing lock, without global crash atomicity.
The ledger writes last. Readback failure triggers conditional compensation
only while the attempted bytes still match. Earlier writes can remain and
the application reports partial failure. Retain the source file for retry.

Run with Vite as above, using synthetic data in isolated browser contexts.

    BM_CHROMIUM_PATH=/usr/bin/chromium node experiments/bag-intake/backup.mjs
    node experiments/bag-intake/backup.mjs --webkit
    sh experiments/bag-intake/mixed-backup.sh

The browser check uses the real Settings download and file input. The mixed
check creates a temporary copy of the existing Enso fixture, wraps the input
of its restore helper and runs only the mixed V1–V4 case.

## Local saved-cup UI after 971553a

Import compares the effective history against both current and merged cups,
including legacy files without inventory. A shorter matching history stops
as stale. If the final inventory write fails after the core succeeds, the
confirmed core is visible and Settings reports a partial restore.

A saved journal entry with a known bean exposes Пачка кофе. Register a
unique physical label and pre-use mass or select a matching bag. Confirm a
separate actual amount or enter a weighed balance. No planned dose is
copied. Physical use survives deletion. A confirmed cup cannot switch beans.
The ledger is local, uses the journal lock and travels in the V4 file only.
Cross-device cloud reconciliation is outside this checkpoint.

With the same Vite server as above, run from the repository root.

    BM_CHROMIUM_PATH=/usr/bin/chromium sh experiments/bag-intake/legacy.sh
    BM_CHROMIUM_PATH=/usr/bin/chromium node experiments/bag-intake/entry.mjs

The first command derives V2 and V3 input files from a temporary copy of
the existing synthetic comparison fixture. The second opens seeded saved
cups, drives actual controls in two tabs and verifies raw storage and export.
It does not exercise the timer or a physical device.
