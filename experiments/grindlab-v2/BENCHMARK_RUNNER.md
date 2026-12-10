# R1a.8 source-bound B0 benchmark diagnostic

Research only, #223 / Draft #224, based on frozen protocol v2.0 in #213
comment 7513588837. No physical PSD inference, acceptance certificate, model
comparison or release authorization. No existing source changed.

## Contracts

`evaluate_capture(raw, source_sha256, evidence, evidence_sha256, paper_rects,
layout_sha256, annotations, annotation_hashes, synthetic=False)` requires
exact original immutable JPEG bytes (PNG only in synthetic mode), separately
frozen source/evidence/layout hashes and exactly two independently frozen
adjudicated annotation-v1 documents in left/right order. The annotation context
must match the derived guarded zone bounding box, native dimensions, side and
source/evidence/layout digests. The caller cannot supply a different crop,
predicted masks, profiles or ECDs. These hashes are consistency checks, not
proof of independent labeling or authenticated provenance.

Reuses capture inspection, the existing layout/guard, native grayscale
profiles re-extracted from the exact bytes, B0 and the overlap coordinator.
Truth clear masks must be resolved by footprint.measure, within the finite
1.5mm guard and have an in-zone projected centroid. A contradictory clear
sub-floor/unresolved reference is an integrity refusal, not silently deleted.
Truth coordinates are converted from crop-local to source-native. B0 mask
coordinates are checked and converted in the reverse direction, then encoded
in canonical RLE for the existing annotation scorer. ECD/Feret/area from the
projective cell geometry are nominal projected visible footprints, not true
particle sizes. Native B0 classification 'isolated' is only a candidate
assumption, not verified by a human or reference. Predictions unresolved in
geometry remain in segmentation scores, but their ECD is null and they are
excluded from candidate-only median inputs. Truth never filters predicted
masks or those inputs. A sub-.30mm result even within previous numerical
floor tolerance is conservatively refused before session arithmetic.

Report includes per-side one-to-one instance/foreground/boundary metrics,
nominal ECD errors and size/contact strata, geometry/refusals per mask,
B0 native pixel occupancy/exclusion reasons. Scoring uses the fixed guarded
crop, with centroid-based instance inclusion, not a projected area-weighted
central-zone coverage calculation. Complete crop must be annotated, with
excluded/uncertain labels explicitly present. Outside-zone candidate
components already rejected by B0 are not counted as candidates. Report
is diagnostic; cannot certify full-zone censoring, calibration uncertainty,
annotation independence or optical/labeling gate. A valid zero-candidate
frame still reports missed truth; a failed B0 run is incomparable. Malformed
reference/crop/digests withhold both sides; no successful partial score.

`benchmark_plan_digest(ledger_digest,index)` freezes the source-keyed mapping
of selected layout/annotation digests with the original ledger plan digest.
`evaluate_selected(ledger,evidence_index,ledger_digest,artifacts,index,
expected_digest,inputs,synthetic=False)` replays all file-bearing acquisitions
through binding.audit. `index` and `inputs` must be exactly the selected SHA
set (no dropped frame, extra capture or discarded retry). Index values have
`layout_sha256` and `annotation_sha256` (two hashes); input values have
`paper_rects` and `annotations` (two docs). On a selected frame integrity
failure no frame or directional result is published. Ordinary method refusal
is incomparable, every primary slot retained. The candidate-only resolved
ECD arrays feed session_metrics, count>=50/side; all 12 slots remain visible.
The returned directional arithmetic is **not** R1 acceptance. Both public
runner functions always set `r1_gate_passed=False`. Rejected captures are
accounted for in the acquisition audit, but not independently annotated or
scored here. Need complete independent annotation/adjudication evidence,
central-zone projected censoring/uncertainty, candidate config freeze and
real physical validation before advancing. Manual fiducial coordinates and
paper locations are still required; no HEIC or neural model runner yet.

## Checks

`python -m unittest discover -s tests -v`. RED log red-benchmark.txt shows
missing module, then 19 targeted tests; full run test-results-r1a8.txt.
Synthetic source/native coordinate fixture, exact 144/900 mm² rectangle,
zero prediction/annotation disagreement case, empty reference, missed
truth, hash/metadata/layout mismatches, subfloor reference, reference-change
invariance of B0 output, incomplete/empty selected ledger, wrong byte hash
and retry/annotation plan tampering. No physical R1 data or model weights
used. No new dependencies. Candidate configurations remain provisional.
