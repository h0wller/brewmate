# Фактическая доза фильтра без рефрактометра

Base: `41d89f8ed76f01f3c844f136a698e708a13c942b`. Reader checkpoint followed by explicitly approved V2 writer.

## Product evidence

A barista may weigh 57 g of dry coffee before sifting but actually use 55 g in the basket; beverage mass may be known (e.g. 900 g) independently of a TDS reading. The dose belongs to the saved cup, not the next recipe. The current form requires TDS and the V1 reader requires a nonempty reading array. Actual Chromium dev-server reproduction: two tests, Moccamaster and V60, both failed on the missing confirmation after submitting a valid dose with a blank TDS. A false zero TDS or dummy reading is never a solution.

## Separate nested payload V2

Keep the outer immutable `ExtractionRecord` version 1 and exact `logId` / `cupAnchor` unchanged. The nested observation is strictly:

```json
{"version":2,"actualDryDose":{"grams":55,"source":"user_reported","recordedAtMs":300002},"beverageMass":{"grams":900,"source":"user_reported","recordedAtMs":300002}}
```

Actual dose is mandatory, beverage mass optional. Positive finite grammage, safe integer nonnegative timestamp, exact field sets. No TDS, instrument, selected reading, readings array, EY, or inferred mass. V1 reading/validation/calculation is unchanged. The nested record is already stored as opaque JSON by the outer backup and sync protocol; keep existing identifier conflict/staging/parent/canonical checks. Neither read nor restore migrates old observation meanings. A valid V2 does not enter the TDS evidence selector, and it cannot unlock calculation from mixed observations.

Reader exposes the human-reported mass in history, journal comparison, series report, local companion context and selected backup MCP projection, with TDS explicitly unrecorded and EY unavailable. Exact cup-bound report informs the existing deliberate repeat choice and disables plan-based learning when a different/conflicting actual value is known. Unknown, staged or wrong-identity records are not authority. Plan and history are not rewritten.

## Rollback and writer gate

Old client at exact base can import/download the mixed V1/V2 nested records without interpreting V2. Observed dev Chromium + WebKit, actual Settings import, exact duplicate retry and re-export; preserved complete journal and extraction bytes, legacy UI says the unknown format remains saved. Old client cannot use V2 mass for the repeat/learning guard, so this reader is the semantic rollback floor after a writer release; preserve opaque records and do not roll back to an older recommendation engine. Do not equate transport preservation with old-client semantic support.

Writer approved by owner: entering and saving a valid actual dry dose with a deliberately blank TDS produces V2. Optional beverage mass is included only when valid and reported. The existing immutable lock, raw-byte and cup identity readback and retry ID are retained; after a missing acknowledgement, editing from V2 to V1 must not overwrite an already written V2. Nonblank invalid TDS is rejected, not routed to V2. No schema migration, no automatic alteration of recipes, no physical coffee or real-device evidence. A subsequent TDS observation does not fill or merge the V2 automatically; EY is calculated only from a single valid complete V1 observation. Existing Bluetooth and ordinary V1 validation stay unchanged. Reader-only checkpoint 090b02a2230856d1eb023a250f6150616154b281 remains the minimum rollback floor; no writer release before reader compatibility is verified.
