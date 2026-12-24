const {chromium,webkit}=require('playwright')
const fs=require('node:fs/promises')
const assert=require('node:assert/strict')
const http=require('node:http')
const path=require('node:path')
const root=path.join(__dirname,'dist');
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.png':'image/png','.wasm':'application/wasm','.onnx':'application/octet-stream','.gz':'application/gzip'};
const logs=[]; let networkClosed=false;
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 const route=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
 const p=path.resolve(root,'.'+route);
 logs.push({route,blocked:networkClosed});
 if(networkClosed){res.writeHead(503,{'Cache-Control':'no-store'});return res.end('Offline gate');}
 if(req.method!=='GET'||(!p.startsWith(root+path.sep))){res.writeHead(400);return res.end();}
 try{
  const b=await fs.readFile(p);
  res.writeHead(200,{'Content-Type':mime[path.extname(p)]||'application/octet-stream','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data:; style-src 'self' 'unsafe-inline'"});
  res.end(b);
 }catch{res.writeHead(404);res.end()}
});
const fixtures=['explicit-en','explicit-ru','mixed','unknown','conflict','glare-small'];
const repeats=Number(process.env.WARM_REPEATS||2);
const savePath=process.env.EVIDENCE||path.join(__dirname,'evidence.json');
const report={runAt:new Date().toISOString(),fixtureType:'synthetic only',warmRepeats:repeats,mode:'fresh worker each label both engines, versioned experiment cache with single-thread ORT WASM; production Tesseract exact source; localhost secure context',browser:[],rows:[],negative:[],outside:[]};
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 const engines=process.env.BROWSERS?.split(',')||['chromium','webkit'];
 for(const impl of engines){
  const kind=impl==='chromium'?chromium:webkit;
  const executablePath=process.env[impl.toUpperCase()+'_EXECUTABLE'];
  const b=await kind.launch({...(executablePath?{executablePath}:{}),...(impl==='chromium'?{args:['--no-sandbox']}: {})});
  try {
   // Alternating engine order across browsers to reduce simple warm CPU/order bias.
   const models=impl==='chromium'?['fresh','retained']:['retained','fresh'];
   for(const model of models){
    const c=await b.newContext({viewport:{width:390,height:844},serviceWorkers:'allow'});
    try{
     const p=await c.newPage();const pageErrors=[];
     c.on('request',req=>{const u=new URL(req.url());if(u.origin!==origin&&u.protocol!=='blob:'&&u.protocol!=='data:')report.outside.push(req.url())});
     p.on('pageerror',err=>pageErrors.push(String(err)));
     await p.goto(origin);await p.waitForFunction(()=>window.ready,{},{timeout:20000});
     const runtime=await p.evaluate(()=>({ua:navigator.userAgent,secure:isSecureContext,isolated:crossOriginIsolated,hardwareConcurrency:navigator.hardwareConcurrency,sw:!!navigator.serviceWorker.controller,wasm:typeof WebAssembly}));
     report.browser.push({impl,version:b.version(),model,runtime});
     async function one(fixture,phase,repeat){
      await p.selectOption('#engine',model);await p.selectOption('#fixture',fixture);
      await p.evaluate(()=>{window.last=null});await p.click('#run');await p.waitForFunction(()=>window.last!==null,{},{timeout:65000})
      const r=await p.evaluate(()=>window.last);
      report.rows.push({impl,phase,repeat,...r});
      console.log(impl,model,phase,fixture,r.status,Math.round(r.totalMs||0),r.error?.slice(0,200)||r.textScore.cer, r.fields);
      await fs.writeFile(savePath,JSON.stringify(report,null,2));
      return r;
     }
     await one('explicit-en','cold',0);
     for(let k=0;k<repeats;k++)for(const f of fixtures)await one(f,'warm',k);
     const logCount=logs.length;
     networkClosed=true;
     await c.setOffline(true);
     // Warm assets/fixture; no reload or initial installation offline. Test all fixtures.
     for(const f of fixtures)await one(f,'offline',0);
     await c.setOffline(false);
     networkClosed=false;
     report.browser.at(-1).offlineServerRequests=logs.slice(logCount);
     report.browser.at(-1).pageErrors=pageErrors;
     if(model==='retained'){
      await p.click('#dispose');await p.waitForFunction(()=>window.disposed);
      report.browser.at(-1).disposed=await p.evaluate(()=>window.disposed);
     }
    }finally{networkClosed=false;await c.close();}
   }
   // Browser lifecycle tests are actual Tesseract workers, started by UI.
   const neg=await b.newContext({viewport:{width:390,height:844},serviceWorkers:'allow'});
   try {
    const p=await neg.newPage(); const errors=[];
    neg.on('request',req=>{const u=new URL(req.url());if(u.origin!==origin&&u.protocol!=='blob:'&&u.protocol!=='data:')report.outside.push(req.url())});
    p.on('pageerror',err=>errors.push(String(err)));
    await p.goto(origin);await p.waitForFunction(()=>window.ready,{},{timeout:20000});
    await p.click('#negative');
    await p.waitForFunction(()=>Array.isArray(window.negatives),{},{timeout:180000});
    const rows=await p.evaluate(()=>window.negatives);
    report.negative.push(...rows.map(n=>({impl,...n})));
    report.negativePageErrors??={};report.negativePageErrors[impl]=errors;
    console.log(impl,'lifecycle',JSON.stringify(rows,null,2))
    await fs.writeFile(savePath,JSON.stringify(report,null,2));
   }finally{await neg.close();}
  }finally{await b.close();}
  await fs.writeFile(savePath,JSON.stringify(report,null,2));
 }
 assert.equal(report.outside.length,0);
 assert.equal(report.negative.length,engines.length*6);
 assert(report.negative.every(n=>n.pass),JSON.stringify(report.negative.filter(n=>!n.pass)));
 assert(Object.values(report.negativePageErrors).every(a=>a.length===0),JSON.stringify(report.negativePageErrors));

}
main().catch(e=>{report.runnerError=String(e.stack??e);console.error(e);process.exitCode=1;return fs.writeFile(savePath,JSON.stringify(report,null,2))}).finally(()=>server.close())
