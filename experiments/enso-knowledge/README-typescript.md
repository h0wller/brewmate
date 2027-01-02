# R0.2 offline TypeScript interpreter — not app integration

The approved R0.2 registry JSON, fixtures JSON, Python validator and Python tests are byte-identical to their source patch. Registry 15 rules/60 valid/9 malformed is the sole canonical knowledge source. `knowledgeCore.ts` interprets that registry, validates the same versioned schema and essential safety gates, and returns a single action with no side effects. Type/interface constraints and gate invariants are not alternate rule definitions. Python is retained as an independent cross-language fixture oracle; adding a knowledge rule means editing the canonical JSON and fixtures once, not maintaining separate TypeScript/Python advice tables.

## Boundary

`src/brewlog/ensoKnowledgePure.ts` provides a typed request/decision interface. This is runtime-capable pure logic but is **unwired**: nothing in the current app imports it. It has no network, storage, app journal, timers, model, embeddings, paid API, training or recipe edits. It accepts decoded plain data only; raw JSON strings, inherited fields, accessors and unexpected parameters (including fake trust fields) fail closed. An eventual raw-text adapter must inspect duplicate keys and numeric fidelity on its original bytes before decoding; current Python parser independently checks duplicates. The TS entry does not parse untrusted text (it rejects the whole string). A separate experiment-only synthetic evaluator accepts **the canonical fixture witness**, never real user data. It is not a trusted actual-journal adapter, is not exported by the application-facing wrapper, and casts/extra arguments cannot convert it to one.

Actual R2 review on the base checks ordered source/child identity, repeat plan/actual evidence, fresh witness and explicit confirmation in `temperatureReview` (which reads local state). It is not pure; we deliberately did not import it, or duplicate its algorithm, into this pure layer. `EnsoActualComparisonProjectionRequirements` is a future contract description: exact numeric millisecond anchors, current R2 witness, same fixed method/goal and explicit same-goal & actual-execution confirmation. It is NOT an accepted input or constructible authority token. A future adapter must establish those facts from current authentic journal/sidecars and current verified review, recheck both ordered anchors and witness, and prove no ambiguity/stale state before activating any projected runtime comparison. No arbitrary boolean/label or synthetic projection is authority. Fixture anchors are strings for parity; future conversion from actual numeric identities must be exact and validated. Separately, measured water provenance and equipment compatibility need actual, validated measured source data; a label/plan/ppm is not measurement. Until those adapters exist, runtime entry **always** abstains from report/optional comparison question on raw 'verified' claims and never emits W05 water offer/variable, even for an otherwise valid synthetic fixture. Educational questions, goal clarification, known restrictions and silence work. Unknown/skip preserved; no durable history or prior-failed-trial memory. No automatic changes are possible through this API.

## Reproduction

```sh
python -B experiments/enso-knowledge/validate.py --json > python-report.json
node --experimental-strip-types experiments/enso-knowledge/runFixtureParity.mjs > ts-report.json
python -c 'import json; assert json.load(open("python-report.json")) == json.load(open("ts-report.json"))'
npm exec -- vitest run src/brewlog/ensoKnowledgePure.test.ts
(cd experiments/enso-knowledge && python -B -m unittest -v test_validator.py)
```

The fixture results are deterministic QA of the curated decision contract, not physical measurements, sensory validation, or evidence of superiority over human tasters. R0.2's 60+9 are unchanged. Twelve corresponding negative contracts (including refusal of raw JSON text at TS boundary, unlike Python's duplicate-key parser) and five runtime boundary controls are separate Vitest tests. Full independent source review, actual evidence adapter, physical and UI acceptance remain separate; no Preview/release approval.
