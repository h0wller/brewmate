# R1a.7: native tile annotations and diagnostic metrics

Research only. Implements parts of frozen #213 protocol v2.0 (comment
7513588837) under #223/#224. It does not amend the acquisition protocol,
certify physical PSD, or authorize R1/R2. No owner photos or weights used.

## Data contract

`annotation_metrics.py` consumes explicitly predeclared tile context containing
source/evidence/layout SHA-256, native image size [width,height], exclusive
native crop box [left,top,right,bottom], and side 0/1. All masks use row-major
**tile-local** integer pixel indices; no implicit image resizing or global-to-local
conversion. Freeze context, both annotation digests and prediction digest
independently. Canonical JSON digest checks detect changes, not author identity.
A complete source/ledger/annotation/candidate binding runner is still required.

Annotation v1: `version`, `context`, `annotator_id` (pseudonymous), `exhaustive`
(true declaration), `objects` (list of `id`, `class`, `runs`), `ignore_runs`.
Predictions v1: `version`, `context`, `objects` (list of `id`, `runs`).
Runs are maximal sorted disjoint [start,length] pairs over the flattened grid.
Clear instances (`isolated`, `touching-clear`) must be eight-connected, disjoint,
not touch tile boundary, and not overlap explicitly ignored pixels. Excluded
classes: `ambiguous`, `below-floor`, `clipped` enter ignore; `noncoffee-chaff`
is known noncoffee and remains a potential false positive. All annotation masks
must be disjoint; explicit ignore describes uncertain pixels separate from object
masks. Remaining pixels are declared known background. Independent annotators
must actually review the entire tile: `exhaustive` is not proof of completeness.
Duplicate IDs, malformed RLE, bounds, mismatched source/crop/digests, oversized
input fail, not a valid partial score. Tile limit inherited from metrics.py
(1,048,576 pixels, 512 objects, 4x pixel membership); JSON cap 16 MB is provisional.

## Metrics

`score_candidate` uses existing exact one-to-one matcher (IoU >= .5), reports
pixel foreground P/R/IoU, instance TP/FP/FN, exclusion counts by class, and raw
merge/split **candidates** (positive nonignored overlap with more than one
reference/prediction; not verified physical merges/splits). Existing >50% ignore
policy retained. Known chaff is negative; sub-floor regions are ignored for
resolved-instance evaluation, not asserted to be background. Boundary metric is
instance-aware: four-neighbour inner boundary points, Euclidean tolerance two
native pixels. Only paired instances match boundaries; unmatched predictions and
truth contribute to denominators. Two-pixel halo around ignore and the crop edge
is excluded to avoid scoring artificial cut edges. Reports point denominators and
matched counts; undefined ratios remain null. No physical boundary length claim.
This operationalization requires review before candidate config freeze.

`agreement` compares two differently identified annotators before adjudication.
Union of ignore masks and entire clear objects intersecting that union (including
transitive intersections) is excluded from the mutually resolvable comparison.
Both exclusion counts are reported. This conservative policy can inflate
conditional agreement, so full `agreement_gate_passed` is deliberately false
until calibrated ECD agreement, independent coverage and real second annotator
are verified. `instance_gate_passed` is only the conditional P/R >= .9 arithmetic.
Third-reviewer adjudication is not implemented. Different IDs do not prove
independence or blinding.

`size_errors` accepts matched IDs and upstream nominal ECDs in mm (no geometry
computed here). Truth must be >=.30 mm, prediction may be null for unresolved.
One-to-one matches validated, unresolved count reported; median signed and
absolute relative errors over numeric matches, reference-denominator counts,
strata [.30,.60), [.60,1.20), >=1.20 mm and contact types. No claims per stratum
from small n, no optical pass computed, no physical accuracy claim. Caller must
bind nominal values to measured native masks, original image and scale; this
arithmetic primitive does not do that. Full R1 still blocked.

## Verification

RED logs `red-annotation-metrics.txt` (missing module) and
`red-annotation-connected.txt` (disconnected clear object reproduced).
28 focused tests, including wrong source/crop/hash, duplicate/overlap, ignored
objects, known chaff FP, compact merges, splits, boundary tolerance/ignore halo,
unmatched denominator, annotation identity, unresolved ECD and size strata.
Full local unittest 213/213 (see test-results-r1a7.txt). No test input taken
from the physical holdout or owner photos. No new dependencies. Full app CI
separate. Next: source-bound mask conversion, calibrated nominal ECD assembly,
independent annotation and full-zone censoring, candidate/config freeze.
