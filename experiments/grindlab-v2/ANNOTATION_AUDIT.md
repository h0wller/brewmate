# R1a.10 annotation audit (diagnostic, not acceptance)

Related: #223/#224, Acquisition Protocol v2.0 in #213 comment 7513588837.

`src.annotation_audit.audit_annotations` consumes the exact audited ledger,
its frozen evidence index/digest, and the complete source-byte artifacts.
The annotation plan digest includes the ledger digest and the exact per-source
index. The index and inputs must both have exactly every file-bearing attempt,
not only the chosen attempts. For a decodable source the entry is
`{layout_sha256, a, b, consensus}`, where each role holds two annotation digests.
The matching input is `{paper_rects, a, b, consensus}` with two annotation-v1
documents per role. Both sides use the existing source-native guarded zone
boxes, not arbitrary crops. The three declared IDs must be different and
consistent across sides and frames. No real identities should enter Git.

For decodable but optically refused frames the native annotation/instance
agreement remains auditable, but ECD agreement is null and its gate false.
An undecodable source requires explicit null index and input and is reported
as annotation-unavailable. A missing file remains a declared failure; no
invented mask. A decoded frame with an invalid/missing layout blocks the audit
rather than allowing a submitter to omit it. This conservative policy may
require a future predeclared failed-layout annotation procedure. All twelve
primary slots are retained, including stopped slots, and all attempts are
recorded. `file_label_inventory_complete` means only that the recorded
file-bearing attempts have structurally valid labels and none are unavailable
or no-file failures. It does NOT mean all planned acquisitions were completed,
that the labels exhaust the actual coffee, or that R1 passed.

On eligible captures derive nominal geometry for every declared clear object
of all three roles from native masks, validated calibration and finite guard.
A clear object failing resolution/guard is a contract refusal, not a silently
excluded object. Independent A/B matching is the existing mutually-resolvable
one-to-one instance agreement (IoU >= .5), with all exclusions reported.
Compute median of symmetric absolute relative ECD difference
`2*abs(ECD_A-ECD_B)/(ECD_A+ECD_B)` over matched instances. This normalization
is a provisional implementation decision (v2.0 did not specify denominator).
Nominal side agreement requires P/R >= .90 and median <= .10; empty match
sets do not pass. Consensus geometry is validated but never determines the
A/B match set or its ECD differences. No calibration uncertainty is inferred.

`evaluate_audited_b0` first audits all attempts/labels, then constructs the
selected benchmark plan from the exact verified consensus digests. The caller
cannot supply an independent set of selected consensus labels. On audit
failure it withholds benchmark scores. Source bytes, layouts and annotations
are checked again by the existing benchmark. Refused acquisitions cannot
become selected measurements. R1 acceptance is deliberately always false.

Limitations: hashes prove consistency with a supplied frozen expected digest,
not the actual time of commitment or independent authorship, blindness,
exhaustiveness, or a genuine adjudication process. The role IDs and ordering
are declarations. A/B conditional agreement can be high if ambiguities remove
many objects; use existing exclusion counts, not a standalone pass claim.
External independent reviewers, timestamps/freeze receipts, review of nominal
agreement normalization, projected coverage, physical uncertainty, and actual
R1 data remain required. No SAM/MobileSAM/Xiaomi inference and no production
integration. Do not treat this as a calibrated measurement API.

Tests: `python -m unittest discover -s tests -p test_annotation_audit.py -v`.
Local regression completed in four disjoint groups (208+19+22+23); exact 272
IDs checked once each, all successful; see test-results-r1a10.txt. Synthetic
fixtures only; no previous owner photographs processed.

## R1a.11 output contract supersedes R1a.10 reporting behavior

See [J224_REMEDIATION.md](J224_REMEDIATION.md). `evaluate_audited_b0` exposes
only an explicitly diagnostic benchmark, with legacy/admitted benchmark fields
null. A verified acquisition journal survives annotation refusal. The
proposed addendum requires independent review; R1 is still blocked.
