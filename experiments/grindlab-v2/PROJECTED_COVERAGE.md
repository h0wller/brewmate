# R1a.9 — nominal projected central-zone coverage diagnostics

Research only. Fixed acquisition protocol: #213 comment 7513588837. This
implementation adds accounting, not an amendment to the protocol, a release
criterion change, or a measurement-uncertainty certification.

## Area convention

Each oriented native pixel is its unit cell centered on integer coordinates.
Map its four corners with the same validated planar homography used by the
benchmark. Clip the quadrilateral against the fixed central zone before
summing polygon areas. Guard-only pixels contribute zero, and partial cells
contribute their clipped area. No resampling. Zone denominator is nominal
rectangle area (625 mm² for each 25 × 25 mm zone). Separate reference and
candidate partitions; overlapping masks within a partition are errors.
A 400,000-pixel total partition cap is a provisional resource limit; refusal
is explicit, not selective deletion of small objects. The primitive assumes a
validated homography; it is not a general-purpose arbitrary transform API.

Reference partition: resolved, below-floor, clipped, ambiguous,
unclassified-ignore, noncoffee-chaff. All come from declared annotations
validated and bound by the existing benchmark. Known nominal coffee area K
= resolved + below-floor + clipped. Possible additional coffee area U =
ambiguous + unclassified-ignore. Coverage range [K/Z, (K+U)/Z], conditional on
exhaustive annotation and the nominal mapping. This is classification
sensitivity, not a statistical confidence interval. Chaff is not coffee.
Conservatively treat all U as coffee with uncertain identity and all clipped
area as uncertain: upper uncertain fraction = (U+clipped)/(K+U) if denominator
nonzero. Below-floor coffee remains visible area, not an estimate of unseen
fines. Unknown actual number/mass/volume of missing particles remains null.
A provisional diagnostic gate requires entire coverage range in 3–20%, upper
uncertain fraction <=10%, and >=50 resolved annotated instances. Counts of
clear objects use the prior geometry validation and centroid rule. No perfect
score for an empty denominator. These conditions do not establish
representativeness or independence, and are not a complete optical gate.

B0 partition: resolved proposals, unresolved geometry, excluded definite
foreground, uncertain pixels. Separate definite and possible foreground
fractions and excluded definite fraction. These are candidate diagnostics,
not ground truth. Report area and count independently: never reconstruct a
number-weighted distribution from excluded projected area. No reference mask
is used to filter candidate-only nominal ECDs or direction inputs. The prior
directional result remains diagnostic even when the new reference gate fails;
R1 gate is always false. All thresholds and resource choices need independent
review/freeze before actual R1. A resource failure withholds the frame result
under the existing conservative benchmark error contract.

## Calibration residuals, not uncertainty

Report each independent reference check's nominal length, recomputed projected
length and signed relative residual, and maximum absolute residual. The existing
3% reference-consistency check is not a traceable uncertainty estimate. Actual
expanded uncertainty remains null: reference dimensional uncertainty, anchor
localization repeatability, lens distortion, sample height, focus across the
plane and mask-boundary variation are not quantified. No invented uncertainty
interval, no physical accuracy or PSD claim. The area ranges above account
only for declared ambiguous pixels. Additional calibration/annotation and
physical reference experiments are required before metrological claims.

## Verification

`python -m unittest discover -s tests -p test_coverage.py` — synthetic tests
cover exact partial cell clipping, independently computed projective trapezoid,
invalid geometry, partitions, empty/ambiguous/clipped/censored regions, source
integration, reference-invariant candidate area, and scale residual reporting.
No old photo processing or model inference.
