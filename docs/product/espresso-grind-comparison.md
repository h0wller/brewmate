# Espresso R9-B — manual grind comparison and optional repeat

Compare two recorded espresso shots where only the grind setting changed.
The comparison stays temporary until explicit save. The existing V4
`onlyOutputChanged` schema and the R5–R7 goal repeat flow stay unchanged.
Never store a grind pair as an output-only pair.

Eligibility is strict: both shots must precede in time, have complete and
identified context, the same lot/roast date, water snapshot, physical grinder
profile, machine, basket, temperature, pressure and dose, and the same actual
beverage mass. Time and TDS are measured outcome facts, not changed brew
parameters, so they may differ and are displayed as recorded values. Only the
recorded grind setting value may differ; the same numeric value in another
spelling or dial notation is still the same setting. Missing or unknown
settings, unchanged settings, changed output together with grind, or any other
changed condition block the single-parameter claim.

The panel shows the factual setting and measured differences without deriving
microns, causality or a numeric plan. The user explicitly chooses a goal,
what quality to preserve, confirms identical preparation, and reports
better / same / worse / unknown for the goal plus preservation. Without that
confirmation, or when conditions cannot be confirmed, the text stays
descriptive and gives no recommendation. `unknown` never equals `same`.
Nothing is auto-saved or turned into a recipe.

## R9-A compatibility reader (checkpoint only)

R9-A reads and exposes explicitly recorded historical grind observations. It
does not create a grind observation, learn advice, auto-save, repeat from this
memory, or change a recipe. The R8 comparison remains transient.

- Inner espresso journal V5 is strictly `{version:5, shots, outcomes,
  goalObservations, grindObservations}`; the grind array is nonempty. Every
  observation has its own V1 `changed: "grind"` discriminant, exact two-shot
  anchor, confirmed preparation/tasting, goal, preservation choice, verdict
  (including unknown), and separate preservation result. `onlyOutputChanged`
  belongs exclusively to the older V4 outcome type. A semantically identical
  spelling or dial value is not a grind trial. The durable V5 reader also
  requires an identified physical grinder through the existing profile rule;
  an unknown catalogue ID or the default model label cannot establish it.
- Outer measurement backups V7/V8 alone transport an inner V5 journal. V7
  wraps an existing V1–V4 core wire (including filter-only ledger V4); V8
  contains the same V1–V3 core and an independently validated shot-linked
  ledger. V5/V6 outer envelopes must reject an inner V5 journal. These outer
  numbers are independent of temperature-outcome versions V7/V8.
- V1–V4 journals and outer V1–V6 exports/imports retain their original format
  and validation. Read or no-op retry never upgrades bytes. Exact duplicate
  observations are idempotent on merge; conflicts and changed shot identities
  fail before writes. Other shot writes retain an already-imported V5 journal.
- Read-only journal history shows the two actual recorded settings, goal,
  verdict and preserved quality. No evidence is promoted to a new recipe or
  personal learning. Read-only MCP accepts the new envelopes but exposes only
  the existing filter projection.
- R9-A (9659ba2a47b5bcb08f7ae7fc1b5992dd8ff271cd) is the rollback floor.
  A pre-R9 client rejects the new envelopes before changing existing bytes;
  do not roll writer-enabled deployments back below the accepted floor.

## R9-B writer and repeat (checkpoint only)

Both comparison and save require the same physical profile with a personal
name. Matching catalogue labels alone are insufficient. Explicit save can
record any verdict, including an unknown result. Skipping writes nothing.

Only a better result with the protected quality preserved or explicitly
none can support a repeat. A conflicting target, loss, uncertainty or
non-improvement in the same context, goal, protected quality and equivalent
baseline setting blocks that repeat. Check live profiles before opening the
confirmation and recheck the journal and profiles before applying the plan.
A mismatch calls for a control shot. The user must confirm the conditions
and explicitly take the tested setting into a plan. New measurements remain
empty until entered.
