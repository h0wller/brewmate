# DiFluid R2 — integration contract and evidence (initial slice)

Status: transport decoder only; measurement/session/persistence/UI contracts below are proposals. Issue #134. No physical test on the owner's device yet.

## Sources and scope

- Official DiFluid SDK [README](https://github.com/DiFluid/difluid-sdk-demo/blob/df4e0731dc646b9110479cb3b39bb69346e0a640/README.md), [general frame specification](https://github.com/DiFluid/difluid-sdk-demo/blob/df4e0731dc646b9110479cb3b39bb69346e0a640/docs/difluid-protocol.md), [R2 protocol](https://github.com/DiFluid/difluid-sdk-demo/blob/df4e0731dc646b9110479cb3b39bb69346e0a640/docs/protocolR2.md). Documented minimum V212, plain channel enabled by default in current SDK description.
- DiFluid Korea / Vidastech [R2 protocol guide](https://github.com/difluid-korea/difluid-ble-guide/blob/26e427c38e2b29d8c244692ab36af5d507046d97/r2/protocol.md), [device setup](https://github.com/difluid-korea/difluid-ble-guide/blob/26e427c38e2b29d8c244692ab36af5d507046d97/r2/README.en.md). Documentation CC BY 4.0. Byte fixtures in difluidR2.test.ts are attributed, replayed factual examples; extra malformed/fragmented cases are synthetic. Guide reports testing DFT-R102/V230 units; other firmware and owner device unverified. No copied SDK or guide implementation.

Observed GATT: service 0x00FF, characteristic 0xAA01, notify and write with response. Device name prefix DiFluid R2; do not identify a device solely by a common service UUID. SDK calls AA01 a service; observed GATT identifies it as a characteristic. No server handshake required in the cited V230 capture tests. Close competing vendor-app connection before testing discovery.

## Decoder

The pure module validates exact frame size (payload <=20), header and 8-bit additive checksum. Stream splitter accepts coalesced frames and retains bounded incomplete suffix for fragmented frames. Fragmentation is defensive support, not an observed R2 capture. Corrupt chunks fail closed, discarding that push and resetting suffix; caller must also invalidate any previous partial measurement. No resynchronization scan inside payload. Reset on session boundary. Valid unsupported frames decode to null; caller must not interpret null as a successful measurement.

Packet values are raw, not accepted measurements. Concentration is signed 16-bit /100 in percent; observed negative values must remain diagnostic rather than clamped or converted to large positives. RI is unsigned 32-bit /100000 for reading packets. Temperatures are raw unsigned tenths with reported unit C/F when packet supplies it; negative-temperature encoding is not verified. Average progress carries no explicit unit. Status code and device error class/code are not inferred diagnoses. Calibration readings and per-round averages are not completed cup TDS. Running-average packet's trailing 4 bytes have unknown meaning; never label them refractive index.

## Next slices (not implemented)

1. Define versioned, additive per-cup measurement contract; preserve opaque versions and old clients. Manual transcribed instrument result versus direct BLE, source and timestamps, units, optional sample temperature, calibration context, repeat readings and chosen result. No automatic claims about instrument accuracy. Validate source association and write acknowledgement, backup/sync/legacy.
2. Manual input on journal, including iOS PWA; actual dry coffee dose and net beverage mass distinct from plan doseG/waterG and finalG (last recorded curve point). For beverage TDS in percent, calculated EY percent = TDS percent * net beverage grams / actual dry dose grams. Calculate only from finite valid confirmed values with explicit provenance and method limitations. Do not infer mass, use water TDS category, or write new extraction data into repeated recipe plans. Do not silently label 18–22% as universally optimal. No new fields/schema approved by this transport PR.
3. BLE connection/session adapter: local device selection, model/firmware and service checks, notify, bounded timeout, disconnect cleanup, no calibration, settings writes, OTA or server handshake. Only explicit user single measurement or listen to device button, verified complete sequence. A running average needs final round and successful finish, no missing rounds/stale temperature; never use calibration as coffee TDS. No automatic association with whichever cup happens to be open. Review session state machine before implementing. iOS standard Safari lacks Web Bluetooth; manual remains available; native bridge only after separate decision.
4. Actual owner's R2 screen comparison for single and average measurements, units, reconnect, no-sample/error and repeatability; tests on supported browsers and manual iOS. Distinguish replayed fixtures from physical observations. Then integrate comparison with sensory experiment history.

No dependencies, runtime UI, device writes, schema changes or deployment in this initial slice.
