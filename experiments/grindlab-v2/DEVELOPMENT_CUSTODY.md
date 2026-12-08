# R1a.20 — QA-local development phase store

Base R1a.19 `7a590e18a550b5afc7c1ca9b1dabc4d65f1a4b3d`. No changes to existing research files, thresholds, R1, candidate algorithms, production application or dependencies. This is a local, diagnostic development-only workflow, not authorization for physical R1. The six-frame plan remains a proposal until agreed. Real development coverage and independent custody are still outstanding.

## Roles and boundary

The custodian (QA) alone controls the original sources, validated development ledger, source/evidence/layout inventory, role roster and codebook. QA must run the store on a separately controlled account/device/folder; the application does not implement ACLs, signatures, timestamp attestation, a remote server or verified identities. Use a new trusted local folder with a filesystem supporting hard links. Do not copy its contents to A, B, the adjudicator or the candidate. A and B receive only their respective public packages and independently communicated expected public manifest hash. The adjudicator is a distinct person and receives the adjudication packet and A's public images only after both A/B records have been fixed. Do not encode identity or allocation in object IDs or free-text decision reasons. The same image may be visually recognizable; concealment of explicit assignments is not a proof of blinding.

Maintain a separately controlled QA log of the expected task, A, B, reveal and final record SHA-256 values as each phase is completed. This log is *outside* the store, not calculated retrospectively from a received package. Preserve records and document transfer/acknowledgement ordering. The module checks content and required order at its API boundary. It cannot determine whether a person accessed files outside that boundary or whether an independently held digest is genuinely independent. A single operator controlling all accounts cannot establish independent labeling merely by running this module.

## Workflow (Python API, offline)

The existing `development_study.prelabel` must first validate the acquisition and layout inventory. In this example `ledger, evidence_index, ledger_sha, artifacts, layouts, roster, codebook_sha` are the actual independently verified development inputs, not invented or self-issued evidence. `synthetic` must match the study's mode. `artifacts` hold `(original_bytes, evidence)` in QA's private environment. The QA operator records the expected scope hash before A/B labeling. Source, session and fraction IDs are private.

```python
from pathlib import Path
from src import annotation_metrics as am, blind_exchange as bx
from src import development_study as dev, development_custody as dc
from src import manual_label as ml

pre = dev.prelabel(ledger, evidence_index, ledger_sha, artifacts,
                   layouts, roster, codebook_sha, synthetic=synthetic)
scope = pre['scope']
scope_sha = am.digest(scope)  # independently retain before labeling
exchange = bx.prepare_development(ledger, evidence_index, ledger_sha,
    artifacts, layouts, roster, codebook_sha, scope_sha, synthetic=synthetic)
maps = exchange['private']
map_hashes = {r: am.digest(maps[r]) for r in ('a', 'b')}
# Independently retain mapping and public-manifest hashes before delivery.
root = Path('qa-private-new')
task_pin = dc.initialize(root, scope, scope_sha, maps, map_hashes)
# Retain task_pin in separate QA log, then deliver ONLY the public package.
for role in ('a', 'b'):
    ml.write_public_package(Path('reader-' + role),
                            exchange['readers'][role], maps[role]['manifest_sha256'])
```

A/B run the existing editor (`MANUAL_LABEL.md`) independently, supplying the public manifest hash received separately from QA and returning only `blind-submission-v1`. QA reads the separately received submission and commits each individually. The store can be reopened between steps using the task digest from the separate QA log.

```python
# Keep the verified acquisition inputs in QA's private environment. Required
# for each reader commitment (including after reopening the store).
custody = dc.Custody(root, task_pin, acquisition=(ledger, evidence_index,
    ledger_sha, artifacts, layouts))
a_pin = custody.commit_reader('a', ml.read_json('submission-a.json'))
# Retain a_pin in the QA log immediately. Do not reveal A to B or reviewer.
b_pin = custody.commit_reader('b', ml.read_json('submission-b.json'))
# Retain b_pin independently. Retrieve both previously retained pins here.
review_packet, reveal_pin = custody.reveal({'a': a_pin, 'b': b_pin})
# Retain reveal_pin in QA log. Send review_packet and A public images only.
# Communicate am.digest(review_packet) separately for reviewer-side integrity.
ml.save_new('review-packet.json', review_packet)
```

### Mandatory early geometry check (J224-R5-01)

Before either reader record is created, QA replays the original development
ledger, source bytes, evidence and layout, verifies the resulting scope against
the independently held task commitment, and checks each original clear mask
using exactly the final coverage `_measure` path. Missing acquisition input,
changed source/evidence/layout or unresolved clear contours fail before any
reader receipt is written. The `acquisition` tuple is required for
`commit_reader`; reopening solely for reveal/final export needs only the task
pin. Do not send private acquisition inputs to readers.

