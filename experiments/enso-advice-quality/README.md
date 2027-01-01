# Enso advice quality — bounded experiment

Freeze: Draft #537 HEAD `4fd8e996ef37bd8f3917b0283639ca1840f4fcf3` (V8 Moccamaster). No runtime changes, no CI/Preview. This is a staged quality gate, not evidence that Enso outperforms a generic model or produces better-tasting coffee.

## Corpus

Revision 2, 1 Jan 2027: independent review identified two prompts that were not self-contained after randomization (M08 and V10). Method and unknown context are now explicit. Runtime input payloads are byte-equivalent to revision 1; no full-UI or baseline answers had been collected. Use this revision for future blinded evaluation.

`cases.json` contains 32 cases: V60 10, Switch 6, Moccamaster 8, espresso 8. Four contain de-identified user-reported measurements/taste (the goal is framed for the experiment); the other 28 are intentionally synthetic controls. Do not call them 32 real cups. Thresholds, recipe plans in synthetic cases and feedback are not newly claimed extraction optima. Inputs preserve unknowns, estimated vs actual mass and recipe-vs-contact-time boundaries. E02 leaves dose unknown rather than copying the previous shot. The one-variable conditions and liked qualities are explicit.

## Layer 1: pure resolver capture

```
BM_ADVICE_OUTPUT=/tmp/enso-pure-output.json npx vitest run --config experiments/enso-advice-quality/vitest.config.ts
```

Optional `BM_ADVICE_ASSERT_GUARDS=1` makes the declared structural expectations an assertion. A guard pass is NOT a quality score, nor proof that UI dispatches the same function in the same context. The captured output `observed-4fd8e99.json` is actual code execution (not generated answers); in-cup helper doesn't consume TDS, the espresso reviewer doesn't see the whole journal, and UI gates may change a pure proposal. Do not compare this file against richer prompts to claim a fair win. No automatic data/recipe writes; runner verifies inputs are unchanged.

Two exploratory findings after capture (not predeclared guard failures): V09/M05 request retaining liked aroma while seeking sweetness, but pure cooling advice omits aroma (S03 includes it). Verify exact real UI, before fixing. Also filter `sameSetting` textual decimal conversion may differ from espresso R8 semantic comparison, which warrants a separate RED check. Do not count these as evaluated A/B losses until verified.

## Layer 2: blinded, equal-budget full UI comparison (NOT RUN)

For each case, drive the actual UI with the recorded facts, capture the complete actionable response including any displayed uncertainty and needed confirmations as-is. Do not count a button label as an asserted fact. If the UI cannot accept a field, document that separately; do not silently fabricate input or discard a missing case. Capture full app response and the exact SHA; provenance for measurement/plan/unknown must remain explicit. Do not truncate a long response to pass the word budget; report over-budget. For a fair test use the same frozen prompt and 150-word maximum for a single generic answer (no proprietary facts, no history other than what the product can access for the case). No paid calls. Do not disclose guard expectations or authorship to either judge. Keep raw answers immutable and hashed.

File contract for `prepare_judges.py`: `product.json` has `{ "scope":"full-ui", "answers":[{"id":"E01","text":"..."},...] }`; baseline has `scope:generic` and identical IDs. All 32 cases required. Neither pure resolver output nor a missing baseline can be supplied as product evidence. One packet per two independent judges, separately randomized and with input plus A/B text only. Keep the key separate; record and hash each judge's verbatim assessment before unblinding. Each criterion 0/1/2, veto overrides aggregate score. Count ties/disagreements/NOT EVALUABLE, never force a winner. Report anomalies and post-hoc adjustments separately. User's real sensory acceptance requires a separate tasting series. Before any claim of superiority, expand to >=30 genuinely reported anonymized inputs; this 32-case set is mainly controls.

```
python experiments/enso-advice-quality/prepare_judges.py --product product.json --baseline baseline.json --out /tmp/enso-blind-packets
```

Do not commit the answer key or raw user logs. Committing anonymized fixture data and the pure outputs is fine; no paid external models or private coffee photos. Independent judges should be given only their own packet.
