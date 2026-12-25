import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isProxy } from 'node:util/types'
import { inspectRawJsonFidelity } from '../pilot-146/raw-fidelity.mjs'

// DATA_KEYS from src/storage.ts plus the local extraction sidecar from
// src/extraction/storedHistoryReader.ts. This is a reviewable subset, not an
// inventory of every storage key or a migration allowlist.
export const DOMAINS = Object.freeze([
  'brewmate.recipes.v1', 'brewmate.cupping.v1', 'brewmate.beans.v1',
  'brewmate.logs.v1', 'brewmate.deleted.v1', 'brewmate.grindchecks.v1',
  'brewmate.photo-grind-profiles.v1', 'brewmate.dial-in-profiles.v1',
  'brewmate.grinder.v1', 'brewmate.water-profiles.v1',
  'brewmate.water-concentrates.v1', 'brewmate.extraction-records.v1',
])
export const LOGS='brewmate.logs.v1'
export const DELETED='brewmate.deleted.v1'
export const EXTRACTION='brewmate.extraction-records.v1'
const allowed = new Set(DOMAINS)
const statuses = ['UNOBSERVED','SAME_OBSERVED','DIVERGED','CONFLICT','QUARANTINED']
const stronger = (a,b) => statuses[Math.max(statuses.indexOf(a),statuses.indexOf(b))]
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const plain = value => object(value) && !isProxy(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value))
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200
const time = value => Number.isSafeInteger(value) && value >= 0
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b)

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

