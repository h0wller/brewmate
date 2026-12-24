import test from 'node:test'
import assert from 'node:assert/strict'
import {createInbox,observe,hashRaw,DOMAINS,LOGS,DELETED,EXTRACTION} from './inbox.mjs'
const GRINDER='brewmate.grinder.v1'
const S=(...rows)=>JSON.stringify(rows)
const cup=(id,notes='original',updatedAt=100)=>({id,notes,updatedAt})
const oneRaw=raw=>({[LOGS]:raw})
const snap=(logs,deleted)=>({[LOGS]:logs,[DELETED]:deleted})
const last=s=>s.observations.at(-1)
const rawValues=(s,domain)=>s.versions.filter(x=>x.domain===domain).map(x=>x.raw)
const facts=s=>s.observedTombstones.map(({id,at})=>[id,at]).sort((a,b)=>a[0].localeCompare(b[0])||a[1]-b[1])
function run(authority,observations,scope){
  const before=JSON.stringify(authority)
  let state=createInbox(authority,scope)
  const frozen=state.authority
  for(const raw of observations){
    const previous=JSON.stringify(state)
    const source=JSON.stringify(raw)
    const next=observe(state,raw)
    assert.equal(JSON.stringify(state),previous,'previous state was changed')
    assert.equal(JSON.stringify(raw),source,'input raw snapshot was changed')
    assert.equal(next.authority,frozen,'authority reference was replaced')
    assert.equal(next.autoApply,false)
    assert.equal(next.completeness,'observed-only')
    assert(!Object.hasOwn(next,'mutationsAllowed'))
    state=next
  }
  assert.equal(JSON.stringify(authority),before)
  return state
}
test('F01 identical raw is SAME_OBSERVED, never permission to apply',()=>{
  const raw='[{"id":"cup-a","notes":"a"}]'
  const s=run(oneRaw(raw),[oneRaw(raw)])
  assert.equal(last(s).observedStatus,'SAME_OBSERVED')
  assert.equal(s.status,'SAME_OBSERVED')
  assert.deepEqual(rawValues(s,LOGS),[raw])
})
test('F02 repeated stale raw does not clear a conflict; raw dedup separate',()=>{
  const auth=S(cup('cup-a','new',300)),old=S(cup('cup-a','old',100))
  const s=run(oneRaw(auth),[oneRaw(old),oneRaw(old),oneRaw(auth)])
  assert.equal(s.status,'CONFLICT')
  assert.equal(s.observations[0].observedStatus,'CONFLICT')
  assert.equal(s.observations[1].observedStatus,'CONFLICT')
  assert.equal(s.observations[1].isRepeat,true)
  assert.equal(s.observations[2].observedStatus,'SAME_OBSERVED')
  assert.deepEqual(rawValues(s,LOGS),[old,auth])
  assert.equal(s.authority.entries[0].raw,auth)
})
test('F03 equal timestamps competing notes remain conflict; no LWW',()=>{
  const a=S(cup('cup-a','alpha',200)),b=S(cup('cup-a','beta',200))
  for(const [authority,legacy] of [[a,b],[b,a]]) {
    const s=run(oneRaw(authority),[oneRaw(legacy)])
    assert.equal(s.status,'CONFLICT')
    assert(last(s).reasons.includes('COMPETING_CUP_VERSIONS'))
  }
})
test('F04 opaque provenance retained verbatim without projection',()=>{
  const raw=' [ {"id":"cup-a","notes":"a","provenance":{"version":99,"future":{"x":1}}} ] '
  const s=run(oneRaw(S(cup('cup-a','a'))),[oneRaw(raw)])
  assert.equal(s.status,'QUARANTINED')
  assert(last(s).reasons.includes('OPAQUE_PROVENANCE'))
  assert.deepEqual(rawValues(s,LOGS),[raw])
})
test('F05 orphan measurement sidecar + tombstone is not attachment or prune',()=>{
  const raw='[{"id":"e1","logId":"cup-gone","tds":1.2}]'
  const a={...snap('[]','{"cup-gone":200}'),[EXTRACTION]:null}
  const s=run(a,[{...a,[EXTRACTION]:raw}])
  assert.equal(s.status,'QUARANTINED')
  assert(last(s).reasons.includes('EXTRACTION_PARENT_UNWITNESSED'))
  assert.deepEqual(rawValues(s,EXTRACTION),[raw])
  assert.deepEqual(facts(s),[['cup-gone',200]])
})
test('F06 explicit absent raw null diverges without deleting',()=>{
  const raw=S(cup('cup-b')),s=run(oneRaw(raw),[oneRaw(null)])
  assert.equal(s.status,'DIVERGED')
  assert.deepEqual(rawValues(s,LOGS),[null])
  assert.deepEqual(facts(s),[])
  assert.equal(s.authority.entries[0].raw,raw)
})
test('F07 identical already-tombstoned observations SAME_OBSERVED only',()=>{
  const raw=snap('[]','{"cup-b":200}')
  const s=run(raw,[raw,raw])
  assert.equal(s.status,'SAME_OBSERVED')
  assert.equal(last(s).observedStatus,'SAME_OBSERVED')
  assert.equal(last(s).isRepeat,true)
  assert.equal(last(s).disposition,'evidence-only')
  assert.deepEqual(facts(s),[['cup-b',200]])
  assert.equal(s.observedTombstones[0].sourceHashes.length,1)
  assert.equal(s.autoApply,false)
})
test('F08 later timestamp live legacy cup opposed to authority tombstone remains conflict',()=>{
  const a=snap('[]','{"cup-b":200}'),b=snap(S(cup('cup-b','old',300)),'{}')
  const s=run(a,[b])
  assert.equal(s.status,'CONFLICT')
  assert(last(s).reasons.includes('LEGACY_LIVE_AUTHORITY_TOMBSTONE'))
  assert.equal(s.authority.entries.find(x=>x.domain===DELETED).raw,a[DELETED])
  assert.deepEqual(facts(s),[])
})
test('F09 live legacy cup and marker coexist: quarantine both raw versions',()=>{
  const a=snap('[]','{}'),b=snap(S(cup('cup-b','old',100)),'{"cup-b":200}')
  const s=run(a,[b])
  assert.equal(s.status,'QUARANTINED')
  assert(last(s).reasons.includes('LIVE_TOMBSTONE_COLLISION'))
  assert.deepEqual(rawValues(s,LOGS),[b[LOGS]])
  assert.deepEqual(rawValues(s,DELETED),[b[DELETED]])
  assert.deepEqual(facts(s),[['cup-b',200]])
})
test('F10 empty legacy journal and empty marker map not a deletion',()=>{
  const a=snap(S(cup('cup-b')),'{}'),b=snap('[]','{}')
  const s=run(a,[b])
  assert.equal(s.status,'DIVERGED')
  assert.deepEqual(facts(s),[])
  assert.equal(s.authority.entries.find(x=>x.domain===LOGS).raw,a[LOGS])
})
test('F11 repeated observed L1 cannot detect unobserved L2; no completeness claim',()=>{
  const l1=S(cup('cup-a','l1'))
  const s=run(oneRaw(l1),[oneRaw(l1),oneRaw(l1)])
  assert.equal(s.completeness,'observed-only')
  assert.equal(s.snapshots.length,1)
  assert.equal(s.observations.length,2)
  assert.equal(last(s).isRepeat,true)
  assert.deepEqual(rawValues(s,LOGS),[l1])
  assert(!('unseenVersions' in s))
})
test('F12 ABA observations preserve L1 and L2 once each with repeat metadata',()=>{
  const a=S(cup('cup-a','auth',300)),l1=S(cup('cup-a','l1',100)),l2=S(cup('cup-a','l2',200))
  const s=run(oneRaw(a),[oneRaw(l1),oneRaw(l2),oneRaw(l1)])
  assert.deepEqual(rawValues(s,LOGS),[l1,l2])
  assert.equal(s.snapshots.length,2)
  assert.equal(s.status,'CONFLICT')
  assert.equal(last(s).observedStatus,'CONFLICT')
  assert.equal(last(s).isRepeat,true)
  assert.equal(s.observations[0].snapshotId,s.observations[2].snapshotId)
})
test('F13 added legacy cup is quarantined as divergence evidence, never automatic import',()=>{
  const raw=S(cup('cup-new'))
  const s=run(oneRaw('[]'),[oneRaw(raw)])
  assert.equal(s.status,'DIVERGED')
  assert.equal(s.autoApply,false)
  assert.equal(last(s).disposition,'quarantine')
  assert.equal(s.authority.entries[0].raw,'[]')
  assert.deepEqual(rawValues(s,LOGS),[raw])
})
test('F14 unknown/invalid grinder shape remains raw; null not collapsed to invalid or empty',()=>{
  const raw='{"grinder":{"id":"g","futureField":1}}',invalid='{broken'
  const s=run({[GRINDER]:null},[{[GRINDER]:raw},{[GRINDER]:invalid},{[GRINDER]:null}])
  assert.equal(s.status,'QUARANTINED')
  assert.deepEqual(rawValues(s,GRINDER),[raw,invalid,null])
  assert.equal(s.authority.entries[0].raw,null)
  assert(last(s).isRepeat===false)
})
test('F15 excluded sync/AI values never read, hashed, stored or exported',()=>{
  const secrets='{"url":"https://synthetic.invalid","anonKey":"ANON_SYNTHETIC_123","code":"CODE_SYNTHETIC_456"}'
  const authority=oneRaw('[]'),legacy=oneRaw('[]')
  for(const input of [authority,legacy])for(const key of ['syncConfig','brewmate.sync.v1','brewmate.ai.v1']){
    Object.defineProperty(input,key,{enumerable:true,get(){throw new Error('forbidden read')}})
  }
  const state=createInbox(authority)
  const next=observe(state,legacy)
  assert.equal(next.status,'SAME_OBSERVED')
  const literal=observe(state,{...oneRaw('[]'),syncConfig:secrets,'brewmate.sync.v1':secrets,'brewmate.ai.v1':secrets})
  assert.deepEqual(literal,next)
  const exportText=JSON.stringify(literal)
  for(const key of ['syncConfig','brewmate.sync.v1','brewmate.ai.v1','ANON_SYNTHETIC_123','CODE_SYNTHETIC_456','https://synthetic.invalid'])assert(!exportText.includes(key))
  assert.throws(()=>hashRaw('brewmate.sync.v1',secrets),/Unsupported/)
})
test('partial multi-key snapshot cannot masquerade as explicit null; missing field quarantined',()=>{
  const a=snap('[]','{}')
  const s=run(a,[oneRaw('[]'),snap('[]',null)])
  assert.equal(s.observations[0].observedStatus,'QUARANTINED')
  assert(s.observations[0].reasons.includes('PARTIAL_DOMAIN_WITNESS:'+DELETED))
  assert.equal(s.observations[1].observedStatus,'DIVERGED')
  assert.equal(s.status,'QUARANTINED')
  assert.deepEqual(rawValues(s,DELETED),[null])
})
test('UTF-16 raw fidelity: null vs empty, lone surrogates, whitespace, domain separated',()=>{
  assert.notEqual(hashRaw(LOGS,null),hashRaw(LOGS,''))
  assert.notEqual(hashRaw(LOGS,null),hashRaw(LOGS,'null'))
  assert.notEqual(hashRaw(LOGS,'\ud800'),hashRaw(LOGS,'\ud801'))
  assert.notEqual(hashRaw(LOGS,'\ud800'),hashRaw(LOGS,'\ufffd'))
  assert.notEqual(hashRaw(LOGS,'[]'),hashRaw(DELETED,'[]'))
  assert.notEqual(hashRaw(LOGS,'[]'),hashRaw(LOGS,' [] '))
  const s=run(oneRaw(null),[oneRaw(''),oneRaw('\ud800'),oneRaw('\ud801'),oneRaw(''),oneRaw(null)])
  assert.deepEqual(rawValues(s,LOGS),['','\ud800','\ud801',null])
  assert.equal(s.versions.length,4)
  assert.equal(s.observations[3].isRepeat,true)
  assert.equal(s.status,'QUARANTINED')
})
test('invalid duplicate/lossy raw and shared ID collision preserve exact bytes without interpretation',()=>{
  const dup='[{"id":"a","notes":"x","notes":"y"}]',lossy='[{"id":"a","updatedAt":9007199254740993}]'
  const a={[LOGS]:'[]','brewmate.beans.v1':null}
  const s=run(a,[{...a,[LOGS]:dup},{...a,[LOGS]:lossy},{[LOGS]:S(cup('a')),'brewmate.beans.v1':'[{"id":"a"}]'}])
  assert.deepEqual(rawValues(s,LOGS),[dup,lossy,S(cup('a'))])
  assert.equal(s.status,'QUARANTINED')
  assert(last(s).reasons.includes('AMBIGUOUS_SHARED_ID'))
})
test('parent anchor collision cannot be attached even with matching logId',()=>{
  const a={[LOGS]:S({id:'a',createdAt:100,startedAt:90}),[EXTRACTION]:null}
  const wrong=S({id:'e',logId:'a',cupAnchor:{createdAt:101,startedAt:90}})
  const s=run(a,[{...a,[EXTRACTION]:wrong}])
  assert.equal(s.status,'QUARANTINED')
  assert(last(s).reasons.includes('EXTRACTION_PARENT_UNWITNESSED'))
  assert.deepEqual(rawValues(s,EXTRACTION),[wrong])
})
test('observed tombstone facts retain all timestamps and source versions, including equal-time repeats/ABA',()=>{
  const a=snap('[]','{}')
  const v1=snap('[]','{"b":200}'),v2=snap('[]','{"b":100}'),v3=snap('[]',' { "b":200 } ')
  const s=run(a,[v1,v2,v3,v1,snap('[]','{}')])
  assert.deepEqual(facts(s),[['b',100],['b',200]])
  assert.equal(s.observedTombstones.find(x=>x.at===200).sourceHashes.length,2)
  assert.equal(s.observations[3].isRepeat,true)
  assert.equal(s.autoApply,false)
  assert.equal(s.authority.entries.find(x=>x.domain===DELETED).raw,'{}')
})
test('observed-only facts and distinct raw versions are permutation invariant, not order-based LWW',()=>{
  const a=snap('[]','{}')
  const v=[snap('[]','{"b":100}'),snap('[]','{"b":200}'),snap('[]','{}'),snap('[]','{"c":200}')]
  function permutations(xs){return xs.length===0?[[]]:xs.flatMap((x,i)=>permutations(xs.filter((_,k)=>k!==i)).map(p=>[x,...p]))}
  const result=[]
  for(const order of permutations(v)){
    const s=run(a,[...order,order[0]])
    result.push({facts:facts(s),versions:s.versions.map(e=>e.hash).sort(),status:s.status})
  }
  for(const sample of result)assert.deepEqual(sample,result[0])
  assert.deepEqual(result[0].facts,[['b',100],['b',200],['c',200]])
})
test('legacy live observation opposed to prior observed marker is ambiguous conflict, independent of order',()=>{
  const a=snap('[]','{}'),live=snap(S(cup('b','late',500)),'{}'),marker=snap('[]','{"b":100}')
  for(const order of [[live,marker],[marker,live]]){
    const s=run(a,order)
    assert.equal(s.status,'CONFLICT')
    assert.deepEqual(facts(s),[['b',100]])
    assert.equal(s.autoApply,false)
  }
})
test('allowed accessors and non-raw types cannot be read or projected',()=>{
  const a=oneRaw('[]'),b={}
  Object.defineProperty(b,LOGS,{get(){throw new Error('must never read getter')},enumerable:true})
  const s=observe(createInbox(a),b)
  assert.equal(s.status,'QUARANTINED')
  assert(last(s).reasons.includes('INVALID_RAW_INPUT:'+LOGS))
  assert.deepEqual(s.versions,[])
  assert.equal(observe(createInbox(a),oneRaw(42)).status,'QUARANTINED')
})
test('closed allowlist exactly contains selected source keys and no secrets',()=>{
  assert.equal(DOMAINS.length,12)
  assert(DOMAINS.includes(EXTRACTION))
  assert(DOMAINS.every(x=>x.startsWith('brewmate.')&&!/sync|ai\./.test(x)))
  assert.throws(()=>createInbox({},['brewmate.sync.v1']),/Unsupported scope/)
})


