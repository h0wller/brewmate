# R5: Espresso goal memory — gated migration experiment

Base: `00e49a91daa55eac5d3dede57c33a07b4936fe67`.

This directory is an **isolated prototype**, not imported by the application.
No runtime code, journal format, backup wire, storage key, CI, or deployment is changed.

The existing V1–V3 journal has immutable shots and a separate, sharpness-only
linked-trial outcome. Do not overload that outcome to represent manual tastings.
Proposed V4 adds `goalObservations` for explicitly confirmed, comparable pairs.
It preserves old shots and outcomes, checks full immutable pair snapshots, stores
unknown distinctly, rejects incompatible/missing context, and rejects conflicting
observations sharing the same pair/goal/preserved-property key. Strength is a
reported perception; never infer it from TDS. A separate `null` preserved result
means no preservation goal, not that a planned property was preserved.

No new record on read, cancel, or skip. First explicit save only may create V4.
Exact retries are no-ops; older backup absence cannot delete records. Both V5
and V6 outer envelopes must retain all pre-existing checks, including the bag
movement anchor in V6. The test oracle uses the legacy projection **only after**
validating the proposed V4. The actual old reader rejects V4 rather than silently
losing data; rollback therefore needs an explicit compatibility plan before any
production write. Future code should freeze V4's historical validation rules
separately from future recommendation eligibility, so changed grinder rules do
not invalidate a previously legitimate record.

Run the prototype:

```sh
npx vitest run experiments/espresso-goal-memory/model.test.ts
```

Not yet implemented: runtime writer/decoder, locking and stale baseline checks,
UI saving and restoration across restart/backup, old-client rollback guidance,
independent review, hosted CI. R6 recommendation reuse is separate: the result
of one manual pair is descriptive, not causal proof or automatic recipe change.
