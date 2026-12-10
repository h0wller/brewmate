# R1a.14 — J224-03/04 implementation and pre-freeze development check

Status: implementation for independent review, **not frozen, not physical R1**.
Source of agreed requirements: Judge #224 comment 7518214259 on `2f15928e`.
Previously accepted J224-01/02/R2-01 remain unchanged; frozen v2.0 is unchanged.

## J224-03: independent reader and side coverage

`qa_coverage.evaluate_side` uses the same whole-object mutual exclusion
helper as `annotation_metrics.agreement` and the existing exact maximum
cardinality / maximum IoU matcher (IoU >= 0.50). Original clear A/B masks
must satisfy the common optical floor and central-zone/guard geometry in the
source-bound wrapper; invalid clear masks refuse rather than being silently
removed. No candidate predictions or consensus affect A/B metrics.

For **each reader, each eligible side**: original and retained clear counts,
matched count and both fractions; retained clear projected area divided by
all potentially coffee area in the central zone. Excluded clear, below-floor,
clipped, ambiguous and unclassified-ignore pixels remain in that denominator.
Confident paper and chaff do not. Projected cells are clipped with the existing
coverage primitive; partition disjoint, no duplicate pixels. Unknown or zero
count/area denominator is insufficient. Retained but unmatched clear masks
count toward coverage, not TP. Retention and match count are distinct.

Implementation thresholds (Judge approved, not final freeze): 50 pairs,
per-reader count and area >= .90, precision and recall >= .90, median
symmetric relative ECD <= .10 (absolute 1e-12 tolerance only for this
comparison). R1a.15 proposes a separate machine-boundary rule for projected
area coverage only: the inclusive decision accepts the computed fraction at
or above `.90 - 8 * math.ulp(.90)` (eight binary64 representable steps,
approximately 8.88e-16 below the threshold). This is a narrow numerical
convention, not a proven error bound or physical uncertainty; pending
independent review before freeze. Raw area and fraction are unchanged and
`area_boundary_adjusted` is true exactly when this convention changes the
area decision. Other comparisons (including count and precision/recall)
are unchanged.
Report size bins [.30,.60), [.60,1.20), >=1.20 mm and contact types using
**each reader's own** nominal ECD/class for that reader's summary. A pair
crossing a size boundary appears once in each applicable reader's group and
explicitly in `cross_size_bin_pairs`; never pool reader groups into independent
pairs. Groups with <10 matched objects return `insufficient-labels`, with
counts/exclusions, and no median. Rare groups do not reject the overall side.
Classified exclusions whose physical size is unresolved are reported by
class rather than assigning a made-up size or contact. Computation remains
nominal; coverage is of declared labels, not physical ground truth.

## J224-04: bind the receipt chain to verified acquisition scope

`qa_integration.derive_scope` replays the independently frozen ledger and
validates exact label/input artifact sets. Context keys are `<session>.<slot>.
<attempt>.<side>` (e.g. `S1.O1.1.0`). Derive both contexts from actual verified
native dimensions, bound evidence and layout, not a submitted context list.
A scope digest commits to every planned slot, including stopped slots, all
attempts, and raw/evidence/layout hashes with disposition. No-file declarations
and undecodable inputs have no masks; a hash-bound refused capture whose
layout cannot be validated must carry empty role arrays and explicit layout
failure. No capture-pass may be marked unavailable. An unavailable layout
still blocks the existing diagnostic audit as before; no partial score rescue.

Separate trust boundary: QA must create and keep the expected QA journal
SHA-256 independently from submitted receipts/labels. QA's fixed
`qa-journal-v1` record contains `ledger_sha256`, `annotation_plan_sha256`,
`codebook_sha256`, `roster`, `anchors` (scope, A, B and final receipt hashes).
The verifier requires both `qa_record` and an independent `expected_qa_sha256`
argument and never derives the expected value from the submission. A new
self-issued package cannot replace an already pinned QA record. If the caller
supplies both an invented record and its hash, no pure hash verifier can
establish custody: the **actual independent QA storage and workflow have not
been implemented or verified**. Codebook hash refers to a QA-held version;
this module checks that commitment, not the codebook's physical file content.
QA must independently freeze actual scope/codebook/dispositions before release,
receive and fix A/B before releasing to the adjudicator, then freeze complete
review decisions and consensus before candidate evaluation. No proof of
chronology, identity, blindness, signatures, or semantic validity is inferred.

`evaluate_qa_b0(..., qa_record=..., expected_qa_sha256=..., synthetic=...)`
verifies the separate QA record, derives the inventory, validates all anchored
reader/final documents and decision logs with the existing phase verifier,
recalculates A/B nominal geometry from raw masks, and checks both sides of
every selected frame. `qa.receipt_chain_consistent`, `qa.selected_coverage_passed`
and `qa.structural_checks_passed` are separate implementation diagnostics.
The last combines chain, selected-frame coverage and completed diagnostic
run; it does NOT indicate completed 12-frame R1, candidate success or reference
admission. All 12 slots remain in the accepted journal even if evaluation fails.
It invokes the existing diagnostic-only evaluator (including on QA failure),
whose consensus is exactly the supplied annotation-plan verified consensus;
only when QA consistency is true is that same consensus also QA-anchored.
Legacy `benchmark` and `admitted_benchmark` stay null, and all independence,
reference admission and R1 flags stay false. The underlying existing audit is
not changed. `verify_dry_run` remains synthetic-only; internal mode handling
can check declared non-synthetic receipt structures without granting admission.

## Development sensitivity before freeze (synthetic only)

Reproduce `python -m development.coverage_sensitivity`. Fixed design: 25 mm
zone, 30 px/mm, 264 separated squares of side 8/12/18 native pixels; append
0/100/200/240 excluded 3-pixel squares. Identical scripted readers, no real
photographs, no inference; analytical area fractions verified. Results in
`development/coverage_sensitivity.synthetic.json`: 1/12 scenarios fails only
area coverage, both readers, at smallest resolved size with 240 fine regions
(88.665%). All other 11 pass these implementation coverage checks. These are
not independent samples or evidence of real-world feasibility. The study
isolates arithmetic and demonstrates sensitivity to excluded fines. It does
not tune the threshold. Prior dense development photographs are unsuitable
for estimating this independent-annotation gate without the new acquisition
and label protocol. Need separately collected or otherwise qualified **non-R1**
development frames and two genuine independent annotations spanning fine and
coarse before freeze; report refusal counts, causes, exclusion sizes when
resolvable and contact/class strata. No extrapolation to physical PSD, and no
threshold change without reapproval before R1. No physical pilot authorized.

## R1a.15 — J224-R4-01 inclusive projected-area boundary

Judge #224 comment 7519132810 on `fdc29413` reproduced false refusal of
analytically exact 90% coverage after rescaling. Regression uses 50 disjoint
12x12 masks (7200 pixels), 799/800/801 disjoint ignored pixels, affine native
projection at 27/29/30/31/33/40/45 px/mm and fixed translations, analytical
area/fraction checks and expected decisions, not a test of the computed
fraction against itself. The 31 px/mm failure was reproduced before editing
production research code; the legacy boundary assertion is strengthened.
Machine convention documented above needs Judge approval, not a relaxation
of the scientific threshold. Values beyond its eight-step band still fail;
actual reported fractions are not rounded or clipped. No change to J224-04,
independence, acquisition audit, physical admission, or v2.0. No new physical
data; development study and independent QA custody still block freeze.