test('non-enumerable, inherited, proxy and forged inputs fail closed without getter/keys traversal',()=>{
  const state=createInbox(oneRaw('[]'))
  const hidden={}
  Object.defineProperty(hidden,LOGS,{enumerable:false,value:'[]'})
  assert.equal(observe(state,hidden).status,'QUARANTINED')
  assert.equal(observe(state,hidden).versions.length,0)
  const inherited=Object.create({get [LOGS](){throw new Error('inherited getter traversed')}})
  assert.throws(()=>observe(state,inherited),/plain synthetic raw snapshot/)
  const proxied=new Proxy(oneRaw('[]'),{getPrototypeOf(){throw new Error('proxy trap')},getOwnPropertyDescriptor(){throw new Error('proxy trap')}})
  assert.throws(()=>observe(state,proxied),/plain synthetic raw snapshot/)
  const forged=Object.assign({},state,{syncConfig:'synthetic-should-not-enter-model'})
  assert.throws(()=>observe(forged,oneRaw('[]')),/Expected issued inbox state/)
  assert.throws(()=>observe(JSON.parse(JSON.stringify(state)),oneRaw('[]')),/Expected issued inbox state/)
  assert.throws(()=>new state.constructor(undefined,{}),/Expected issued inbox state/)
  const nullProto=Object.assign(Object.create(null),oneRaw('[]'))
  assert.equal(observe(state,nullProto).status,'SAME_OBSERVED')
  const forgedScope=[]
  Object.defineProperty(forgedScope,0,{enumerable:true,get(){throw new Error('scope getter traversed')}})
  assert.throws(()=>createInbox(oneRaw('[]'),forgedScope),/Unsupported scope/)
})
test('exact raw collision guard: same digest cannot merge distinct raw versions or snapshots',()=>{
  const a=S(cup('a','authority')),b=S(cup('a','first')),c=S(cup('a','second'))
  const s=run(oneRaw(a),[oneRaw(b),oneRaw(c),oneRaw(b)])
  assert.deepEqual(rawValues(s,LOGS),[b,c])
  assert.equal(s.snapshots.length,2)
  assert.equal(last(s).isRepeat,true)
  if(process.env.FORCE_HASH_COLLISION==='1') {
    assert.equal(s.versions[0].hash,s.versions[1].hash)
    assert.equal(s.snapshots[0].hash,s.snapshots[1].hash)
  } else assert.notEqual(s.versions[0].hash,s.versions[1].hash)
})
test('quarantine remains sticky after repeated identical invalid or later matching raw',()=>{
  const good='[]',bad='{"future":1}'
  const s=run(oneRaw(good),[oneRaw(bad),oneRaw(bad),oneRaw(good)])
  assert.equal(s.observations[0].observedStatus,'QUARANTINED')
  assert.equal(s.observations[1].observedStatus,'QUARANTINED')
  assert.equal(s.observations[1].isRepeat,true)
  assert.equal(s.status,'QUARANTINED')
  assert.equal(last(s).observedStatus,'SAME_OBSERVED')
  assert.deepEqual(rawValues(s,LOGS),[bad,good])
})

