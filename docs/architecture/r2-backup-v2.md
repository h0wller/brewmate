# R2 backup file v2 (isolated candidate)
 
Owner-approved scope: backup file envelope only. Do not equate this with a new sync or local storage schema.

- Ordinary backups without extraction observations or raw extraction recovery remain the existing flat v1 file.
- A backup containing observations uses exactly three outer JSON members: `app: "brewmate"`, `version: 2`, and `payload`. The latter contains the complete existing v1 backup, including all ordinary collections and the immutable extraction records, with opaque nested measurement data unchanged.
- Do not mirror any collections, tombstones, profile or preview records at the root. Actual old clients ignore a flat file's app/version markers and can falsely accept a partial copy. Tested old clients reject the nested-only format as containing no recognized BrewMate data.
- The compatible reader unwraps only the supported complete structure, validates the outer extraction record contract, and then runs the existing import preflight and merge. Historical flat v1 files (including previous R2 preview files) remain readable subject to the target's existing admission checks. Unsupported, mixed or malformed v2 files refuse before writing, with instructions to keep the original file.
- v2 admission also refuses any ordinary collection row that the existing sanitizer would drop (including retention caps); compare row counts, not normalized field equality. This preserves existing field migrations and the legacy flat v1 reader. It is not a new domain validator or a guarantee against pre-existing merge conflicts.
- Raw standalone recovery downloads remain byte-exact. A memory copy containing unresolved raw extraction recovery is nested and deliberately cannot be imported as a normal complete backup. Keep it as recovery evidence.
- The wrapper is not a cryptographic integrity proof. Raw JSON member ambiguity, live sync, stale old clients, transaction semantics and the protected protocol are separate existing gates. This change does not claim coverage of every historical client.

This QA tree is based on the frozen R2 integration source, not the current production base. Port the file boundary and strengthened assertions into the eventual reconciled candidate, preserving current-main collision guard (#232), new UI, current regression suite, and independent review. Never merge the QA-only workflow or branch configuration into production.

Portability overlay on historical D4 QA: existing bean/session record admission, #232 collision guard, committed grinder snapshot and standalone raw grinder recovery remain intact. This is not the current-main integration candidate.
