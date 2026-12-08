# Harness loop advisory — isolated pilot (#215)

Node 22, no dependencies, network, model calls, permissions or OpenCode config changes. Offline diagnostic only. Does not invoke, retry, cancel, switch or block tools or sessions.

## Input and meaning

Pass a JSON array of up to 256 completed, chronological events from ONE session and one task, UTF-8, max 128 KiB. Each row has exactly five fields: `seq` (positive safe integer, strictly increasing), `state` (lowercase 64-hex fingerprint or null), `action` (lowercase 64-hex fingerprint), `kind` (`read`, `test`, `other`), `outcome` (`succeeded`, `failed`, `unknown`). A gap breaks continuity. No raw arguments, prompts, file names, output, credentials or user data. Inputs are supplied, not attested.

The future trusted adapter must use stable opaque action IDs representing the same normalized operation and a fingerprint covering relevant observable code, worktree, task and external state at completion, not just HEAD. Do not hash secrets or low-entropy sensitive values for logging. Prefer in-memory or keyed opaque identifiers. If state cannot be reliably established, use null. Include all intervening events, including other actions; do not filter gaps away or merge sessions. Do not label arbitrary shell commands read-only. Never rely on model self-reported success. Adapter is not implemented here.

Eligible observations are repeated completed reads (success/failure) and failed tests, with the same known state and contiguous sequence. A successful test, other action, unknown result/state, changed state or gap breaks continuity. A suffix with at least three exact repeats of a pattern of 1, 2 or 3 eligible actions yields WARN; the shortest qualifying period wins. Longer or non-exact loops are out of scope. Reports only the current suffix, not resolved historical loops. It can warn again on subsequent events; a future caller must rate-limit/deduplicate notices. Legitimate retry or rereading can still warn; WARN is not proof of waste. NO_SIGNAL is not proof of progress.

## Execution

`node tools/harness-loop/detect.mjs < /path/to/normalized-events.json` (PowerShell: Get-Content -Raw file | node tools/harness-loop/detect.mjs). Exit 0 for WARN or NO_SIGNAL, exit 2 for invalid input. WARN includes only period, repeats and first/last sequence; errors do not echo input. No persistence. A local caller must impose a timeout for incomplete stdin. This is a bounded detector, not an automated recovery system.

Recommended response to WARN: ask coordinator to inspect actual progress and choose a different strategy or document blocker, not automatically cancel or switch model. The owner retains all approval boundaries.

## Checks and next

`node --test tools/harness-loop/detect.node-check.mjs` executes standalone tests; `detect.test.mjs` is a Vitest bridge in existing npm test, asserting all 12 tests passed without skips. No common CI configuration edits. Update expected count when intentionally changing the suite. Synthetic input only. Independently verify exact HEAD, Windows runtime and actual OpenCode V2 events, define secure normalization, dedup and false-positive evaluation before adding any hook. Measure advisory precision and overhead on real baseline; no claim of effectiveness yet. Rollback: stop calling the module; revert isolated PR if merged later.
