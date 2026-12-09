// Research fixture only: immutable raw captures; no authority or migration API.
(()=>{
 const keys=['brewmate.recipes.v1','brewmate.deleted.v1']
 const raw=()=>Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)]))
 const req=r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)})
 const open=()=>new Promise((ok,fail)=>{
  const r=indexedDB.open('brewmate-qa-131-captures',1)
  r.onupgradeneeded=()=>r.result.createObjectStore('captures',{keyPath:'id'})
  r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);r.onblocked=()=>fail(new Error('blocked'))
 })
 async function tx(mode,fn){
  const db=await open(),t=db.transaction('captures',mode)
  const done=new Promise((ok,fail)=>{t.oncomplete=()=>ok();t.onabort=()=>fail(t.error||new DOMException('Aborted','AbortError'))})
  done.catch(()=>{})
  try{const result=await fn(t.objectStore('captures'));await done;return result}
  catch(e){try{t.abort()}catch{}await done.catch(()=>{});throw e}finally{db.close()}
 }
 async function read(id){
  const result=await tx('readonly',s=>req(s.get(id)))
  if(!result)throw new Error('missing capture')
  return result
 }
 window.captureLab={
  raw,
  capture:async id=>{
   if(typeof id!=='string'||!id)throw new Error('missing id')
   const record={id,slots:raw()}
   await tx('readwrite',s=>req(s.add(record)))
   return record
  },
  read,
  diagnose:async id=>{
   const capture=await read(id),current=raw()
   const changed=keys.filter(k=>current[k]!==capture.slots[k])
   return {changed,diagnosticMatch:changed.length===0,canPromote:false,reason:changed.length?'source-diverged':'no-authority-fence'}
  }
 }
})()
