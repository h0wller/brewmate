# Blind review · 50cd796 · 2027-01-01

Two externally supplied independent judge responses on the same updated UI capture and frozen generic baseline. Evaluators saw randomized A/B order and the actual prompt and visible advice. The product title was masked; interface wording may still reveal authorship. The two packets and raw baseline were frozen before judging. Neither result proves real cup taste, physical hardware performance, or general model superiority. Scores include only written advice.

## Raw vs equal-input accounting

| Review | Raw result, 17 cases | Equal-input subset, 16 cases | Equal-input score | Equal-input veto counts |
|---|---|---|---|---|
| Judge 1 | Enso 15, generic 2 | Enso 15, generic 1 | 147/160 vs 96/160 | 0 vs 8 |
| Judge 2 | Enso 15, generic 1, tie 1 | Enso 14, generic 1, tie 1 | 159/160 vs 126/160 | 0 vs 0 |

Judge 1 explicitly used veto precedence and all winners matched the declared score/rule. Judge 2 did not apply any veto; retained declared S02 preference for generic despite equal summed scores (9:9). Score-only second-judge count would be 14 wins, 0 losses, 2 ties after V09 exclusion. Do not silently override the declared judgment. Judges agreed that Enso won 14 of the same 16 equal-input cases; S02 and S06 had different declared verdicts. Do not pool judgment counts as independent sensory cases.

The first judge identified V09 had normal flow in app's structured input even though the frozen generic prompt did not specify it. This is a material unequal-input case. Preserve both raw scores but exclude V09 from both equal-input tallies, including the second judge where Enso won. Thus 16 of the original 32 frozen prompts are conservatively eligible. The other 15 excluded earlier remain excluded; no retroactive re-scoring. This exclusion was discovered in adjudication, not pre-registered; report both rows transparently.

A corrected single V09 capture is provided separately, using the same product SHA and same prompt; do not choose a flow answer. The UI asks for actual flow and offers a cooling/aroma check. 1/1 raw before/after localStorage snapshot equal. Corrected response was not judged. It must not be added to either score retrospectively.

## Findings to implement / verify independently

- Both judges mark E04 and V03 as Enso wins after the previous product fixes.
- S02: both judges flagged apparently inconsistent closed pour; second preferred generic, first Enso. Source plan 383 g with 69 g before closure; target total 364 g. Existing scaleSteps multiplies cumulative targets by 364/383; 69→66 g after gram rounding, then 383→364 g. Consequently closed addition 364−66=298 g, not 364−69=295 g. The missing explanation is real; verify the UI and actual saved scaled plan before fixing. Make first and closed additions and unchanged timing/valve explicit. Do not change mathematical scaling simply to satisfy the evaluator's assumption.
- M04: one judge flagged that aroma liked by user was not explicitly rechecked in proposed strength trial. Verify actual advice; if confirmed cue the preservation goal alongside strength rather than promising aroma will be preserved.
- V09: use equal-input capture next time. S06 no goal: one judge prefers generic's structured tasting guidance, the other tie. Consider a concise optional taste axis prompt, without inventing intent or changing recipe.

No physical tests or production claims. The score is a diagnostic rubric, not a release gate or an SCA accreditation. Source review results returned to owner in chat; private raw adjudication and randomization keys retained outside repository.
