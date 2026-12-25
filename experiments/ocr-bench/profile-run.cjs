const {chromium,webkit}=require('playwright')
const fs=require('node:fs/promises')
const path=require('node:path')
const http=require('node:http')
const assert=require('node:assert/strict')
const root=path.join(__dirname,'profile-dist'), mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.png':'image/png','.wasm':'application/wasm','.gz':'application/gzip'};
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1'),p=path.resolve(root,'.'+url.pathname);
 if(req.method!=='GET'||!p.startsWith(root+path.sep)){res.writeHead(400);return res.end();}
 try{res.writeHead(200,{'Content-Type':mime[path.extname(p)]||'application/octet-stream','Cache-Control':'no-store'});res.end(await fs.readFile(p))}
 catch{res.writeHead(404);res.end()}
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port; const result=[];
 for(const impl of ['chromium','webkit']){
  const executablePath=process.env[impl.toUpperCase()+'_EXECUTABLE'];
  const b=await (impl==='chromium'?chromium:webkit).launch({...executablePath?{executablePath}:{},...(impl==='chromium'?{args:['--no-sandbox']}:{})});
  try {
   const p=await b.newPage({viewport:{width:390,height:844},serviceWorkers:'allow'});await p.goto(origin+'/profile.html');await p.waitForFunction(()=>window.ready)
   for(let i=0;i<3;i++){
    await p.click('#profile');await p.waitForFunction(i=>window.rows.length>i||window.profileError,i,{timeout:100000});
    const err=await p.evaluate(()=>window.profileError);if(err)throw Error(err);
    const r=await p.evaluate(i=>window.rows[i],i);assert(r.productionTextEqual);result.push({impl,phase:i?'warm':'cold',...r});console.log(result.at(-1));
   }
  }finally{await b.close()}
 }
 await fs.writeFile(process.env.PROFILE_EVIDENCE||path.join(__dirname,'profile-evidence.json'),JSON.stringify(result,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
