import {profileBaseline} from './profile-baseline.mjs'
import {prepareLabelImage} from '../../src/ai/image.ts'
import {readLabelOnDevice} from '../../src/ai/localLabelOcr.ts'
import {localLabelFields} from '../../src/ai/localLabelText.ts'
await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));
const bytes=await(await fetch('/fixtures/explicit-en.png')).arrayBuffer();
const file=new File([bytes],'explicit-en.png',{type:'image/png'});
window.ready=true;window.rows=[];
document.querySelector('#profile').onclick=async()=>{
 const b=document.querySelector('#profile');b.disabled=true;
 try{
  const start=performance.now();const jpeg=await prepareLabelImage(file);const prepMs=performance.now()-start;
  const r=await profileBaseline(jpeg,new AbortController().signal);const t=performance.now();localLabelFields(r.text);const parserMs=performance.now()-t;
  const row={...r,prepMs,parserMs,totalMs:performance.now()-start};
  // Separate non-timed direct production call confirms output equality.
  const prod=await readLabelOnDevice(jpeg,new AbortController().signal);row.productionTextEqual=prod===r.text;
  window.rows.push(row);document.querySelector('#result').textContent=JSON.stringify(window.rows,null,2);
 } catch(e){window.profileError=String(e?.message??e)+'\n'+String(e?.stack??'');}
 finally{b.disabled=false;}
};
