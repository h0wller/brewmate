# R1a.11 — J224 diagnostic/reporting corrections

Scope: #223/#224, Judge comment 7517027013 on `ea48985d`. Research only.
This does not change frozen v2.0 scientific criteria or authorize physical R1.
The frozen annotation plan digest input contract is unchanged.

## J224-01: computed is not admitted

`evaluate_audited_b0` returns `diagnostic-scored` when computation completes.
Only `diagnostic_benchmark` contains results, explicitly tagged
`diagnostic-only`, `reference_admitted: false`. `engine_kind` retains the
underlying engine version. The legacy `benchmark` field and new
`admitted_benchmark` are always null. This deliberate fail-closed output
contract change requires consumers to opt into diagnosis. Existing direct
research kernels remain diagnostic. Conditional P/R and ECD statistics and
candidate-only directional arithmetic are not acceptance evidence.

Each side has a blocked `reference_admission` with a separate nominal gate,
reasons, clear counts, and retained fractions. Each frame and each planned
session also has a blocked admission record. The session nominal flag is a
conservative all-four-slot summary, not the R1 criterion. `labeled-eligible`
means acquisition eligibility and structural label validation, not accepted
reference. A/B conditional arithmetic is unchanged. No independent reference
admission exists even on perfect nominal agreement; `r1_gate_passed` is false.

## J224-02: preserve verified acquisition receipts

Verify the ledger independently before annotation-plan validation. After its
frozen hash and structural validation pass, retain all 12 slots, stopped/
recorded/integrity-blocked status and stop reason. Only individually validated
source/evidence/recorded-result attempts receive `capture-verified`; a no-file
event is explicitly `declared-no-file`, not verified physical evidence. If
ledger digest/structure fails, return no acquisition receipts. If an individual
hash or recorded-result check fails, suppress that row, preserve other verified
rows and `ledger_errors`, and invalidate all selection and scores.

For an intact ledger, keep the acquisition-selected retry visible even if the
annotation audit fails. Every row receives separate annotation status/reason.
A previously refused, readable source whose supplied layout digest matches but
whose layout fails validation is `layout-unavailable`, reason
`hash-bound-refused-capture-layout-invalid`. This is a report-only failure,
not proof that the real image is inherently unannotatable. It permits neither
omitting labels nor admitting this dataset. Null annotations on a readable
frame, invalid layout on a capture-pass frame, and hash mismatches remain
contract refusals. Other verified attempts, including retry, stay visible.
On any audit failure withhold all numeric frame results and benchmarks. No
partial score or silent rescue. No changes to candidate metrics.

## Proposed protocol addendum v2.1 — NOT FROZEN / pending Judge

The following proposals require independent review; they are not new v2.0
thresholds and must not be tuned on R1 data.

**Unannotatable layout (J224-02 remaining physical procedure).** Before any
candidate inference or A/B comparison, an independent acquisition reviewer
records source/evidence/layout SHA-256, attempt/slot, objective failed check,
reason, reviewer pseudonym, phase, and immutable QA-held receipt. Keep raw
file privately. Independently confirm that fixed geometry cannot be recovered
under the prescribed acquisition rules; no retrospective null declaration.
For this case geometry, native annotation agreement (if no valid crop), ECD,
and performance are null. Retain the rejected attempt in first-attempt and
coverage denominators; valid acquisition retry follows existing first-pass
selection only. Never reclassify a capture-pass or integrity failure to rescue
coverage. Current code does not authenticate receipts or admit failed-layout
cases; it blocks metrics and preserves evidence for review.

**Mutual resolvability (J224-03).** Current warning uses proposed minimum 50
matched objects per side (v2.0 requires 50 resolved objects, not 50 matches).
Report each annotator's retained clear count fraction and exclusion counts;
conditional 100% P/R on a small/excluded subset is not reference admission.
For review propose >=50 mutually resolvable matched objects, >=90% retained
clear-object count per annotator, >=90% nominal visible coffee area retained
in mutually resolvable subset per side; include ambiguous/clipped/below-floor/
unclassified-ignore area in denominator rather than inventing counts. Report
all counts, excluded area and reasons, contact and size strata, denominators;
propose minimum 10 matched objects per reported contact/size stratum for
numeric conclusions, otherwise insufficient labels. These numbers and area
semantics must be reviewed on development/synthetic data before freezing.
Current code does not implement new projected-area or strata admission gates.
Propose symmetric `2*abs(a-b)/(a+b)` with inclusive .10 and an explicitly
reviewed absolute numerical tolerance (candidate 1e-12 dimensionless); test
exact threshold and values on both sides before freeze. Current float
comparison unchanged; none of these proposals estimate physical uncertainty.

**Adjudication history (J224-04).** Independent QA holds separate immutable
receipts: A and B label package digests, codebook/context and acquisition
disposition before readers see each other's or model outputs; then consensus
digest plus complete decision log after A/B commitments and before candidate
evaluation. Pseudonymous IDs, blinded fixed crops, independent reviewer;
no personal images in Git. Every disagreement/addition/removal/class change
has source object/region ID, reason, reviewer, prior A/B and consensus links.
Verify phase order, coverage and missing/changed decisions in a synthetic
dry-run and have QA verify real receipts. Hashes alone cannot prove phase
ordering or independence. Receipt authentication/dry-run not implemented.

R1 stays blocked pending independent review of these decisions, real labeling,
calibration uncertainty, config freeze and physical pilot readiness. No model
inference, runtime, merge, production deployment or paid operation.

## R1a.12 — Round 2 J224-R2-01

Round 2 (PR #224 comment 7517459589) accepted J224-01 and the original
layout-refusal scenario. Exact artifact-set equality remains mandatory for
selection, annotation audit and all scores. After the frozen ledger and
its evidence index validate, an artifact-set mismatch now records the global
`artifact-set` error but verifies available expected attempts individually.
Each missing expected file records `<slot>/<number>:artifact-missing` in
`ledger_errors`, not a fabricated verified receipt. Unexpected files are
never inspected or reported as attempts. Existing per-attempt source/evidence
hash and recorded-result checks still apply. Verified siblings stay in the
12-slot journal, always unselected while integrity is blocked. No partial
metrics; invalid ledger digest/structure still produces no receipts.

Six synthetic regressions cover missing original/retry, extra, combined
missing/extra/corrupt, unverified plan, and deterministic no-mutation replay.
The proposed v2.1 coverage and independent adjudication rules above remain
unapproved; no physical R1 admission or candidate configuration freeze.
