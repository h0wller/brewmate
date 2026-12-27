import {readLabelOnDevice} from '../../src/ai/localLabelOcr.ts'
import {prepareLabelImage} from '../../src/ai/image.ts'
import {localLabelFields} from '../../src/ai/localLabelText.ts'
import {scoreText,scoreFields} from './metrics.mjs'
import {createRetainedReader} from './retained.mjs'
import {makeTesseractWorker} from './tesseract-adapter.mjs'
const manifest=await (await fetch('/fixtures/manifest.json')).json();
const fixture=document.querySelector('#fixture'),engine=document.querySelector('#engine'),button=document.querySelector('#run'),abort=document.querySelector('#abort'),out=document.querySelector('#result'),dispose=document.querySelector('#dispose'),negative=document.querySelector('#negative')
for(const f of manifest){const o=document.createElement('option');o.value=f.id;o.textContent=f.id;fixture.append(o)}
await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));
const reader=createRetainedReader({factory:makeTesseractWorker})
window.ready=true;
let ctrl=null,pending=false;
const sha=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data))).map(x=>x.toString(16).padStart(2,'0')).join('');
async function fileFor(id){
 const f=manifest.find(s=>s.id===id);if(!f)throw Error('Unknown fixture');
 const raw=await (await fetch(f.url)).arrayBuffer();
 return {f,file:new File([raw],id+(f.mime==='image/jpeg'?'.jpg':'.png'),{type:f.mime??'image/png'})};
}
async function run(id,which,signal){
 const {f,file}=await fileFor(id);const start=performance.now();
 try{
  const jpeg=await prepareLabelImage(file),prepMs=performance.now()-start;
  const ocrStart=performance.now();
  const rawResult=which==='fresh'?{text:await readLabelOnDevice(jpeg,signal)}:await reader.read(jpeg,signal);
  const ocrMs=performance.now()-ocrStart;
  const t=performance.now(),fields=localLabelFields(rawResult.text),parserMs=performance.now()-t,totalMs=performance.now()-start;
  const jpegHash=await sha(new TextEncoder().encode(jpeg));
  return {id,engine:which,status:'ok',jpegHash,prepMs,ocrMs,parserMs,totalMs,rawResult,fields,fieldScores:scoreFields(f.expected,fields),textScore:f.textComplete===false?null:scoreText(f.text,rawResult.text),readerStatus:which==='retained'?reader.status():null};
 }catch(e){return {id,engine:which,status:'error',name:e?.name,error:String(e?.message??e)+'\n'+String(e?.stack??''),totalMs:performance.now()-start,readerStatus:which==='retained'?reader.status():null};}
}
button.onclick=async()=>{
 if(pending)return;
 pending=true;button.disabled=true;abort.disabled=false;out.textContent='Working…';
 ctrl=new AbortController();
 try{const result=await run(fixture.value,engine.value,ctrl.signal);window.last=result;out.textContent=JSON.stringify(result,null,2)}
 finally{pending=false;button.disabled=false;abort.disabled=true;ctrl=null;}
};
abort.onclick=()=>ctrl?.abort();
dispose.onclick=async()=>{await reader.dispose();window.disposed=reader.status();}
window.addEventListener('pagehide',()=>{void reader.dispose()},{once:true});
const check=(condition,msg)=>{if(!condition)throw Error(msg)};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function rejectResult(p,expect){
 let rejected=false, caught;
 try{await p}catch(e){rejected=true;caught=e}
 check(rejected,'UNEXPECTED_SUCCESS');
 const m=String(caught?.name)+':'+String(caught?.message??caught);check(expect.test(m),'wrong rejection '+m);return m;
}
async function waitUntil(fn,ms=20000){
 const t=performance.now();while(!fn()){if(performance.now()-t>ms)throw Error('WAIT_TIMEOUT');await sleep(20);}
}
async function lifecycleChecks(){
 const en=await prepareLabelImage((await fileFor('explicit-en')).file),ru=await prepareLabelImage((await fileFor('explicit-ru')).file);
 const expectedEN=await readLabelOnDevice(en,new AbortController().signal),expectedRU=await readLabelOnDevice(ru,new AbortController().signal);
 const results=[];
 async function item(name,fn){try{const data=await fn();results.push({name,pass:true,...data})}catch(e){results.push({name,pass:false,error:String(e?.message??e)+'\n'+String(e?.stack??'')})}}
 function observed({gateFirst=false}={}){
  const gate=Promise.withResolvers();let created=0;const actual=[],terminated=[];
  const factory=async err=>{
   const id=++created,w=await makeTesseractWorker(err);actual.push({id,w});
   const wrapped={...w,terminate:async()=>{terminated.push(id);return w.terminate()}};
   if(gateFirst&&id===1)await gate.promise;
   return wrapped;
  };
  return {factory,gate,actual,terminated};
 }
 // Actual createWorker begins before abort; its successful late handle is held
 // by an experiment-only gate so we can deterministically deliver it after next read.
 await item('cancel-init-and-late-real-worker',async()=>{
  const obs=observed({gateFirst:true});const started=Promise.withResolvers();
  let r=createRetainedReader({factory:obs.factory,onPhase:e=>{if(e.phase==='init-started'&&e.generation===1)started.resolve();}});
  try{
   const c=new AbortController(),first=r.read(en,c.signal), rejected=rejectResult(first,/AbortError/);
   await started.promise;await sleep(20);check(r.status().busy,'init already done');c.abort();const rejection=await rejected;
   check(r.status().current===null,'retired slot still current');
   const next=await r.read(ru);check(next.text===expectedRU&&next.generation===2,'next raw differs');
   await waitUntil(()=>obs.actual.some(x=>x.id===1));obs.gate.resolve();await waitUntil(()=>obs.terminated.includes(1));
   check(!obs.terminated.includes(2),'old abort killed newer worker');
   check((await r.read(en)).text===expectedEN,'after late init reused raw differs');
   return {rejection,nextGeneration:next.generation,terminatedBeforeDispose:[...obs.terminated],status:r.status()};
  }finally{obs.gate.resolve();await r.dispose();}
 });
 // Recognition is invoked on a real initialized worker, then user cancellation.
 await item('cancel-real-recognition-and-repeat',async()=>{
  const obs=observed();let hook=null;
  const r=createRetainedReader({factory:obs.factory,onPhase:e=>{if(e.phase==='recognize-started')hook?.(e)}});
  try{
   await r.read(en);const started=Promise.withResolvers();hook=started.resolve;
   const c=new AbortController(),pending=r.read(ru,c.signal),rejected=rejectResult(pending,/AbortError/);
   await started.promise;await sleep(15);check(r.status().busy,'recognize finished before cancel');c.abort();const rejection=await rejected;
   check(obs.terminated.includes(1),'cancel did not terminate current worker');
   hook=null;const next=await r.read(en);check(next.text===expectedEN&&next.generation===2,'fresh repeat differs');
   check((await r.read(ru)).text===expectedRU,'reuse after cancel differs');
   return {rejection,nextGeneration:next.generation,terminatedBeforeDispose:[...obs.terminated],status:r.status()};
  }finally{await r.dispose();}
 });
 await item('concurrent-read-BUSY-no-cross-request',async()=>{
  const obs=observed();let hook=null;
  const r=createRetainedReader({factory:obs.factory,onPhase:e=>{if(e.phase==='recognize-started')hook?.(e)}});
  try{
   await r.read(en);const started=Promise.withResolvers();hook=started.resolve;
   const first=r.read(ru);await started.promise;const rejection=await rejectResult(r.read(en),/OCR_BUSY/);
   check((await first).text===expectedRU,'busy request corrupted previous output');hook=null;
   check((await r.read(en)).text===expectedEN,'next output differs');check(r.status().created===1,'concurrent second worker created');
   return {rejection,status:r.status()};
  }finally{await r.dispose();}
 });
 // A short caller deadline invokes the same combined signal path as 45s timeout.
 await item('real-recognition-timeout-and-recreate',async()=>{
  const obs=observed();let hook=null;
  const r=createRetainedReader({factory:obs.factory,onPhase:e=>{if(e.phase==='recognize-started')hook?.(e)}});
  try{
   await r.read(en);
   const started=Promise.withResolvers();hook=started.resolve;
   const c=new AbortController(),p=r.read(ru,c.signal),rejected=rejectResult(p,/TimeoutError/);
   await started.promise;const deadline=AbortSignal.timeout(10);
   deadline.addEventListener('abort',()=>c.abort(deadline.reason),{once:true});
   const rejection=await rejected;check(obs.terminated.includes(1),'timeout did not terminate current');
   hook=null;const next=await r.read(en);check(next.text===expectedEN&&next.generation===2,'timeout repeat differs');
   return {rejection,nextGeneration:next.generation,status:r.status()};
  }finally{await r.dispose();}
 });
 await item('real-bad-image-action-error-recreate',async()=>{
  const obs=observed(),r=createRetainedReader({factory:obs.factory});
  try{
   await r.read(en);
   const rejection=await rejectResult(r.read('data:image/jpeg;base64,AA=='),/Error|error|image|Image/);
   check(obs.terminated.includes(1),'engine error did not retire handle');const next=await r.read(ru);
   check(next.generation===2&&next.text===expectedRU,'next after error differs');
   return {rejection,nextGeneration:next.generation,status:r.status()};
  }finally{await r.dispose();}
 });
 // Synthetic native event on actual worker: separate from real bad image action above.
 await item('injected-native-error-event-idle-recreates',async()=>{
  const obs=observed(),r=createRetainedReader({factory:obs.factory});
  try{
   await r.read(en);const raw=obs.actual[0].w.raw;check(raw?.dispatchEvent,'native v7 worker field unavailable');
   raw.dispatchEvent(new ErrorEvent('error',{message:'injected native error'}));
   await waitUntil(()=>obs.terminated.includes(1));const next=await r.read(ru);
   check(next.generation===2&&next.text===expectedRU,'native error repeat differs');
   return {nextGeneration:next.generation,status:r.status(),injectedEvent:true};
  }finally{await r.dispose();}
 });
 return results;
}
negative.onclick=async()=>{
 if(pending)return;
 pending=true;negative.disabled=true;out.textContent='Lifecycle checks…';
 try {window.negatives=await lifecycleChecks();out.textContent=JSON.stringify(window.negatives,null,2)}
 catch(e){window.negatives=[{pass:false,error:String(e?.message??e)+'\n'+String(e?.stack??'')}]}
 finally{pending=false;negative.disabled=false}
};
