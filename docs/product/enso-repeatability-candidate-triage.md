# Repeatability scenario triage · 2027-01-01

16 synthetic prompts supplied by Mistral, grouped by the same four templates across V60, Switch, Moccamaster and espresso. This is a candidate corpus, **NOT RUN**, not 16 physical cups, not 16 independent observations, and not an A/B score. Existing real browser tests are leads to inspect before adding duplicates, not evidence that these exact prompts pass.

| Family | Candidate IDs | Existing route/test clues | Required decision before an executable test |
|---|---|---|---|
| Repeat success despite incomplete failed cup | V60-01, SW-01, MC-01, ES-01 | e2e/v60-offline-repeat.pw.ts; e2e/moccamaster-repeat-lineage.pw.ts; e2e/espresso-journal.pw.ts | For SW/MC/ES the prompt says logged values exist without giving them. Construct explicit synthetic plan vs actual snapshots. Verify the app's real facts before interpreting a plan as a measured value. Preserve historical bytes and don't guess why the failure occurred. |
| Changed context | V60-02, SW-02, MC-02, ES-02 | e2e/moccamaster-actual-water.pw.ts; e2e/moccamaster-water-advice.pw.ts; e2e/espresso-journal.pw.ts (changed profiles and stale tab) | Reuse existing test fixtures; don't double-count protected identity checks. Test the narrow missing combination: strength and aroma are desired while the lot or water or physical grinder changes. Build a new baseline, never transfer old setting as authority. |
| Contradictory evaluations | V60-03, SW-03, MC-03, ES-03 | e2e/espresso-journal.pw.ts includes conflicting saved observations, not the same as free-form conflicting sensory reports | The inputs may describe repeat assessments of one cup or simultaneous bitter/sour dimensions. Distinguish both from conflicting outcomes across cups; do not make TDS mandatory for a taste decision. If UI cannot express both reports, mark not representable rather than seed fake evidence into storage. |
| Temperature of tasting | V60-04, SW-04, MC-04, ES-04 | e2e/enso-cooling-preserve-aroma.pw.ts; e2e/espresso-journal.pw.ts hot/cooled one-cup route | Prompts mix a past hot cup and a current cooled cup: temperature and other changes are confounded. Separate one-cup cooling from a two-cup same-serving-temperature comparison. Guard liked strength; no automatic dilution or recipe change. Do not require measured temperature if only warm/cool is known. |

**Priority:** first prove missing representation or incorrect behavior through the actual UI. Expand the first benchmark's excluded E01–E03 free sensory descriptions, E08 instrument uncertainty, rather than automatically adding new storage schemas or repeating completed identity tests. For future equal-input A/B use only realized, frozen facts; explicit unknown remains different from absence; unmatched prompts excluded before scoring.

## Perplexity source triage

- Already present: Cameron 2020, Smrke 2024, Batali 2020. Do not duplicate.
- Four new sources verified in publisher text or author-accessible manuscript; added as context-only registry claims EC-ESPRESSO-09/10, EC-POUR-01/02. Details and limits are in registry. No rule IDs, recipe authority or numerical recommendations.
- Correction to Waszkiewicz report: pre/post brew X-ray CT exists (Figure 9); the repeated-pressure experiment (Figure 10) did not visualize the internal motion live. Do not equate this with a WDT comparison or infer sensory effects.
- Alberth DOI 10.5281/zenodo.24208059 not independently accessible through current lookup; **HOLD**, not a source in registry. No conclusion that it does not exist.
- Ahmad study contains sensory ratings; they do not prove a mechanistic relation to TDS/EY, a universally preferred recipe, or standalone effect of agitation separated from brew duration.
- E04 conditional preparation experiment is an engineering hypothesis, not a source-established remedy for sharpness. No changes to E04 runtime in this branch.

`repeatability-candidates.json` in experiments is design input only. Scope: no app, workflow, backup or CI edits. Both actual testing and sensory trial are separate work.
