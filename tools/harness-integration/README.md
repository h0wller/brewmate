# Offline Meta-Harness acceptance candidate (#218)

Candidate only; not an approved release or installed OpenCode adapter. Branch descends from #217 (aff9e1c7a5193559d2ecd74f00c8a074c09d6e37), containing frozen #210 plus test-discovery fix. Exact directory snapshots from #212 (f983d9fc5c4451cd15d38de779568cfa558c5e9f) and #216 (4ec94ddfaed4e09f3200d88d5dc05148ab3a38a6) are copied, not merged. Original PRs remain independent. Any source change requires re-pin, re-review, and re-test. Do not merge this candidate or duplicate its changes into main before coordination.

## QA-only bridge
Run `node tools/harness-integration/metric-to-run.mjs` with one UTF-8 JSON object on stdin (maximum 1 MiB). Exact top-level fields: plan (BrewMateBench frozen plan), approvedDigest (independently pinned digest), metric (exact P0 metric record), identity (all non-metric benchmark run fields plus issue, matching metric.issue). QA must independently associate metric record with the correct run; P0 has no unique run ID, and issue alone does not establish identity. Do not give the optimizer holdout plan or results. Outcome and criticalRegression are supplied independently, never derived from reportedStatus. Unknown metrics remain null. Conversion reuses the comparator for schema/plan validation and emits one JSONL-compatible row; success is structural only, not acceptance or proof of measurement. Wrong schema, digest, issue, run identity, or oversized input fails with exit 2 and a generic error. Keep raw data and private holdout outside checkout. Avoid sensitive IDs.

## Verification
Run from candidate worktree:
```
node --test tools/harness-v2/pilot.node-check.mjs tools/harness-bench/compare.node-check.mjs tools/harness-loop/detect.node-check.mjs tools/harness-integration/acceptance.node-check.mjs
```
Existing npm test runs four Vitest bridges. Synthetic tests cover real temporary Git repositories, checkpoint drift, independent failure despite reported DONE, unknown counters, repeated read warning, malformed input and CLI exits. They do not establish real agent benefit. No runtime OpenCode installation/configuration or model calls. Independent QA and Windows/OpenCode V2 smoke are still required. Next: validate actual sanitized session/event schema and tool permissions, per-run identity, then collect preregistered baseline before optimization. No automatic cancellation or model routing. No new paid services.