For `ReaderGeometryError`, give only the corresponding reader `alias`,
`object_id` and `reason`. Do not send source context, the other reader's data,
or allocations. QA-only acquisition integrity errors must be resolved at QA.
The reader may correct their draft and export a new submission file before
commitment; preserve the rejected submission privately. Do not automatically
change the class, shrink masks, round measurements or alter thresholds.
Correctly declared excluded regions remain in their original class. Refused
captures have no measurable geometry in the final report and remain refusals.
A previously committed other reader's record is unchanged; neither their mask
nor the reviewer packet may be disclosed before both valid commitments. The
final evaluator still repeats its original strict geometry check; this early
check is not scientific admission.

Before real development collection, rehearse on the intended workstation
with distinct A, B, reviewer and QA participants and separately controlled
folders and pins. Deliberately submit a 2×2 px clear contour, ensure QA refuses
it without a reader record, check that the other record cannot be overwritten
or disclosed, have the submitting reader correct their draft, then complete
reveal and final report. Confirm Tk, hard-link publication, file transfers and
separate QA retention work on that workstation. The local synthetic Linux
regressions and Xvfb smoke test do not establish this real role separation.

`review_packet` contains `version: blind-adjudication-v1`, the A public manifest digest, and A/B crop-local masks indexed by A aliases. It contains neither scope, original source IDs, allocations, paths, private maps, QA receipts nor reader IDs. The reviewer must compare both outlines, use A's public images and the same manual editor to export consensus (`blind-submission-v1` with A's manifest digest). There is not yet a graphical dual-overlay or decision-log editor; review packet and decisions are JSON. The `decisions` JSON maps every A alias to the list of decision groups from the existing `phase_receipts` contract. Every object and nonempty `@ignore` region for each of A, B and consensus must be included exactly once. `reviewer_id` is the distinct declared consensus pseudonym from QA. `unchanged` requires identical class and runs across the three roles; `reviewed-change` records the affected members and reason. QA must ensure actual review, not merely structural completeness.

```python
final_pin = custody.finalize(reveal_pin, ml.read_json('consensus.json'),
                            ml.read_json('decisions.json'))
# Retain final_pin separately before handing off anything.
candidate = custody.candidate(final_pin)
qa_record, expected_qa_sha = custody.qa_record(final_pin)
# Candidate package and QA record/expected digest travel through separate channels.
report = dev.evaluate(ledger, evidence_index, ledger_sha, artifacts, layouts,
    candidate['documents'], candidate['decisions'], candidate['receipts'],
    qa_record=qa_record, expected_qa_sha256=expected_qa_sha, synthetic=synthetic)
```

Keep `report` and all acquisition/refusal records private. These are descriptive development coverage results, not accuracy of a model or a physical measurement. The evaluation still replays the verified acquisition and exact scope. A/B/final records and all pins are never regenerated from candidate data to rescue a mismatch. A/B may return in either order. If a commitment or inventory is inconsistent, stop, record the reason, preserve all original records; a fresh task requires new explicit pre-label commitments, not silent replacement of an existing task.

## Storage contract and limitations

The store uses the existing bounded JSON reader and exclusive atomic publication (`save_new`, temporary file fsync and local hard link). Each task, reader, reveal, and final record is single-file and cannot be overwritten by the API. It does not guarantee durability after filesystem/power loss, directory fsync, protection against a local privileged writer or malicious filesystem paths, remote multi-user operation, or true append-only access control. Use a separately controlled, backed-up QA folder; retain the independently held expected digests. Reading files outside the API may bypass the phase ordering. The combined document size is limited by the existing 16 MB JSON cap, so large label inventories may fail closed; this has not been tested with real dense labeling. Failed I/O may leave an incomplete task directory; do not silently reuse it. Expected source/QA commitments must be obtained independently, never derived from an untrusted final package. No new cryptographic or authentication claims.

## Actual checks

12 new `unittest` cases: phase order, reopen, no overwrite, missing/cross-role submission, changed/resealed reader record, reveal tampering, missing decision, wrong/changed task or mapping, inconsistent cross-reader crops/aliases, unrelated consensus, final tampering, and a complete six-frame development rehearsal. On six synthetic images with distinct file hashes but cloned geometry (not independent real captures), all 12 planned sides have structurally valid synthetic records and pass coverage (F=6, M=3, C=3). Each side has 50 matched objects. Independence, reference admission and R1 flags remain false; admitted benchmark is null. A/B and consensus labels in the rehearsal are synthetic known masks, not independent human labeling or GUI operation. A single-frame round trip reproduces exact prior development documents, decisions, receipts and final QA journal. No model inference, actual photography, Windows role/access validation or real custody tested. Full regression 397/397 in 14 completed disjoint socket-blocked unittest groups; see committed logs. Previous Tk GUI smoke was not rerun (no change to editor). Independent review and real role-separated QA and development coverage remain prerequisites to freeze.
