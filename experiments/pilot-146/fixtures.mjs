export const manifest=Object.freeze({fixture:'pilot-146-only-journal-v1',legacyTombstoneIds:['deleted-cup']});
export const fixture=()=>({
 logs:'[{"id":"cup-a","createdAt":100,"startedAt":90,"notes":"original","provenance":{"version":99,"future":{"x":"сохранить"}}},{"id":"cup-b","createdAt":200,"startedAt":190,"notes":"other"}]',
 extraction:'[{"id":"x1","logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":90},"measurement":{"tds":1.45,"unknown":{"value":true}}},{"id":"orphan","logId":"missing","measurement":{"future":"opaque"}}]',
 tombstones:'{"deleted-cup":300}',
 domains:'[]',active:'[]',recovery:null
});
