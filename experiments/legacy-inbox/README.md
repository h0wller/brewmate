# BrewMate #146 — synthetic legacy inbox / quarantine model

**R&D only. STOP actual migration/cutover.** No AppData, IDB, localStorage,
journal mutations, sync, import, cloud, UI, secrets or production wiring.
The pure model consumes caller-provided synthetic raw snapshots and returns a
new, immutable evidence state. It does not collect storage, provide a fence,
or perform recovery. This is an independent implementation from the supplied
Mistral F01–F15 semantic matrix, not a reconstruction of another agent's files.

## Source boundary

Current main read at 784a796e025c67425c6c3b7ef30d32ed77366b8a, #146 and
experiments/pilot-146/README.md. The closed 12-key set in inbox.mjs is the
11 DATA_KEYS of src/storage.ts, with exact constants from src/grind/store.ts,
src/grinders/profile.ts, src/beans/dialInProfile.ts, src/water/profiles.ts and
src/water/bottles.ts, plus EXTRACTION_RECORDS_KEY from
src/extraction/storedHistoryReader.ts. It is not a full inventory or approved
migration allowlist. Reuses the existing experimental raw-fidelity.mjs pure
scanner (Git blob ba2cbe377771850ff30245f3e012c1d46bb6f42d, verified).
No new dependency.

Plain or null-prototype snapshot objects with closed allowlisted **own,
enumerable data properties** only. Accessors, hidden allowed fields and nonraw
values fail closed; inherited/custom-prototype and Proxy inputs rejected
before access. The model iterates the allowlist, not the input's keys: excluded
syncConfig, brewmate.sync.v1, brewmate.ai.v1, or any other unapproved key value
is never read, hashed, retained or exported. This is key-based exclusion, not
secret detection in arbitrary allowed raw strings; never use real/private raw
inputs. The issued state has an immutable private brand, no mutable global
registry, and is not an import format: forged or JSON-reconstructed authority
objects cannot be passed to observe.

## Contract

- createInbox(authorityRaw, optional expectedDomains) records authority raw,
  default scope is the authority's observed allowed domains. Initial status
  UNOBSERVED. observe(state, legacyRaw) preserves **authority unchanged**.
- Every distinct observed raw (per-domain string or null) retained once in
  versions before any parse. Exact raw equality, not digest equality, dedups.
  SHA-256 uses domain prefix plus explicit null/string marker, string UTF-16LE
  code units (incl lone surrogates, no UTF-8 replacement); null, raw "null",
  empty and missing field are distinct. Snapshots refer to raw version indices,
  include evidence hash and invalid-domain metadata. Repeated input gets
  independent isRepeat and observation record (ABA preserved).
- Per-observation observedStatus is SAME_OBSERVED, DIVERGED, CONFLICT or
  QUARANTINED (UNOBSERVED when no supplied raw). State status is sticky,
  increasingly conservative; repeat or later agreement never clears conflict
  or quarantine. Per-observation disposition is quarantine for divergent,
  conflicting or unreadable evidence; otherwise evidence-only. autoApply is
  always false. No mutation authorization and no resolve action.
- Minimal synthetic log/extraction projections only, not a validated production
  schema. Unknown future shape/provenance, invalid or lossy raw, duplicate or
  ambiguous IDs, missing domain witness, unreviewed other domain, orphan or
  anchor-mismatched extraction, contradictory live row and marker quarantine.
  Never attach, prune, invent, delete or resurrect; null/empty/absence not a
  deletion. Same ID plus competing row evidence is conflict regardless of
  timestamp; no LWW, no max timestamp causality. Object-member reordering alone
  is raw divergence (exact bytes retained), not competing row evidence; array
  order and changed values remain semantic differences. Unknown-schema
  quarantine remains unchanged. Exact confirmed same marker
  is SAME_OBSERVED only.
- Valid observed marker-map entries accumulate each distinct (id, timestamp)
  fact with source raw version indices and hashes, including opposing values.
  A marker is evidence, not typed/shared namespace ownership, causality,
  or new permission to delete. Authority markers remain separate in authority.
- Every distinct **observed** version is retained; no claim about unseen L2
  between equal L1 observations. completeness is always observed-only.
  Caller-supplied multi-key data are not an atomic storage snapshot even when
  all scoped keys are present. No cross-storage or cross-tab fence.

## Mistral matrix, independently executable

| Fixture | Expected evidence |
| --- | --- |
| F01 | Same raw log, SAME_OBSERVED |
| F02 | Stale repeat retains authority and old raw, CONFLICT sticky; repeat independent |
| F03 | Different notes, same timestamp, CONFLICT both directions |
| F04 | Opaque v99 provenance preserved, QUARANTINED |
| F05 | Orphan measurement with parent tombstone, retain sidecar; no attach/prune |
| F06 | Explicit null vs authority cup DIVERGED, never deletion |
| F07 | Identical deleted map + empty logs SAME_OBSERVED; evidence-only |
| F08 | Legacy live cup @300 vs authority marker @200 CONFLICT, no resurrection |
| F09 | Cohabiting live cup and marker QUARANTINED; both raw retained |
| F10 | Empty logs/map vs authority cup DIVERGED; no inferred deletion |
| F11 | Repeated L1, possible unseen L2, completeness observed-only |
| F12 | L1/L2/L1 exact versions retained once; repeat metadata and sticky conflict |
| F13 | New legacy cup DIVERGED / quarantine evidence only, no auto import |
| F14 | Unknown/invalid grinder raw retained, null separate |
| F15 | Sync/AI config excluded before access and hashing |

Extra tests cover partial observation vs null, UTF-16 lone surrogates and
null vs string "null", duplicate/lossy raw, ambiguous shared IDs, anchor
collision, all observed tombstone values and source hashes, permutations
(24 orders) and repeat, prior-marker vs later live ambiguity both directions,
accessor/nonraw, allowlist, non-enumerable/prototype/Proxy/forged input,
forced identical digest positive probe, sticky quarantine after repeat.
No production storage, real old build, actual temporal gap experiment,
physical device, server/remote version fence, durable retention/quota/eviction,
or reader/export-capable rollback tested.

## Run

From repository root, exact main with this directory added and existing
experiments/pilot-146/raw-fidelity.mjs:
- node --test experiments/legacy-inbox/inbox.test-node.mjs
- MUTATION_EVIDENCE=/tmp/legacy-inbox-mutations.json node experiments/legacy-inbox/mutations.mjs
- node --check experiments/legacy-inbox/inbox.mjs
- node --check experiments/legacy-inbox/inbox.test-node.mjs
- node --check experiments/legacy-inbox/mutations.mjs

Mutation runner creates disposable copies only, each deliberately removed
guard must cause a targeted semantic test failure (8/8); positive forced hash
collision still retains both exact raw/snapshots. Test-only evidence from
Node v24.24.0: 27/27 passed (15 named F01–F15 and 12 extra), no skips;
8/8 mutation negatives caught, 1 collision positive passed; syntax and targeted
oxlint successful. Narrow model deliberately not optimized for unlimited
history; retaining raw snapshots consumes memory, record lookup scans history.
No retention limits or durable storage policy implied; future design must
address resource bounds without silently dropping evidence.

Repository Draft preserves the pure experiment, no main changes or deploy. Standalone Node filename intentionally uses inbox.test-node.mjs to avoid Vitest collection. Next: independent review of contract and failure paths, not real cutover.

Independent coordinator applied the original patch on exact main tree 8072fe6, preserved model semantics (trimmed trailing blank lines), renamed the Node test and its references to avoid root Vitest discovery, and reran the semantic/mutation tests.
