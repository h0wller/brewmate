# Espresso R8 — temporary grind comparison of two recorded cups

This is a transient manual comparison of two already recorded espresso shots
where the user changed only the recorded grind setting. It writes nothing:
no journal version, no goal observation, no outcome, no backup format and no
recipe. The existing V4 `onlyOutputChanged` schema and the R5–R7 goal repeat
flow stay unchanged; a grind pair must never be stored as an output-only pair.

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

## Not enabled: future persistence contract

Long-term memory for a grind pair would need a separate explicit journal/wire
contract (changed variable = grind setting, anchors of both immutable cups,
confirmation, chosen goal/preservation/verdict, and validation against exact
context differences) plus backup compatibility. This is not part of R8 and
must not be added to V4 or the current backup versions without a separate
decision. STOP before enabling any grind observation persistence.
