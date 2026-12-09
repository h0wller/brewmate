// Synthetic research only. No application data or migration.
(()=>{
 const stores=['rows','markers'],key=(kind,id)=>[kind,id]
 const req=r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)})
 const open=()=>new Promise((ok,fail)=>{const r=indexedDB.open('brewmate-qa-131-synthetic',1);r.onupgradeneeded=()=>{for(const s of stores)r.result.createObjectStore(s,{keyPath:['kind','id']})};r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);r.onblocked=()=>fail(new Error('blocked'))})
 async function tx(mode,fn){
  const db=await open(),t=db.transaction(stores,mode)
  const done=new Promise((ok,fail)=>{t.oncomplete=()=>ok();t.onabort=()=>fail(t.error||new DOMException('Aborted','AbortError'))})
  done.catch(()=>{})
  try{const result=await fn(t.objectStore('rows'),t.objectStore('markers'));await done;return result}
  catch(e){try{t.abort()}catch{}await done.catch(()=>{});throw e}finally{db.close()}
 }
 const conflict=()=>{throw new Error('conflict')}
 const guard=async(r,m,k,rev)=>{const x=await req(r.get(k)),d=await req(m.get(k));if(!x||d||x.revision!==rev)conflict();return x}
 const validate=x=>{if(!x||typeof x.kind!=='string'||!x.kind||typeof x.id!=='string'||!x.id||!Number.isSafeInteger(x.revision)||x.revision<1)throw new Error('invalid fixture')}
 const attempt=async f=>{try{return await f()}catch(e){if(e.message==='conflict')return {status:'conflict'};throw e}}
 window.spike={
 seed:(rows,markers)=>tx('readwrite',async(r,m)=>{for(const x of rows){validate(x);await req(r.add(x))}for(const x of markers){validate(x);await req(m.add(x))}}),
 snapshot:()=>tx('readonly',async(r,m)=>({rows:await req(r.getAll()),markers:await req(m.getAll())})),
 edit:(kind,id,rev,patch)=>attempt(()=>tx('readwrite',async(r,m)=>{
  const old=await guard(r,m,key(kind,id),rev),row={...old,revision:rev+1}
  for(const k of ['title','favorite'])if(Object.hasOwn(patch,k))row[k]=patch[k]
  validate(row);await req(r.put(row));return {status:'committed',row}
 })),
 remove:async(kind,id,rev,failAt,splitControl)=>{
  let markerRequestSucceeded=false,rowRequestSucceeded=false
  const injected=()=>{throw new Error('injected-abort')}
  const writeMarker=async(r,m)=>{await guard(r,m,key(kind,id),rev);const d={kind,id,revision:rev+1};validate(d);await req(m.put(d));markerRequestSucceeded=true}
  try{
   if(splitControl){await tx('readwrite',writeMarker);if(failAt==='marker')injected()}
   else await tx('readwrite',async(r,m)=>{await writeMarker(r,m);if(failAt==='marker')injected();await req(r.delete(key(kind,id)));rowRequestSucceeded=true;if(failAt==='row')injected()})
   return {status:'committed',markerRequestSucceeded,rowRequestSucceeded}
  }catch(e){if(e.message==='injected-abort')return {status:'aborted',markerRequestSucceeded,rowRequestSucceeded};if(e.message==='conflict')return {status:'conflict'};throw e}
 },
 importFresh:async(incoming)=>{let completedAdds=0;try{
  await tx('readwrite',async(r,m)=>{for(const x of incoming){validate(x);const k=key(x.kind,x.id);if(await req(r.get(k))||await req(m.get(k)))conflict();await req(r.add(x));completedAdds++}})
  return {status:'committed',completedAdds}
 }catch(e){if(e.message==='conflict')return {status:'conflict',completedAdds};throw e}}
 }
})()
