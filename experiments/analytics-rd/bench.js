import {makeRows,plain,normalized} from './projection.js';
const measure=async f=>{const t=performance.now();const value=await f();return {value,ms:performance.now()-t}};
const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];
globalThis.runBenchmark=async (engine)=>{
 const boot=await measure(async()=>{
  if(engine==='plain')return {load(rows){this.rows=rows},query(){return plain(this.rows)},close(){}};
  if(engine==='arquero')return (await import('./arquero-engine.js')).open();
  if(engine==='duckdb')return (await import('./duckdb-engine.js')).open();
  if(engine==='sqlrooms')return (await import('./sqlrooms-engine.js')).open();
  throw Error('engine');
 });
 const conn=boot.value,out=[];
 try {
  for(const n of [100,1000,10000,100000]){
   const rows=makeRows(n),expected=JSON.stringify(normalized(plain(rows)));
   const load=await measure(()=>conn.load(rows));
   const samples=[];
   for(let j=0;j<7;j++){
    const result=await measure(async()=>normalized(await conn.query()));
    if(JSON.stringify(result.value)!==expected)throw Error('RESULT MISMATCH '+engine+' '+n+' '+JSON.stringify(result.value.slice(0,2)));
    if(j>1)samples.push(result.ms);
   }
   out.push({rows:n,load_ms:load.ms,query_median_ms:median(samples),query_samples_ms:samples,groups:JSON.parse(expected).length,parity:true});
  }
 } finally {await conn.close()}
 const resources=performance.getEntriesByType('resource').map(e=>({path:new URL(e.name).pathname,transfer_bytes:e.transferSize,decoded_bytes:e.decodedBodySize}));
 const result={engine,boot_ms:boot.ms,results:out,resources};
 document.querySelector('#result').textContent=JSON.stringify(result,null,2);return result;
}
