# BrewMate Meta-Harness P0 — opt-in pilot (#209)

Extends Engineering Harness v1 (#138) in a new isolated directory. Node 22 and Git only, no dependencies, network, model calls, production, CI or OpenCode config changes. Run from a dedicated worktree root, with one writer.

## Input limits

All P0 commands accept one JSON value on stdin, at most 1 MiB (1,048,576 bytes, inclusive). Oversized input returns exit 2 with `INPUT_TOO_LARGE`; malformed UTF-8 returns exit 2 with `INVALID_UTF8`. Errors do not echo raw input. Empty/truncated JSON and UTF-8 BOM remain invalid. P0 waits at most five seconds for EOF, even if the buffered JSON already looks complete, then returns exit 2 with `INPUT_TIMEOUT`. Git invocations have a ten-second per-command timeout with forced child termination and exit 2 `GIT_TIMEOUT`; timeout is not a non-ancestor verdict. These are provisional offline limits, not a total command deadline, JSON nesting bound or guarantee about descendant process cleanup. Windows runtime and live adapter deadlines remain independently unverified.

## Gate

QA/coordinator approves the contract before implementation and stores it outside the checkout. Exact allowed file paths (not globs), full base SHA, required check IDs determined by risk and v1 policy. Example only (replace dummy SHAs and paths; never use example as evidence):

```json
{"contract":{"issue":209,"branch":"infra/meta-harness-p0","base":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","allowedPaths":["tools/harness-v2/pilot.mjs"],"requiredChecks":["unit","lint","build"]},"evidence":{"head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","checks":[{"id":"unit","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","exitCode":0},{"id":"lint","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","exitCode":0},{"id":"build","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","exitCode":0}],"judge":{"head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","verdict":"PASS"}}}
```

Bash: `node tools/harness-v2/pilot.mjs gate < /path/to/gate.json`. PowerShell: `Get-Content -Raw F:\harness-state\gate.json | node tools/harness-v2/pilot.mjs gate`; inspect `$LASTEXITCODE`. Exit 0 = structural PASS, 1 = failed criteria, 2 = input/Git error. PASS is necessary in this pilot, never sufficient for DONE/merge/deploy. PARTIAL/BLOCKED can still stop. Git-derived HEAD/branch/ancestry, net committed changed paths (both rename paths), staged/unstaged/untracked paths (not ignored) and clean worktree are checked. Reads are not atomic; no concurrent writers. Git index flags, config and ignored files are not a security boundary. Evidence is supplied, not authenticated; independent QA verifies logs, approved required check policy and actual Judge findings/SHA. The CLI is bypassable until an independently reviewed enforcement integration exists.

## Checkpoint and resume

`checkpoint` consumes JSON with `contract` (same contract), `stage` (inspect, implement, verify, review, handoff), optional `evidence` (same as gate). Save stdout in a new uniquely named external JSON file; do not overwrite an existing checkpoint. Use at stage boundaries, before context exhaustion and model changes. Records metadata, approved contract and paths, and supplied evidence identifiers only if clean and structurally PASS. Checkpoint records `evidenceProvenance` (`SUPPLIED_NOT_ATTESTED` for retained supplied evidence, otherwise `ABSENT`), `recheckEvidenceRequired: true` and `dirtyContentSaved: false`. Dirty changes are not backed up: preserve separately according to v1. Filenames and branch names can themselves contain confidential data; inspect before sharing. Never publish records, raw prompts, credentials or raw logs. Use existing Issue/PR handoff for next action, PR and log links.

`resume` consumes JSON with `contract` and `checkpoint` (saved JSON object). Exit 0 MATCH means clean HEAD, contract and changed paths match. Exit 1 REINSPECT means no evidence reuse without reinspection. Both MATCH and REINSPECT explicitly return `recheckEvidenceRequired: true`; neither authorizes evidence reuse or a completed task. Existing v1 checkpoints without the new fields remain navigable under the same checks. Dirty checkpoints never match. Recheck GitHub HEAD/CI and ownership separately. No file restoration or automatic session restart.

## Metrics

`metric` consumes JSON e.g. `{"issue":209,"status":"PARTIAL","elapsedMs":1200,"toolCalls":3}` and outputs one JSONL record. Append to an external per-run log with one writer. Fields: elapsedMs, inputTokens, outputTokens, toolCalls, reviewRounds, ownerInterventions. Unknown = null, not zero. Reported status is caller supplied, not verified. Keep task/variant, model/version, budget and evidence references in a separate approved manifest; do not log raw conversations or tool arguments/outputs. Do not count repeated checkpoints as independent runs. Baseline not yet measured; use paired tasks/model/budget and held-out tasks before enabling mandatory policy.

### Explicit bound metric (J219-01a, offline only)

The original `metric` command still emits version 1 for manual, unbound records; it rejects reserved assignment/run-ID fields instead of dropping them. Use `node tools/harness-v2/pilot.mjs metric-bound < /path/to/metric-input.json` for the separate version 2 record. Exact permitted input keys: assignment, approvedAssignmentSha, status and the six optional counters above. Missing counters remain null.

Before a run, QA/runner must generate a fresh lowercase UUIDv4 and retain the approved assignment and SHA-256 outside the checkout. Assignment version 1 has exactly these scalar keys: version, runId, issue, startedAt, pairId, variant, position, planSha, variantSha, taskSha, model, environmentSha, tokenLimit, wallMs. SHA-256 is calculated over UTF-8 JSON with keys sorted lexicographically, no whitespace (JSON.stringify of the sorted object). IDs and plan fields follow BrewMateBench; startedAt uses canonical ISO UTC milliseconds. A pin mismatch, invalid assignment, or recordedAt before startedAt is refused with exit 2. A bound metric preserves runId and assignmentSha and is not an authenticated measurement. See the integration README for the explicit bound conversion and remaining gates.

## Verification, follow-up and rollback

`node --test tools/harness-v2/pilot.node-check.mjs` uses disposable Git repositories and Node built-in tests. The Vitest-native `pilot.test.mjs` bridge invokes the whole standalone suite from the existing `npm test` CI job and requires all sixteen tests to pass without skips. The explicit Node command remains available. No package/CI workflow changes. Independent QA: exact HEAD, Windows Node 22 and OpenCode V2 standalone; exercise actual interrupted session, external storage and permissions; then propose opt-in adapter/command. V2 plugin API differs from V1; no unverified hooks installed. Next: measured baseline, benchmark split, bounded loop detection, trusted evidence adapter. No mandatory policy until reviewed. Rollback: stop invoking CLI, revert isolated PR if merged later, delete external state only with owner approval. No product data affected.
