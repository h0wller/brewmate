import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { fields } from './metrics.mjs'
// Safe-to-review aggregate: no source paths, label IDs, raw text, values,
// per-image hashes or file bytes. Keep the underlying evidence local.
export function summarizePrivate(report) {
  const corpus=report.corpus
  if(!corpus || !['real','synthetic'].includes(corpus.kind) || corpus.count!==corpus.labels?.length || !Array.isArray(report.rows)) throw Error('Not a private pilot report')
  const ids=new Set(corpus.labels.map(l=>l.id)), records=new Map(), engines=['fresh','retained']
  if(ids.size!==corpus.count) throw Error('Duplicate corpus ids')
  for(const row of report.rows){
    if(!ids.has(row.id)||!engines.includes(row.engine)||!['cold','warm','offline'].includes(row.phase)) throw Error('Unexpected row')
    const key=JSON.stringify([row.impl,row.engine,row.phase,row.repeat,row.id]);if(records.has(key))throw Error('Duplicate trial');records.set(key,row)
  }
  const browsers=report.requestedBrowsers??[...new Set(report.browser?.map(x=>x.impl)??[])];
  if(!Number.isInteger(report.warmRepeats)||report.warmRepeats<1||report.warmRepeats>10||new Set(browsers).size!==browsers.length||browsers.some(b=>!['chromium','webkit'].includes(b)))throw Error('Invalid run matrix');const groups=[];let paired=0,mismatched=0,unpaired=0,missing=0
  const lookup=(impl,engine,phase,repeat,id)=>records.get(JSON.stringify([impl,engine,phase,repeat,id]));
  const phases=Array.from({length:report.warmRepeats},(_,repeat)=>['warm',repeat,[...ids]]);phases.unshift(['cold',0,[...ids].slice(0,1)]);phases.push(['offline',0,[...ids]])
  const expected=new Set();
  for(const impl of browsers)for(const [phase,repeat,phaseIds] of phases)for(const id of phaseIds){
    for(const engine of engines)expected.add(JSON.stringify([impl,engine,phase,repeat,id]));
    const a=lookup(impl,'fresh',phase,repeat,id),b=lookup(impl,'retained',phase,repeat,id);missing+=Number(!a)+Number(!b)
    if(a?.status==='ok'&&b?.status==='ok'){paired++;if(a.jpegHash!==b.jpegHash||a.rawResult?.text!==b.rawResult?.text||JSON.stringify(a.fields)!==JSON.stringify(b.fields))mismatched++}else unpaired++
  }
  if([...records.keys()].some(key=>!expected.has(key)))throw Error('Unexpected trial outside declared run matrix');
  const quantile=(a,p)=>a.length?a[Math.max(0,Math.ceil(a.length*p)-1)]:null
  for(const impl of browsers)for(const engine of engines)for(const phase of ['cold','warm','offline']){
    const rows=report.rows.filter(r=>r.impl===impl&&r.engine===engine&&r.phase===phase),ok=rows.filter(r=>r.status==='ok'),times=ok.map(r=>r.totalMs).filter(Number.isFinite).sort((a,b)=>a-b)
    const counts={correct:0,wrong:0,missing:0,'false-fill':0,'absent-correct':0,ambiguousFilled:0,ambiguousBlank:0};let chars=0,edits=0
    for(const row of ok){const label=corpus.labels.find(l=>l.id===row.id);for(const field of fields){const grade=row.fieldScores?.[field]?.grade;if(label.fieldStates[field]==='ambiguous'){if(grade==='false-fill')counts.ambiguousFilled++;else if(grade==='absent-correct')counts.ambiguousBlank++;else throw Error('Unexpected ambiguous grade')}else if(Object.hasOwn(counts,grade)&&!grade.startsWith('ambiguous'))counts[grade]++;else throw Error('Invalid grade')}
      if(label.textComplete&&row.textScore?.chars>0){chars+=row.textScore.chars;edits+=row.textScore.edits}
    }
    const medianMs=times.length?(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2:null
    groups.push({impl,engine,phase,attempted:rows.length,successful:ok.length,failed:rows.length-ok.length,medianMs,p95Ms:quantile(times,.95),fieldCounts:counts,cer:chars?edits/chars:null})
  }
  const offlineRequests=report.browser?.reduce((n,b)=>n+(b.offlineServerRequests?.length??0),0)??0
  const pageErrors=report.browser?.reduce((n,b)=>n+(b.pageErrors?.length??0),0)??0
  return {kind:corpus.kind,labelCount:corpus.count,scriptCounts:Object.fromEntries(['ru','en','mixed'].map(s=>[s,corpus.labels.filter(l=>l.script===s).length])),conditionCounts:Object.fromEntries([...new Set(corpus.labels.flatMap(l=>l.conditions))].map(c=>[c,corpus.labels.filter(l=>l.conditions.includes(c)).length])),browsers,groups,paired,mismatched,unpaired,missing,offlineRequests,pageErrors,externalRequestCount:report.outside?.length??0,runnerFailed:!!report.runnerError,releaseGate:'NOT EVALUATED — physical device, real corpus provenance, independent review and worker lifecycle required'}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const summary=summarizePrivate(JSON.parse(await readFile(process.argv[2]??'private-pilot/evidence.json','utf8')));console.log(JSON.stringify(summary,null,2))
}
