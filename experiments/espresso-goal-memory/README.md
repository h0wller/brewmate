# R5: Espresso goal memory — gated migration experiment

Base: `00e49a91daa55eac5d3dede57c33a07b4936fe67`.

The isolated prototype is preserved in commit `0690ce52f8aad581d55adb01923ff829565347f4`. The compatibility reader now lives in `src/extraction/espresso`; the reader checkpoint is a rollback floor, not a released build.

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

Run the actual compatibility tests:

```sh
npx vitest run src/extraction/espresso/goalObservation.test.ts
```

The reader compatibility checkpoint decodes V4, displays saved observations, preserves them in legacy mutations, and validates V5/V6 import/export. The writer enables explicit writing only after the user confirms the pair. Reader rollback floor: `5b3cb2ab5849df9593e7539a7c9ec3c99f3a9957`. No automatic migration or downgrade; retain a protected full copy before any deployment. Roll back to the reader checkpoint or a later compatible version, never to a pre-V4 reader. The pre-V4 decoder refuses incompatible records; its raw recovery download remains available. Independent review, hosted CI and physical tasting remain separate. R6 recommendation reuse is separate: the result
of one manual pair is descriptive, not causal proof or automatic recipe change.