// Opaque immutable model values are not an import format. The private brand
// and private constructor token allow only values issued here, without global
// mutable state or accepting a forged/serialized authority object on observe.
const issuer=Symbol('legacy-inbox-state')
class InboxState {
  #issued=true
  constructor(token,contents) {
    if (token!==issuer) throw new TypeError('Expected issued inbox state')
    Object.assign(this,contents)
    freeze(this)
  }
  static isIssued(value) {return object(value)&&!isProxy(value)&&#issued in value&&value.#issued===true}
}
Object.freeze(InboxState.prototype)
Object.freeze(InboxState)

// Hash exact JS UTF-16 code units (including lone surrogates), not UTF-8
// replacement encoding or parsed JSON. Domain and null/string tags segregated.
export function hashRaw(domain,raw) {
  if (!allowed.has(domain) || (raw !== null && typeof raw !== 'string')) throw new TypeError('Unsupported raw domain/value')
  const h=createHash('sha256').update('bm146-inbox-v1\0'+domain+'\0')
  return h.update(raw===null ? Buffer.of(0) : Buffer.concat([Buffer.of(1),Buffer.from(raw,'utf16le')])).digest('hex')
}

// Never enumerate, read, hash or retain unapproved keys. Get own data property
// descriptors only for known domains; never invoke even allowed accessors.
function capture(rawByDomain) {
  if (!plain(rawByDomain)) throw new TypeError('Expected a plain synthetic raw snapshot')
  const entries=[],invalid=[]
  for (const domain of DOMAINS) {
    const descriptor=Object.getOwnPropertyDescriptor(rawByDomain,domain)
    if (!descriptor) continue
    const raw=descriptor.value
    if (!descriptor.enumerable || !Object.hasOwn(descriptor,'value') || (raw!==null && typeof raw!=='string')) {
      invalid.push(domain)
      continue
    }
    entries.push({domain,raw,hash:hashRaw(domain,raw)})
  }
  return {entries,invalid}
}

function scopeOf(domains) {
  if (!Array.isArray(domains) || isProxy(domains) || domains.length>DOMAINS.length) throw new TypeError('Unsupported scope')
  const selected=new Set()
  for(let i=0;i<domains.length;i++){
    const d=Object.getOwnPropertyDescriptor(domains,String(i))
    if(!d?.enumerable||!Object.hasOwn(d,'value')||!allowed.has(d.value)) throw new TypeError('Unsupported scope')
    selected.add(d.value)
  }
  return DOMAINS.filter(domain=>selected.has(domain))
}

export function createInbox(authorityRaw,expectedDomains) {
  const authority=capture(authorityRaw)
  const scope=scopeOf(expectedDomains ?? authority.entries.map(x=>x.domain))
  return new InboxState(issuer,{scope,authority,versions:[],snapshots:[],observations:[],observedTombstones:[],
    status:'UNOBSERVED',completeness:'observed-only',autoApply:false})
}

const logFields=new Set(['id','notes','createdAt','startedAt','updatedAt','provenance'])
const extractionFields=new Set(['id','logId','cupAnchor','measuredAt','createdAt','updatedAt','tds','doseG','beverageG'])
const entriesByDomain = entries => new Map(entries.map(entry=>[entry.domain,entry]))

// Deliberately minimal synthetic projections. Raw is retained even when this
// narrow shape check cannot understand the contents. Never attach/merge rows.
function project(entries,quarantine) {
  const logs=new Map(),tombstones=new Map(),extractions=[],identities=new Map()
  const byDomain=entriesByDomain(entries)
  const addIdentity=(value,domain)=>{
    if (!id(value)) return
    const prior=identities.get(value)
    if (prior && prior!==domain) quarantine('AMBIGUOUS_SHARED_ID')
    identities.set(value,domain)
  }
  for (const {domain,raw} of entries) {
    if (raw===null) continue
    if (inspectRawJsonFidelity(raw)!=='ok') {quarantine('INVALID_OR_LOSSY_RAW:'+domain);continue}
    const data=JSON.parse(raw)
    if (domain===DELETED) {
      if (!object(data) || Object.entries(data).some(([key,at])=>!id(key)||!time(at))) {
        quarantine('UNKNOWN_TOMBSTONE_SHAPE');continue
      }
      for (const [key,at] of Object.entries(data)) tombstones.set(key,at)
      continue
    }
    if (!Array.isArray(data)) {quarantine('UNKNOWN_SHAPE:'+domain);continue}
    const seen=new Set()
    for (const row of data) {
      if (!object(row)||!Object.hasOwn(row,'id')||!id(row.id)||seen.has(row.id)) {quarantine('INVALID_OR_DUPLICATE_ID:'+domain);continue}
      seen.add(row.id)
      addIdentity(row.id,domain)
      if (domain===LOGS) {
        if (Object.keys(row).some(key=>!logFields.has(key)) ||
          ['createdAt','startedAt','updatedAt'].some(key=>Object.hasOwn(row,key)&&!time(row[key])) ||
          (Object.hasOwn(row,'notes')&&typeof row.notes!=='string')) quarantine('UNKNOWN_LOG_SHAPE')
        // We are not claiming to validate even a known provenance version.
        if (Object.hasOwn(row,'provenance')) quarantine('OPAQUE_PROVENANCE')
        logs.set(row.id,row)
      } else if (domain===EXTRACTION) {
        if (Object.keys(row).some(key=>!extractionFields.has(key))) quarantine('UNKNOWN_EXTRACTION_SHAPE')
        extractions.push(row)
      }
    }
    if (![LOGS,EXTRACTION].includes(domain)) quarantine('UNREVIEWED_DOMAIN_SHAPE:'+domain)
  }
  for (const row of extractions) {
    const parent=Object.hasOwn(row,'logId')?logs.get(row.logId):undefined
    const anchor=Object.hasOwn(row,'cupAnchor')?row.cupAnchor:undefined
    if (!id(row.logId)||!parent||tombstones.has(row.logId)||!object(anchor)||
      !time(anchor.createdAt)||!time(anchor.startedAt)||anchor.createdAt!==parent.createdAt||
      anchor.startedAt!==parent.startedAt||Object.keys(anchor).length!==2)
      quarantine('EXTRACTION_PARENT_UNWITNESSED')
  }
  for (const cupId of logs.keys()) if (tombstones.has(cupId)) quarantine('LIVE_TOMBSTONE_COLLISION')
  return {logs,tombstones,byDomain}
}

function classify(state,current,previousVersions) {
  let observedStatus=current.entries.length?'SAME_OBSERVED':'UNOBSERVED'
  const reasons=new Set()
  const flag=(status,reason)=>{observedStatus=stronger(observedStatus,status);reasons.add(reason)}
  const quarantine=reason=>flag('QUARANTINED',reason)
  const authority=project(state.authority.entries,reason=>quarantine('AUTHORITY:'+reason))
  const legacy=project(current.entries,quarantine)
  for (const domain of [...state.authority.invalid,...current.invalid]) quarantine('INVALID_RAW_INPUT:'+domain)
  for (const domain of state.scope) {
    if (!authority.byDomain.has(domain)||!legacy.byDomain.has(domain))
      quarantine('PARTIAL_DOMAIN_WITNESS:'+domain)
  }
  for (const domain of legacy.byDomain.keys()) if (!state.scope.includes(domain))
    quarantine('OUT_OF_SCOPE_DOMAIN:'+domain)
  // Same means only exact observed raw equality, never storage completeness.
  for (const domain of new Set([...authority.byDomain.keys(),...legacy.byDomain.keys()])) {
    const a=authority.byDomain.get(domain),b=legacy.byDomain.get(domain)
    if (!a||!b||a.raw!==b.raw) flag('DIVERGED','RAW_DIFF:'+domain)
  }
  for (const [cupId,row] of legacy.logs) {
    const previous=authority.logs.get(cupId)
    if (previous && !isDeepStrictEqual(previous,row)) flag('CONFLICT','COMPETING_CUP_VERSIONS')
    // A tombstone is only evidence. Its timestamp does not order edits.
    if (authority.tombstones.has(cupId)) flag('CONFLICT','LEGACY_LIVE_AUTHORITY_TOMBSTONE')
    if (state.observedTombstones.some(fact=>fact.id===cupId)) flag('CONFLICT','LEGACY_LIVE_OBSERVED_TOMBSTONE')
  }
  for (const cupId of authority.logs.keys()) if (legacy.tombstones.has(cupId))
    flag('CONFLICT','AUTHORITY_LIVE_LEGACY_TOMBSTONE')
  // Competing observations of a new cup lacking any authority row are also
  // conflict evidence, without assuming the newer timestamp wins.
  for (const prior of previousVersions.filter(entry=>entry.domain===LOGS)) {
    const projected=project([prior],()=>{})
    for (const cupId of projected.logs.keys()) if (legacy.tombstones.has(cupId))
      flag('CONFLICT','OBSERVED_LIVE_LEGACY_TOMBSTONE')
    for (const [cupId,row] of legacy.logs) {
      if (authority.logs.has(cupId)||!projected.logs.has(cupId)) continue
      if (!isDeepStrictEqual(projected.logs.get(cupId),row)) flag('CONFLICT','COMPETING_LEGACY_VERSIONS')
    }
  }
  return {observedStatus,reasons:[...reasons].sort(),legacy}
}

// This function never mutates caller-owned state, authority or any storage.
// Missing domain observations differ from explicit null observations.
export function observe(state,legacyRaw) {
  if (!InboxState.isIssued(state)) throw new TypeError('Expected issued inbox state')
  const captured=capture(legacyRaw)
  const versions=[...state.versions],refs=[]
  for (const entry of captured.entries) {
    let index=versions.findIndex(v=>v.domain===entry.domain && v.raw===entry.raw)
    if (index===-1) {index=versions.length;versions.push(entry)}
    refs.push({domain:entry.domain,version:index,hash:versions[index].hash})
  }
  // All exact raw values have been retained before any JSON interpretation.
  // Digests are evidence; exact raw equality, not hash equality, deduplicates.
  const snapshotHash=createHash('sha256').update(JSON.stringify({domains:refs.map(({domain,hash})=>[domain,hash]),invalid:captured.invalid})).digest('hex')
  const signature={refs,invalid:captured.invalid,hash:snapshotHash}
  let snapshotId=state.snapshots.findIndex(snapshot=>equal(snapshot,signature))
  const isRepeat=snapshotId!==-1
  const snapshots=isRepeat?state.snapshots:[...state.snapshots,signature]
  if (!isRepeat) snapshotId=snapshots.length-1
  const {observedStatus,reasons,legacy}=classify(state,captured,state.versions)
  const observedTombstones=[...state.observedTombstones]
  const markerRef=refs.find(ref=>ref.domain===DELETED)
  for (const [cupId,at] of legacy.tombstones) {
    const index=observedTombstones.findIndex(fact=>fact.id===cupId&&fact.at===at)
    if (index===-1) observedTombstones.push({id:cupId,at,sourceVersions:[markerRef.version],sourceHashes:[markerRef.hash]})
    else {
      const fact=observedTombstones[index]
      if (!fact.sourceVersions.includes(markerRef.version)) observedTombstones[index]={
        ...fact,sourceVersions:[...fact.sourceVersions,markerRef.version],sourceHashes:[...fact.sourceHashes,markerRef.hash],
      }
    }
  }
  const disposition=['DIVERGED','CONFLICT','QUARANTINED'].includes(observedStatus)?'quarantine':'evidence-only'
  const observation={snapshotId,isRepeat,observedStatus,reasons,disposition}
  return new InboxState(issuer,{scope:state.scope,authority:state.authority,versions,snapshots,observedTombstones,
    observations:[...state.observations,observation],
    status:stronger(state.status,observedStatus),completeness:'observed-only',autoApply:false})
}
