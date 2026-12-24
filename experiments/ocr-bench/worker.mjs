import * as ort from '/ort/ort.wasm.min.mjs'
import { decodeCTC, components, mergeRows } from './core.mjs'

ort.env.wasm.numThreads = 1
ort.env.wasm.proxy = false
ort.env.wasm.wasmPaths = new URL('/ort/', location.origin).href
const PIN = {
  dict:'6a332348432451c66bd84cac06b4b474fe32742b2b9fd5891263d64f98c68c14',
  det: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
  rec: 'b3018ef2b09a0250b6e0c8e871c927098363e5fd4df890cc68e8358eb0aaf1bd',
}
const CACHE = 'bm-ocr446-models-v1';
async function verifiedBytes(name) {
  const url = new URL('/models/'+name+(name==='dict'?'.json':'.onnx'), location.origin);
  const c = await caches.open(CACHE);
  const cached = await c.match(url);
  const res = cached ?? await fetch(url, {cache:'no-store'});
  if (!res.ok) throw Error('MODEL_HTTP_'+res.status);
  const bytes = await res.arrayBuffer();
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
  if (sha !== PIN[name]) { await c.delete(url); throw Error('MODEL_SHA256_MISMATCH_'+name); }
  if (!cached) await c.put(url,new Response(bytes,{headers:{'content-type':'application/octet-stream'}}));
  return bytes;
}
let sessions,dict;
async function init(){
  const start = performance.now();
  const [detBytes,recBytes,dictBytes] = await Promise.all(['det','rec','dict'].map(verifiedBytes));
  dict=JSON.parse(new TextDecoder().decode(dictBytes));
  if(dict.length!==517||new Set(dict).size!==517)throw Error('BAD_DICT');
  const fetched=performance.now();
  const opts={executionProviders:['wasm'],graphOptimizationLevel:'all'};
  const det=await ort.InferenceSession.create(detBytes,opts);
  try {
    const rec=await ort.InferenceSession.create(recBytes,opts);
    sessions={det,rec};
    return {assetsMs:fetched-start,sessionMs:performance.now()-fetched,det:{inputs:det.inputMetadata,outputs:det.outputMetadata},rec:{inputs:rec.inputMetadata,outputs:rec.outputMetadata}};
  } catch(e){await det.release();throw e;}
}
function tensorFrom(canvas, w,h,kind){
  const px=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data;
  const n=w*h, t=new Float32Array(3*n);
  const m=[.485,.456,.406],sd=[.229,.224,.225];
  for(let i=0;i<n;i++)for(let c=0;c<3;c++){
    const v=px[4*i+2-c]/255; // BGR per official inference.yml
    t[c*n+i]=kind==='det'?(v-m[c])/sd[c]:(v-.5)/.5;
  }
  return new ort.Tensor('float32',t,[1,3,h,w]);
}
async function run(blob) {
  const initStart=performance.now();
  const initInfo=sessions?null:await init();
  const initEnd=performance.now();
  const bitmap=await createImageBitmap(blob);
  try {
    const max=960, scale=max/Math.max(bitmap.width,bitmap.height);
    const dw=Math.max(32,Math.round(bitmap.width*scale/32)*32);
    const dh=Math.max(32,Math.round(bitmap.height*scale/32)*32);
    const detCanvas=new OffscreenCanvas(dw,dh);
    detCanvas.getContext('2d').drawImage(bitmap,0,0,dw,dh);
    const t0=performance.now();
    const input=tensorFrom(detCanvas,dw,dh,'det');
    let t1=performance.now();
    const out=(await sessions.det.run({[sessions.det.inputNames[0]]:input}))[sessions.det.outputNames[0]];
    const t2=performance.now();
    const [n,c,h,w]=out.dims;
    if(n!==1||c!==1||out.data.length!==w*h)throw Error('DET_OUTPUT_SHAPE_'+out.dims);
    const lines=mergeRows(components(out.data,w,h),w,h);
    out.dispose(); input.dispose();
    const t3=performance.now();
    const results=[];
    let recPrepMs=0,recInferenceMs=0,recDecodeMs=0;
    for(const box of lines){
      let t=performance.now();
      const x=box.x0/w*bitmap.width,y=box.y0/h*bitmap.height,sw=(box.x1-box.x0)/w*bitmap.width,sh=(box.y1-box.y0)/h*bitmap.height;
      const rh=48, rw=Math.max(1,Math.min(3200,Math.ceil(rh*sw/sh))),pad=Math.max(320,rw);
      const canvas=new OffscreenCanvas(pad,rh),ctx=canvas.getContext('2d',{willReadFrequently:true});
      // PP rec padding is zero AFTER [-1,1] normalization; fill middle gray then exact zero.
      ctx.fillStyle='rgb(128,128,128)';ctx.fillRect(0,0,pad,rh);
      ctx.drawImage(bitmap,x,y,sw,sh,0,0,rw,rh);
      const it=tensorFrom(canvas,pad,rh,'rec');
      for(let channel=0;channel<3;channel++)for(let row=0;row<rh;row++)it.data.fill(0,channel*rh*pad+row*pad+rw,channel*rh*pad+(row+1)*pad);
      recPrepMs+=performance.now()-t; t=performance.now();
      const rt=(await sessions.rec.run({[sessions.rec.inputNames[0]]:it}))[sessions.rec.outputNames[0]];
      recInferenceMs+=performance.now()-t; t=performance.now();
      try { results.push({...decodeCTC(rt.data,rt.dims,dict),box}); } finally {rt.dispose();it.dispose();}
      recDecodeMs+=performance.now()-t;
    }
    return {text:results.map(r=>r.text).filter(Boolean).join('\n'),results,initMs:initEnd-initStart,initInfo,detShape:[n,c,h,w],inputShape:[1,3,dh,dw],detPrepMs:t1-t0,detInferenceMs:t2-t1,detPostMs:t3-t2,recPrepMs,recInferenceMs,recDecodeMs};
  }finally{bitmap.close();}
}
let busy=false;
self.onmessage=async({data})=>{
  if(busy){self.postMessage({id:data.id,error:'BUSY'});return;}
  busy=true;
  try { const result=await run(data.blob);self.postMessage({id:data.id,result}); }
  catch(e){self.postMessage({id:data.id,error:String(e?.message??e)+'\n'+String(e?.stack??'')});}
  finally{busy=false;}
};