test('real 44c1735 order-only grinder rewrite is raw divergence, not competing cup versions',()=>{
  // Synthetic, exact raw witness from actual 44c1735 browser mount (both Chromium and WebKit).
  const a="[{\"method\":\"v60\",\"doseG\":15,\"waterG\":250,\"tempC\":93,\"steps\":[{\"targetG\":250,\"durationS\":180}],\"startedAt\":1700000000000,\"createdAt\":1700000180000,\"updatedAt\":1700000180000,\"durationS\":180,\"notes\":\"synthetic only\",\"id\":\"order-cup\",\"title\":\"Order only\",\"grind\":{\"size\":\"medium\",\"setting\":\"24 клика\",\"grinder\":{\"label\":\"Synthetic profile\",\"id\":\"comandante-c40\"}}}]"
  const b="[{\"method\":\"v60\",\"doseG\":15,\"waterG\":250,\"tempC\":93,\"steps\":[{\"targetG\":250,\"durationS\":180}],\"startedAt\":1700000000000,\"createdAt\":1700000180000,\"updatedAt\":1700000180000,\"durationS\":180,\"notes\":\"synthetic only\",\"id\":\"order-cup\",\"title\":\"Order only\",\"grind\":{\"grinder\":{\"id\":\"comandante-c40\",\"label\":\"Synthetic profile\"},\"setting\":\"24 клика\",\"size\":\"medium\"}}]"
  assert.notEqual(a,b)
  assert.deepEqual(JSON.parse(a),JSON.parse(b))
  const s=run(oneRaw(a),[oneRaw(b),oneRaw(a),oneRaw(b)])
  assert.equal(s.status,'QUARANTINED') // real production schema still deliberately unreviewed
  assert.deepEqual(rawValues(s,LOGS),[b,a])
  assert(last(s).reasons.includes('RAW_DIFF:'+LOGS))
  assert(!s.observations.some(o=>o.reasons.includes('COMPETING_CUP_VERSIONS')))
  assert.equal(last(s).isRepeat,true)
  const prior=run(oneRaw('[]'),[oneRaw(a),oneRaw(b)])
  assert(!last(prior).reasons.includes('COMPETING_LEGACY_VERSIONS'))
  const rewritten=JSON.parse(b)
  rewritten[0].grind.setting='25 клика'
  const changed=run(oneRaw(a),[oneRaw(JSON.stringify(rewritten))])
  assert(last(changed).reasons.includes('COMPETING_CUP_VERSIONS'))
  const arrayChange=JSON.parse(b)
  arrayChange[0].steps=[{targetG:150,durationS:60},{targetG:250,durationS:120}]
  const c=JSON.stringify(arrayChange)
  arrayChange[0].steps.reverse()
  assert(last(run(oneRaw(c),[oneRaw(JSON.stringify(arrayChange))])).reasons.includes('COMPETING_CUP_VERSIONS'))
})
