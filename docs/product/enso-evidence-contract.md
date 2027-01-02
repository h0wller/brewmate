# Enso: evidence contract, one decision path

Status: R&D, not a production feature. Reviewed baseline: Draft #537 `741143225e871a66266dbc819d7cd80bf1741ea2`. Exact old decision fixtures are preserved.

## Product contract

The main screen shows the actionable hypothesis or question, not a textbook. The only optional disclosure is a small **Почему так?** button revealing the applicable fact, boundary, and source links. Never require opening this section to start, repeat, compare, save or skip a brew. No knowledge feed, growth dashboard or exhaustive source list on the normal cup screen.

## One structured registry, one decision resolver

`experiments/enso-knowledge/registry.json` is the canonical R&D registry. `sources` holds bibliographic metadata including public source URLs and verification dates; `claims` holds scoped, paraphrased facts (evidence class, source locator, finding, scope, limit, role and linked rule IDs); `rules` holds executable, versioned predicates, action, forbidden claims, required inputs, counter conditions and feedback. A claim is not an executable recipe rule. `context-only` claims cannot change a plan; `guard-only` claims can support an abstention or request for evidence. Neither grants authority. A link from a claim to a product rule documents background evidence and scope, not a claim that the author proposed the product behavior. A numerical adjustment must have a separately accepted method-specific rule, with an explicit one-variable experiment and falsifier. Historical book source locators are kept; do not copy chapters, protected editions or entire external catalogs. Public citations are optional disclosure only.

Version 3 adds 9 source-checked evidence cards without changing the existing 15 action rules. `evidenceForKnowledgeRule` is a read-only projection of the invoked rule; no UI hookup, no implicit action, no network/AI, no saved recipe edits. TS and Python validators reject missing source links, unreviewed rule IDs, missing scope or limits, unsafe source URL, duplicate IDs and attempts to grant automatic action authority. The old 60 valid and 9 malformed fixtures remain both-language parity tests. Scientific independent review and actual application acceptance are distinct steps.

## Facts that feed decisions

- Lot identity: user-confirmed species/variety (label literal or known alias, not inference), producer/location/elevation/soil/shade/harvest/process only when sourced; roast, roast date/storage and roaster-reported descriptors separate from observed taste. The 149 CoffeeJSON names are identity vocabulary, not 149 scientific rules. Expand WCR cards selectively after source/licence review, not wholesale copied descriptions.
- Equipment/water: model, available controls, calibrated own grinder, actual vs planned water, chemical measurements/units vs TDS or a named profile; unknown remains unknown. OEM restrictions have priority over taste hypotheses.
- Actual cup: distinguish recipe snapshot, operator confirmations, timer/phase, instruments, calculated EY, and unknown. Never infer measured brew mass from water input, sensor flow from timer, extraction cause from EY, or roast color from an unverified photo.
- Explicit preference: current goal and attributes the user wants preserved; not a score, general preference or coffee-label notes. Compare only exact cup anchors, a single change and trusted comparable actual context. Unknown and skip remain distinct.
- Personal outcome: single saved result scoped to exact method/lot/equipment/water/goal and verified pair. Conflicting several comparable outcomes lead to an offered control, not majority vote. No cross-lot or cross-goal automatic transfer.

## Resolver transition (next bounded product work)

`CupDecision` and `Companion` must not maintain competing next-cup algorithms. First remove the old generic extraction advice path for cases without explicit intent or actual brew evidence; route to the same current journal decision with exact context. Then extract the existing fact-aware proposal and goal-comparison gates to a single resolver, incrementally migrating each of the 6 goals × V60/Switch/Moccamaster with browser RED/GREEN tests. Add a dedicated espresso method with actual dose, beverage output, pressure/equipment, time, taste warm/cool and measurement provenance. Do not silently apply filter advice to espresso. Every proposed numeric value uses a trusted equipment-compatible starting plan, safe one-variable boundary, and explicit apply action. `why` exposes evidence IDs from the resolver, never independently generates rationale or extra recipe changes. Existing saved recipes are immutable unless the user actively creates a trial.

## Acceptance, not a promise of perfect taste

Minimum: 30–40 reviewed rules/cards with scoped evidence and 60–80 explicit fixtures, plus actual browser control paths and no-write checks. Prioritize user cases: 19–22 ppm water with unknown GH/KH; 3 min plan / 13 min timer vs forgotten stop; 15.5 g espresso with actual 36.2 g, 26 s and TDS 8.97%; same lot Rwanda Kivu with age 2 months and own Drogheria 6.1. A hypothesis is falsified by an equal or worse matched outcome; measurement or a variety alone is not proof of cause. Written blind benchmark on at least 30 real anonymized matched inputs against a generic LLM (same budget, two independent judges, severe veto) and separate real tasting series. No claim of superiority before these tests.
