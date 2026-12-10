# R1a.13 — QA phase receipts and label completeness proposal

Status: PROPOSAL, not frozen or approved. Reference: #224 Round 3
(7517824255) accepted J224-R2-01 at `1ba9cc05732fe9750e8b58691a467139916d9378`.
Do not repeat that remediation. J224-03/04 remain open; physical R1 blocked.
Frozen v2.0 and the proposals in J224_REMEDIATION.md are unchanged.

## J224-03 — proposed denominators to approve before R1

Evaluate A and B independently on each required side of each eligible frame.
Never pool a failed side with a good one. Start from exhaustive independent
native annotations; apply the common optical floor and fixed central-zone
inclusion rule before mutual-resolvability filtering. Keep counts and projected
area of all exclusions, including clipped, below-floor and ambiguous regions.
The following are proposed, not implemented as new admission gates:

- At least 50 one-to-one matched mutually resolvable instances per side, IoU
  >= 0.50. Existing P/R >= .90 and median symmetric relative nominal ECD
  difference <= .10 remain conditional metrics, not admission on their own.
- Per reader, retained clear-object count / original clear-object count >= .90.
  The numerator counts the whole clear objects surviving the predeclared
  mutual exclusion process, including unmatched retained objects. Report
  matched/original clear count separately; never count excluded objects as TP.
- Per reader, nominal central-zone area of retained clear masks / total nominal
  possible visible coffee area >= .90. Denominator is clear + below-floor +
  clipped + ambiguous + unclassified ignore area for that reader, without
  overlap; known chaff and confidently labeled paper excluded. Use clipped
  mapped pixel-cell footprints, not pixel counts or unweighted mask union
  across readers. Unknown/zero denominator means insufficient evidence, not
  100%. This is coverage of declared labels, not measured physical PSD.
- Report contact and size strata using the existing clear-contact classes and
  common nominal ECD bins; keep denominators and exclusions for each reader.
  Proposed minimum 10 matched instances for a numeric per-stratum conclusion.
  Below this, retain raw counts and label `insufficient-labels`; no inference
  about that stratum. A scarce stratum need not by itself reject an otherwise
  qualified side; Judge must approve the rule before the freeze. Never infer
  per-stratum agreement from pooled results.
- Propose inclusive symmetric `2*abs(a-b)/(a+b) <= .10` with absolute
  dimensionless tolerance 1e-12 solely for floating-point comparison at the
  threshold. Test boundary and adjacent values before approval; this is not
  optical uncertainty. Do not silently change existing arithmetic.

If any required denominator or gate fails, no admitted reference; retain
explicit diagnostics. The 90% area criterion may be impracticable for fine
coffee; assess feasibility on independent development/synthetic data only.
No relaxed threshold after seeing R1. Owner and Judge review required for
all rules (including numerical tolerance and scarce strata). No new area or
stratum gate is implemented in this patch.

## J224-04 — synthetic commitment-chain prototype

Proposed real workflow: independent QA freezes acquisition/annotation scope,
codebook and disposition before releasing blinded crops. Readers A/B work
separately. QA collects each digest before sharing either document with the
adjudicator. After independent adjudication, QA holds a separate final receipt
binding both prior reader commitments, consensus and complete decision log.
Candidate evaluation is later. Keep identities, photos and actual receipts
private; no timestamps, signatures or identity evidence fabricated in code.

`src/phase_receipts.py:verify_dry_run(scope, documents, decisions, receipts,
anchors)` tests only synthetic declarations and returns structural consistency,
not verified independence or admission. `scope` has version
`qa-scope-proposal-v1`, `synthetic:true`, ledger/codebook/disposition SHA-256,
four distinct role pseudonyms and an explicit inventory of native contexts.
The scope is externally anchored. Each reader receipt has separate
`before-adjudication` phase, exact role, scope and QA identity, and per-context
annotation digests. The final `after-adjudication` receipt links both exact
reader-receipt hashes, scope, QA identity, consensus document inventory and
whole decision-log hash. The verifier takes expected scope/A/B/final hashes
from its caller; in real use those anchors must be obtained independently
from QA, not recomputed from the candidate's submission.

Every declared context must have A/B/consensus and an exhaustive decision
log. All objects, including excluded classes, and a special `@ignore` region
when nonempty are partitioned by role into decision groups. Each role-local
ID is used exactly once. `unchanged` requires exactly one identical class
and RLE region in each role (IDs need not match). Other groups must explicitly
record `reviewed-change`, reviewer pseudonym and nonempty reason, with member
lists referencing original and consensus IDs, possibly empty for additions or
removals. An explicit grouping records a decision, not its scientific validity.
No actual signature, trusted timestamp, chronology authentication, independent
QA custody, proof of blinding or semantic correctness of decisions is inferred.
All admission and independence flags are false even on structural success.

Prototype limits: up to 48 declared contexts and 1539 decision groups per
context; uses existing native RLE/context validation and canonical SHA-256
limits. Scope, ledger/codebook/disposition hashes and `synthetic` are supplied
by caller; the verifier does not inspect their backing artifacts, prove actual
scope completeness, decode captures, authenticate real reviewers, or enforce
release timing. It is intentionally not wired into `annotation_audit.py` or
B0, and rejects `synthetic:false`. Real-input relabeling as synthetic remains
possible; result never grants R1/admitted benchmark. The synthetic fixtures
provide all four externally held hashes as test values, not real QA evidence.
The next implementation step, after scope approval, binds the scope to the
verified acquisition ledger including layout-unavailable disposition, then
connects independently held receipts and coverage diagnostics to the audit.
No model inference, config freeze, new physical acquisition, merge or deploy.

## R1a.14 follow-up

Judge 7518214259 agreed the starting thresholds and the next implementation
step. See `QA_INTEGRATION.md` for implemented criteria, separate QA journal
contract, source-bound dry-run and remaining development/independent custody
requirements. This historical proposal is not the final frozen protocol.
