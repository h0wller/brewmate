import {readFileSync} from 'node:fs'
import {fields} from './core.mjs'
const data=JSON.parse(readFileSync(process.argv[2]||'evidence.json','utf8'));
const manifest=JSON.parse(readFileSync(new URL('./fixtures/manifest.json',import.meta.url),'utf8'));
const median=values=>{const a=[...values].sort((a,b)=>a-b),mid=Math.floor(a.length/2);return a.length?a.length%2?a[mid]:(a[mid-1]+a[mid])/2:null}
const p95=values=>{const a=[...values].sort((a,b)=>a-b);return a.length?a[Math.ceil(a.length*.95)-1]:null}
const round=v=>v===null?null:Math.round(v*10)/10;
const by=[];
for(const impl of new Set(data.rows.map(r=>r.impl)))for(const engine of new Set(data.rows.map(r=>r.engine)))for(const phase of ['cold','warm','offline']){
 const all=data.rows.filter(r=>r.impl===impl&&r.engine===engine&&r.phase===phase);
 if(!all.length)continue;
 const ok=all.filter(r=>r.status==='ok');
 const counts={correct:0,wrong:0,missing:0,'false-fill':0,'absent-correct':0,unavailable:0};
 let edits=0,chars=0,expected=0;
 for(const r of all){
  const exp=manifest.find(f=>f.id===r.id).expected;expected+=fields.filter(f=>exp[f]).length;
  if(r.status!=='ok'){counts.unavailable+=5;continue;}
  for(const s of Object.values(r.fieldScores))counts[s.grade]++;
  edits+=r.textScore.edits;chars+=r.textScore.chars;
 }
 const times=key=>ok.map(r=>r[key]).filter(Number.isFinite);
 by.push({impl,engine,phase,attempted:all.length,ok:ok.length,errors:all.length-ok.length,medianMs:round(median(times('totalMs'))),p95Ms:round(p95(times('totalMs'))),prepMedianMs:round(median(times('prepMs'))),ocrMedianMs:round(median(times('ocrMs'))),parserMedianMs:round(median(times('parserMs'))),candidateInitMedianMs:round(median(ok.map(r=>r.rawResult.initMs).filter(Number.isFinite))),expectedPresent:expected,fieldGrades:counts,cerEdits:edits,cerChars:chars,microCER:chars?edits/chars:null});
}
const hashes={};for(const r of data.rows.filter(r=>r.status==='ok'))(hashes[r.impl+' '+r.id]??=new Set()).add(r.jpegHash)
console.log(JSON.stringify({aggregates:by,pairsWithSameJpeg:Object.values(hashes).filter(s=>s.size===1).length,pairs:Object.keys(hashes).length,negative:data.negative,runnerError:data.runnerError??null,outside:data.outside,offlineServerRequests:data.browser.map(b=>({impl:b.impl,model:b.model,requests:b.offlineServerRequests}))},null,2))
