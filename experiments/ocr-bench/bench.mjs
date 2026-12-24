import {readLabelOnDevice} from '../../src/ai/localLabelOcr.ts'
import {prepareLabelImage} from '../../src/ai/image.ts'
import {localLabelFields} from '../../src/ai/localLabelText.ts'
import {scoreText,scoreFields} from './core.mjs'
const manifest=await (await fetch('/fixtures/manifest.json')).json();
const fixture=document.querySelector('#fixture'),engine=document.querySelector('#engine'),button=document.querySelector('#run'),abort=document.querySelector('#abort'),out=document.querySelector('#result')
for(const f of manifest){const o=document.createElement('option');o.value=f.id;o.textContent=f.id;fixture.append(o)}
// Explicit lab-only cache. Wait for worker control so cold timings include actual
// asset fetch/cache writes; no network upload. Doesn't prove production PWA behavior.
await navigator.serviceWorker.register('/sw.js');
await navigator.serviceWorker.ready;
if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));
window.ready=true;
let ctrl=null,pending=false;
const sha=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data))).map(x=>x.toString(16).padStart(2,'0')).join('');
function ppRead(jpeg,signal){
  return new Promise((resolve,reject)=>{
    const start=performance.now();
    const parts=jpeg.split(',');
    const raw=Uint8Array.from(atob(parts[1]),s=>s.charCodeAt(0));
    const blob=new Blob([raw],{type:'image/jpeg'});
    const w=new Worker('/runtime/worker.mjs',{type:'module'});
    let done=false;
    const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);w.terminate();error?reject(error):resolve({...result,workerWholeMs:performance.now()-start});};
    const cancel=()=>finish(Error('ABORTED'));const timer=setTimeout(()=>finish(Error('TIMEOUT_45000')),45000);
    if(signal.aborted){cancel();return;}
    signal.addEventListener('abort',cancel,{once:true});
    w.onerror=e=>finish(Error(e.message));
    w.onmessage=e=>e.data.error?finish(Error(e.data.error)):finish(null,e.data.result);
    w.postMessage({id:1,blob});
  });
}
async function run(id,which,signal){
  const f=manifest.find(s=>s.id===id);if(!f)throw Error('Unknown fixture');
  const raw=await (await fetch(f.url)).arrayBuffer();
  const file=new File([raw],id+'.png',{type:'image/png'});
  const start=performance.now();
  let jpeg;
  try{
    jpeg=await prepareLabelImage(file);
    const prepMs=performance.now()-start;
    const ocrStart=performance.now();
    const rawResult=which==='tess'?{text:await readLabelOnDevice(jpeg,signal)}:await ppRead(jpeg,signal);
    const ocrMs=performance.now()-ocrStart;
    const parserStart=performance.now(); const fields=localLabelFields(rawResult.text);
    const parserMs=performance.now()-parserStart;
    const totalMs=performance.now()-start;
    const jpegHash=await sha(new TextEncoder().encode(jpeg));
    return {id,engine:which,status:'ok',jpegHash,prepMs,ocrMs,parserMs,totalMs,rawResult,fields,fieldScores:scoreFields(f.expected,fields),textScore:scoreText(f.text,rawResult.text)};
  }catch(e){return {id,engine:which,status:'error',error:String(e?.message??e)+'\n'+String(e?.stack??''),totalMs:performance.now()-start};}
}
button.onclick=async()=>{
 if(pending)return;
 pending=true;button.disabled=true;abort.disabled=false;out.textContent='Working…';
 ctrl=new AbortController();
 try{const result=await run(fixture.value,engine.value,ctrl.signal);window.last=result;out.textContent=JSON.stringify(result,null,2)}
 finally{pending=false;button.disabled=false;abort.disabled=true;ctrl=null;}
};
abort.onclick=()=>ctrl?.abort();
window.benchRun=(id,engine)=>run(id,engine,new AbortController().signal);
