// Synthetic recovery-envelope research. Not a product backup, parser or authority API.
(()=>{
 const fixed=['recipes','cupping','beans','logs','deleted','grindchecks','photo-grind-profiles','dial-in-profiles','grinder','extraction-records'].map(s=>'brewmate.'+s+'.v1')
 const prefix='brewmate.active-brew.v1:'
 const exact=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k))
 const digest=async payload=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload))))).map(x=>x.toString(16).padStart(2,'0')).join('')
 const slot=key=>{try{const raw=localStorage.getItem(key);return raw===null?{key,state:'absent'}:{key,state:'present',raw}}catch{return {key,state:'unreadable'}}}
 async function capture(mode,sourceBuild){
  if(!['legacy','integration'].includes(mode))throw new Error('mode')
  const extra=slot(fixed[9]),unexpectedExtraction=mode==='legacy'&&extra.state!=='absent'
  let draftKeys=[],enumerationComplete=true
  try{const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i));if(keys.some(k=>k===null)||new Set(keys).size!==keys.length)enumerationComplete=false;draftKeys=[...new Set(keys.filter(k=>k?.startsWith(prefix)))].sort()}catch{enumerationComplete=false}
  const slots=[...fixed.slice(0,9).map(slot),...(mode==='integration'||unexpectedExtraction?[extra]:[]),...draftKeys.map(slot)]
  const payload={version:1,mode,sourceBuild,unexpectedExtraction,enumerationComplete,complete:enumerationComplete&&slots.every(s=>s.state!=='unreadable'),atomicSource:false,canPromote:false,slots}
  return {payload,sha256:await digest(payload)}
 }
 async function verify(e){
  if(!exact(e,['payload','sha256']))throw new Error('envelope')
  const p=e.payload
  if(!exact(p,['version','mode','sourceBuild','unexpectedExtraction','enumerationComplete','complete','atomicSource','canPromote','slots'])||p.version!==1||!['legacy','integration'].includes(p.mode)||typeof p.sourceBuild!=='string'||!/^[0-9a-f]{40}$/.test(p.sourceBuild)||typeof p.enumerationComplete!=='boolean'||typeof p.unexpectedExtraction!=='boolean'||typeof p.complete!=='boolean'||p.atomicSource!==false||p.canPromote!==false||!Array.isArray(p.slots))throw new Error('manifest')
  if(await digest(p)!==e.sha256)throw new Error('digest mismatch')
  if(p.mode==='integration'&&p.unexpectedExtraction)throw new Error('inventory mismatch')
  const base=fixed.slice(0,p.mode==='integration'||p.unexpectedExtraction?10:9)
  const keys=p.slots.map(s=>s?.key),drafts=keys.slice(base.length)
  if(JSON.stringify(keys.slice(0,base.length))!==JSON.stringify(base)||drafts.some(k=>typeof k!=='string'||!k.startsWith(prefix))||JSON.stringify(drafts)!==JSON.stringify([...new Set(drafts)].sort()))throw new Error('inventory mismatch')
  for(const s of p.slots){
   if(s.state==='present'){if(!exact(s,['key','state','raw'])||typeof s.raw!=='string')throw new Error('slot')}
   else if(!['absent','unreadable'].includes(s.state)||!exact(s,['key','state']))throw new Error('slot')
  }
  if(p.mode==='legacy'&&p.unexpectedExtraction&&p.slots[9].state==='absent')throw new Error('inventory mismatch')
  if(p.complete!==(p.enumerationComplete&&p.slots.every(s=>s.state!=='unreadable')))throw new Error('completeness')
 }
 const req=r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)})
 const open=()=>new Promise((ok,fail)=>{const r=indexedDB.open('brewmate-qa-131-envelope',1);r.onupgradeneeded=()=>r.result.createObjectStore('envelopes');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);r.onblocked=()=>fail(new Error('blocked'))})
 async function tx(mode,fn){
  const db=await open(),t=db.transaction('envelopes',mode)
  const done=new Promise((ok,fail)=>{t.oncomplete=()=>ok();t.onabort=()=>fail(t.error||new DOMException('Aborted','AbortError'))});done.catch(()=>{})
  try{const result=await fn(t.objectStore('envelopes'));await done;return result}catch(e){try{t.abort()}catch{}await done.catch(()=>{});throw e}finally{db.close()}
 }
 async function store(id,e){await verify(e);await tx('readwrite',s=>req(s.add(e,id)))}
 async function read(id){const e=await tx('readonly',s=>req(s.get(id)));if(!e)throw new Error('missing envelope');return e}
 function download(e){const url=URL.createObjectURL(new Blob([JSON.stringify(e)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='recovery-research.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 const input=document.createElement('input');input.type='file';input.accept='.json';input.setAttribute('aria-label','Recovery research file')
 const status=document.createElement('output');status.id='import-status'
 input.onchange=async()=>{try{await store('recovered',JSON.parse(await input.files[0].text()));status.textContent='stored'}catch{status.textContent='refused'}}
 document.body.append(input,status)
 window.recoveryLab={capture,store,read,download}
})()
