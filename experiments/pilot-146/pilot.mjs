import {inspectRawJsonFidelity} from './raw-fidelity.mjs';
export const DB_NAME='bm146-synthetic-authority';
export const KEYS=Object.freeze(Object.fromEntries(['logs','extraction','tombstones','domains','active','recovery','marker'].map(k=>[k,'bm146.synthetic.'+k])));
const STORES=['meta','logs','extraction','tombstones','divergence'];
const WITNESS=['logs','extraction','tombstones','domains','active','recovery'];
class PilotError extends Error{constructor(code){super(code);this.code=code}}
const fail=code=>{throw new PilotError(code)};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const safeId=x=>typeof x==='string'&&x.length>0&&x.length<=200;
const time=x=>Number.isSafeInteger(x)&&x>=0;
function guardOrigin(){if(location.origin!=='http://127.0.0.1:43146')fail('UNSAFE_ORIGIN')}
function guard(){
 guardOrigin();if(navigator.serviceWorker?.controller)fail('UNSAFE_ORIGIN');
 for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(!Object.values(KEYS).includes(k))fail('FOREIGN_KEY')}
}
function captureKnown(){guardOrigin();return Object.fromEntries(WITNESS.map(k=>[k,localStorage.getItem(KEYS[k])]))}
function witness(){guard();return captureKnown()}
function getMarker(){const raw=localStorage.getItem(KEYS.marker);if(raw===null)return null;try{if(inspectRawJsonFidelity(raw)!=='ok')fail('RECOVERY');const m=JSON.parse(raw);if(!object(m)||!safeId(m.dbId)||m.schema!==1)fail('RECOVERY');return m}catch{fail('RECOVERY')}}
function putMarker(meta){const raw=JSON.stringify({dbId:meta.dbId,schema:1});try{localStorage.setItem(KEYS.marker,raw);if(localStorage.getItem(KEYS.marker)!==raw)fail('MARKER_UNVERIFIED')}catch{fail('MARKER_UNVERIFIED')}}
export function seedSynthetic(raw){guard();if(localStorage.getItem(KEYS.marker)!==null||WITNESS.some(k=>localStorage.getItem(KEYS[k])!==null))fail('ALREADY_SEEDED');for(const k of WITNESS)if(raw[k]!==null)localStorage.setItem(KEYS[k],raw[k]);return witness()}
function parse(raw,fallback){if(raw===null){if(fallback!==undefined)return fallback;fail('RAW_MISSING')}if(inspectRawJsonFidelity(raw)!=='ok')fail('RAW_FIDELITY');return JSON.parse(raw)}
function ids(rows){if(!Array.isArray(rows))fail('BAD_COLLECTION');const set=new Set();for(const x of rows){if(!object(x)||!safeId(x.id))fail('BAD_ID');if(set.has(x.id))fail('DUPLICATE_ID');set.add(x.id)}return set}
function validate(w,manifest){
 if(!object(manifest)||manifest.fixture!=='pilot-146-only-journal-v1'||!same(manifest.legacyTombstoneIds,['deleted-cup']))fail('MISSING_MANIFEST');
 if(w.recovery!==null)fail('RECOVERY_RAW');
 const domains=parse(w.domains,[]),active=parse(w.active,[]);if(!Array.isArray(domains)||domains.length)fail('FOREIGN_DOMAIN');if(!Array.isArray(active)||active.length)fail('ACTIVE_SESSION');
 const logs=parse(w.logs),extraction=parse(w.extraction),deleted=parse(w.tombstones);
 const logIds=ids(logs),extractIds=ids(extraction);if(logs.some(x=>!time(x.createdAt)||!time(x.startedAt)))fail('BAD_ANCHOR');
 if(!object(deleted))fail('BAD_TOMBSTONES');const keys=Object.keys(deleted).sort();if(!same(keys,[...manifest.legacyTombstoneIds].sort())||keys.some(id=>!safeId(id)||!time(deleted[id])||logIds.has(id)||extractIds.has(id)))fail('AMBIGUOUS_TOMBSTONES');
 return {logs,extraction,tombstones:keys.map(id=>({id,at:deleted[id],origin:'legacy-manifest'}))};
}
async function hashes(w){const result={};for(const k of WITNESS){const bytes=new TextEncoder().encode(JSON.stringify(w[k]));result[k]=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('')}return result}
function open(marker=getMarker(),recoveryRead=false){
 if(recoveryRead){guardOrigin();if(!marker)fail('RECOVERY')}else guard();return new Promise((resolve,reject)=>{
  let abandoned=false,reason=null;const req=indexedDB.open(DB_NAME,1);const timeout=setTimeout(()=>{abandoned=true;reject(new PilotError('OPEN_TIMEOUT'))},3500);
  req.onupgradeneeded=()=>{if(marker){reason='RECOVERY';req.transaction.abort();return}if(abandoned){req.transaction.abort();return}for(const s of STORES)req.result.createObjectStore(s,{keyPath:'id',...(s==='divergence'?{autoIncrement:true}:{})})};
  req.onblocked=()=>{clearTimeout(timeout);abandoned=true;reject(new PilotError('UPGRADE_BLOCKED'))};
  req.onerror=()=>{clearTimeout(timeout);reject(new PilotError(reason||'UNAVAILABLE'))};
  req.onsuccess=()=>{clearTimeout(timeout);const db=req.result;if(abandoned){db.close();return}db.onversionchange=()=>db.close();if(STORES.some(s=>!db.objectStoreNames.contains(s))){db.close();reject(new PilotError('RECOVERY'));return}resolve(db)};
 })
}
function transact(db,mode,fn){return new Promise((resolve,reject)=>{
 let value,reason;let tx;try{tx=db.transaction(STORES,mode)}catch{db.close();reject(new PilotError('UNAVAILABLE'));return}
 const abort=e=>{reason=e instanceof PilotError?e:new PilotError('TRANSACTION_ABORT');try{tx.abort()}catch{}};
 const get=(store,id,callback)=>{const r=tx.objectStore(store).get(id);r.onsuccess=()=>{try{callback(r.result)}catch(e){abort(e)}}};
 tx.oncomplete=()=>{db.close();resolve(value)};tx.onabort=()=>{db.close();reject(reason||new PilotError(tx.error?.name==='QuotaExceededError'?'IDB_QUOTA':'TRANSACTION_ABORT'))};
 try{fn(tx,get,v=>{value=v},abort)}catch(e){abort(e)}
})}
function readAll(db){return transact(db,'readonly',(tx,_,done)=>{const data={};let remaining=STORES.length;for(const s of STORES){const r=tx.objectStore(s).getAll();r.onsuccess=()=>{data[s]=r.result;if(--remaining===0)done(data)}}})}
function checkAuthority(data,marker){
 const a=data.meta[0];if(!a){if(marker||STORES.slice(1).some(s=>data[s].length))fail('RECOVERY');return null}
 if(data.meta.length!==1||a.id!=='authority'||a.schema!==1||!safeId(a.dbId)||!object(a.witness)||!object(a.hashes)||!['ACTIVE','DIVERGED'].includes(a.state)||!Number.isSafeInteger(a.commit)||data.logs.length!==a.counts?.logs||data.extraction.length!==a.counts?.extraction||data.tombstones.length!==a.counts?.tombstones||marker&&marker.dbId!==a.dbId)fail('RECOVERY');
 if(data.logs.some(x=>!safeId(x.id)||!Number.isSafeInteger(x.rev)||x.rev<1||!object(x.body)||x.id!==x.body.id||!time(x.body.createdAt)||!time(x.body.startedAt))||data.extraction.some(x=>!safeId(x.id)||!object(x.body)||x.id!==x.body.id)||data.tombstones.some(x=>!safeId(x.id)||!time(x.at)||!['legacy-manifest','pilot'].includes(x.origin))||data.logs.some(x=>data.tombstones.some(t=>t.id===x.id)))fail('RECOVERY');
 return a;
}
function preserveDrift(tx,a,raw,done,abort){
 const store=tx.objectStore('divergence'),last=store.openCursor(null,'prev');
 last.onsuccess=()=>{try{
  if(!last.result||!same(last.result.value.raw,raw))store.add({observedAt:Date.now(),raw});
  if(a.state!=='DIVERGED')tx.objectStore('meta').put({...a,state:'DIVERGED'});
  done();
 }catch(e){abort(e)}};
}
async function recordDrift(dbId,raw){
 const db=await open();return transact(db,'readwrite',(tx,get,done,abort)=>get('meta','authority',a=>{
  if(!a||a.dbId!==dbId)return abort(new PilotError('RECOVERY'));
  preserveDrift(tx,a,raw,()=>done('DIVERGED'),abort);
 }))
}
export async function status(){
 try{guard();const marker=getMarker(),data=await readAll(await open(marker));const a=checkAuthority(data,marker);
 if(!a)return {state:'EMPTY'};
 if(!same(await hashes(a.witness),a.hashes))fail('RECOVERY');if(!marker){putMarker(a)}
 const observed=witness();if(a.state==='DIVERGED'||!same(observed,a.witness)){await recordDrift(a.dbId,observed);return {state:'DIVERGED',dbId:a.dbId,commit:a.commit}}
 return {state:a.state,dbId:a.dbId,commit:a.commit}
 }catch(e){return {state:e.code==='RECOVERY'?'RECOVERY':'UNAVAILABLE',reason:e.code||'UNAVAILABLE'}}
}
export async function activate(manifest,hooks={}){
 guard();if(getMarker()){const st=await status();fail(st.state==='RECOVERY'?'RECOVERY':'ALREADY_ACTIVATED')}
 const w1=witness(),validated=validate(w1,manifest),hash=await hashes(w1);
 if(hooks.beforeTransaction)await hooks.beforeTransaction();
 const db=await open();const dbId=crypto.randomUUID();
 const meta={id:'authority',dbId,schema:1,state:'ACTIVE',commit:0,manifest:structuredClone(manifest),witness:w1,hashes:hash,counts:{logs:validated.logs.length,extraction:validated.extraction.length,tombstones:validated.tombstones.length}};
 await transact(db,'readwrite',(tx,get,done,abort)=>{
  let remaining=STORES.length;const counts={};
  for(const s of STORES){const r=tx.objectStore(s).count();r.onsuccess=()=>{try{counts[s]=r.result;if(--remaining!==0)return;if(Object.values(counts).some(n=>n!==0))return abort(new PilotError('ALREADY_ACTIVATED'));const w2=witness();if(!same(w1,w2))return abort(new PilotError('SNAPSHOT_DIVERGED'));if(getMarker())return abort(new PilotError('ALREADY_ACTIVATED'));
    for(const body of validated.logs)tx.objectStore('logs').add({id:body.id,rev:1,body});for(const body of validated.extraction)tx.objectStore('extraction').add({id:body.id,body});for(const row of validated.tombstones)tx.objectStore('tombstones').add(row);tx.objectStore('meta').add(meta);
    if(hooks.injectQuotaAbort)return abort(new PilotError('IDB_QUOTA_INJECTED'));if(hooks.abortAfterWrite)return abort(new PilotError('TRANSACTION_ABORT'));done(true);
   }catch(e){abort(e)}}}
 });
 if(hooks.afterCommit)hooks.afterCommit();
 // Until the independent local marker verifies, no new edits are allowed. A lost
 // store before this point has no post-activation user changes to conceal.
 putMarker(meta);
 const w3=witness();if(!same(w1,w3)){await recordDrift(dbId,w3);return {state:'DIVERGED',dbId}}
 return {state:'ACTIVE',dbId};
}
async function mutate(fn){
 const st=await status();if(st.state!=='ACTIVE')fail(st.state==='DIVERGED'?'LEGACY_DIVERGED':st.state==='RECOVERY'?'RECOVERY':'NOT_ACTIVE');
 const marker=getMarker();if(!marker||marker.dbId!==st.dbId)fail('RECOVERY');
 const db=await open(marker);const result=await transact(db,'readwrite',(tx,get,done,abort)=>get('meta','authority',a=>{
  if(!a||a.dbId!==marker.dbId)return abort(new PilotError('RECOVERY'));
  const current=witness();if(a.state!=='ACTIVE'||!same(current,a.witness)){preserveDrift(tx,a,current,()=>done({error:'LEGACY_DIVERGED'}),abort);return}
  const finish=(newCounts,value)=>{tx.objectStore('meta').put({...a,commit:a.commit+1,counts:newCounts});done(value)};
  fn(tx,get,a,finish,abort)
 }));
 if(result?.error)fail(result.error);
 // A noncooperative legacy write after our last check cannot undo this committed
 // IDB mutation. Preserve both, detect divergence and report that we committed.
 const after=await status();return {...result,state:after.state};
}
export function changeNote(id,expectedRev,notes){if(!safeId(id)||!Number.isSafeInteger(expectedRev)||typeof notes!=='string')fail('BAD_INTENT');return mutate((tx,get,a,finish,abort)=>get('logs',id,row=>{if(!row||row.rev!==expectedRev)return abort(new PilotError('REV_CONFLICT'));const next={...row,rev:row.rev+1,body:{...row.body,notes}};tx.objectStore('logs').put(next);finish(a.counts,{rev:next.rev})}))}
export function deleteCup(id,expectedRev,at,hooks={}){if(!safeId(id)||!Number.isSafeInteger(expectedRev)||!time(at))fail('BAD_INTENT');return mutate((tx,get,a,finish,abort)=>get('logs',id,row=>{if(!row||row.rev!==expectedRev)return abort(new PilotError('REV_CONFLICT'));if(at<row.body.createdAt)return abort(new PilotError('STALE_TOMBSTONE'));get('tombstones',id,old=>{if(old)return abort(new PilotError('AMBIGUOUS_TOMBSTONES'));tx.objectStore('logs').delete(id);tx.objectStore('tombstones').add({id,at,origin:'pilot'});if(hooks.abortAfterWrite)return abort(new PilotError('TRANSACTION_ABORT'));finish({...a.counts,logs:a.counts.logs-1,tombstones:a.counts.tombstones+1},{deleted:id})})}))}
function faithfulJsonValue(value,seen=new Set()){
 if(value===null||typeof value==='boolean'||typeof value==='string')return;
 if(typeof value==='number'){if(!Number.isFinite(value)||Object.is(value,-0)||(Number.isInteger(value)&&!Number.isSafeInteger(value)))fail('RAW_FIDELITY');return}
 if(!value||typeof value!=='object'||seen.has(value))fail('RAW_FIDELITY');
 seen.add(value);
 const proto=Object.getPrototypeOf(value),array=Array.isArray(value);
 if(array?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)fail('RAW_FIDELITY');
 const keys=Reflect.ownKeys(value);
 if(array&&(keys.length!==value.length+1||keys.some(k=>k!=='length'&&(typeof k!=='string'||!/^([0-9]|[1-9][0-9]+)$/.test(k)||Number(k)>=value.length))))fail('RAW_FIDELITY');
 for(const k of keys){if(array&&k==='length')continue;const d=Object.getOwnPropertyDescriptor(value,k);if(typeof k!=='string'||!d||!d.enumerable||!Object.hasOwn(d,'value'))fail('RAW_FIDELITY');faithfulJsonValue(d.value,seen)}
 seen.delete(value)
}
export async function appendExtraction(body){if(!object(body)||!safeId(body.id)||!safeId(body.logId)||!object(body.cupAnchor))fail('BAD_INTENT');faithfulJsonValue(body);const raw=JSON.stringify(body);if(inspectRawJsonFidelity(raw)!=='ok')fail('RAW_FIDELITY');body=JSON.parse(raw);return mutate((tx,get,a,finish,abort)=>get('logs',body.logId,cup=>{if(!cup||cup.body.createdAt!==body.cupAnchor.createdAt||cup.body.startedAt!==body.cupAnchor.startedAt)return abort(new PilotError('ANCHOR_MISMATCH'));get('extraction',body.id,existing=>{if(existing)return abort(new PilotError('DUPLICATE_ID'));tx.objectStore('extraction').add({id:body.id,body:JSON.parse(raw)});finish({...a.counts,extraction:a.counts.extraction+1},{id:body.id})})}))}
async function captureEvidence(){
 // Read only the pilot's known synthetic keys, even when a foreign key or
 // controlling worker makes the environment untrusted. Never read arbitrary keys.
 guardOrigin();
 const st=await status();let current=null,marker=null,captureError;
 try{current=captureKnown();marker=localStorage.getItem(KEYS.marker)}catch(e){captureError=e.code||'LEGACY_READ_UNAVAILABLE'}
 if(st.state==='RECOVERY'||st.state==='UNAVAILABLE'||captureError){
  const evidence={state:st.state==='RECOVERY'?'RECOVERY':'UNAVAILABLE',reason:st.reason||captureError,legacyCurrent:current,marker,recoveryOnly:true,legacyCaptureAtomicWithIdb:false};
  try{evidence.idbUntrusted=await readAll(await open({dbId:'recovery-no-create',schema:1},true))}catch(e){evidence.idbReadError=e.code||'UNAVAILABLE'}
  return evidence;
 }
 try{
  const data=await readAll(await open(getMarker())),a=checkAuthority(data,getMarker());const matches=a?same(a.witness,current):null;
  return {state:a?(matches?a.state:'DIVERGED'):'EMPTY',authority:a,logs:data.logs,extraction:data.extraction,tombstones:data.tombstones,divergence:data.divergence,legacyCurrent:current,legacyMatchesWitness:matches,legacyCaptureAtomicWithIdb:false};
 }catch(e){
  const evidence={state:'RECOVERY',reason:e.code||'UNAVAILABLE',legacyCurrent:current,marker,recoveryOnly:true,legacyCaptureAtomicWithIdb:false};
  try{evidence.idbUntrusted=await readAll(await open({dbId:'recovery-no-create',schema:1},true))}catch(err){evidence.idbReadError=err.code||'UNAVAILABLE'}
  return evidence;
 }
}
export async function exportEvidence(){
 const evidence=await captureEvidence();
 // Distinct envelope; no ordinary backup collections at the root. The null
 // deleted field deliberately fails the current production backup parser's
 // validation before sanitization. Older permissive readers see no cups.
 return {app:'brewmate-pilot146-evidence',version:1,deleted:null,evidence};
}
