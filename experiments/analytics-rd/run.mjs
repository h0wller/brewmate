import {chromium,webkit} from 'playwright';
import {writeFile,readdir,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createServer} from 'node:http';
import {resolve,basename,extname} from 'node:path';
const dist=resolve('dist');
const assets=new Set(await readdir(resolve(dist,'assets')));
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname;
 const name=basename(path);
 const local=path==='/'?resolve(dist,'index.html'):path==='/assets/'+name&&assets.has(name)?resolve(dist,'assets',name):null;
 if(!local){res.writeHead(404);res.end();return}
 try{const size=(await stat(local)).size;const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.wasm':'application/wasm'}[extname(local)]??'application/octet-stream';res.writeHead(200,{'Content-Type':type,'Content-Length':size,'Cache-Control':'no-store'});createReadStream(local).pipe(res)}catch{res.writeHead(500);res.end()}
});
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
const origin='http://127.0.0.1:'+server.address().port;
process.on('SIGINT',()=>{server.close();process.exitCode=130});
const all=[];
const selected=process.argv.slice(2);
try { for(const [browserName,lib] of [['chromium',chromium],['webkit',webkit]]){
 if(selected.length&&!selected.includes(browserName)&&!selected.some(x=>x.startsWith(browserName+':')))continue;
 const browser=await lib.launch({headless:true});
 try {
  for(const engine of ['plain','arquero','duckdb','sqlrooms']){
   if(selected.some(x=>x.includes(':'))&&!selected.includes(browserName+':'+engine)&&!selected.includes(browserName))continue;
   const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
   const blocked=[],errors=[],requests=[];
   await context.route('**/*',async r=>{
    const url=r.request().url();
    if(url.startsWith(origin+'/')||url.startsWith('blob:'))return r.continue();
    blocked.push(url);return r.abort();
   });
   const page=await context.newPage();
   page.on('pageerror',e=>errors.push(String(e)));
   page.on('request',req=>requests.push(req.url()));
   try{
    await page.goto(origin+'/',{waitUntil:'networkidle'});
    await page.waitForFunction(()=>typeof globalThis.runBenchmark==='function');
    const result=await page.evaluate(engine=>globalThis.runBenchmark(engine),engine);
    if(blocked.length)throw Error('Network attempt: '+blocked.join(','));
    if(errors.length)throw Error('Browser page error: '+errors.join('; '));
    all.push({browser:browserName,browserVersion:browser.version(),...result,blocked,errors,requests});
    console.log(JSON.stringify({browser:browserName,engine,boot_ms:result.boot_ms,results:result.results}));
   }catch(error){all.push({browser:browserName,engine,error:String(error),blocked,errors,requests});console.error(browserName,engine,String(error))}
   finally{await context.close();await writeFile('results.json',JSON.stringify(all,null,2))}
  }
 }finally{await browser.close()}
}
} finally { await new Promise(ok=>server.close(ok)) }
if(all.some(x=>x.error))process.exitCode=1;
