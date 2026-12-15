import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const load = name => readFile('qa-evidence/'+name+'/timings.json','utf8').then(JSON.parse)
const [a,b] = await Promise.all([load('baseline'),load('candidate')])
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]
const summary = x => {
  assert.equal(x.runs.length,5)
  assert(x.negative && x.firstEverOfflineVision?.offline?.documentFromSW)
  assert.equal(x.attemptedExternal.length,0)
  return Object.fromEntries([
    ['onlineNavMs', x.runs.map(r=>r.online.navigationMs)],
    ['offlineNavMs', x.runs.map(r=>r.offline.navigationMs)],
    ['onlineLaunchMs', x.runs.map(r=>r.online.launchMs)],
    ['offlineLaunchMs', x.runs.map(r=>r.offline.launchMs)],
    ['onlineBenchMs', x.runs.map(r=>r.online.routes.visionMs)],
    ['offlineBenchMs', x.runs.map(r=>r.offline.routes.visionMs)],
    ['initialJsDecoded', x.runs.map(r=>r.online.javascript.reduce((s,j)=>s+j.decodedBodySize,0))],
    ['initialJsTransfer', x.runs.map(r=>r.online.javascript.reduce((s,j)=>s+j.transferSize,0))],
  ].map(([k,v])=>[k,{samples:v,median:median(v)}]))
}
const before=summary(a),after=summary(b)
assert(a.runs.every(r=>!r.online.controlled) && b.runs.every(r=>!r.online.controlled), 'initial SW control differs')
const reduction = k => 100*(before[k].median-after[k].median)/before[k].median
console.log(JSON.stringify({before,after,decodedReductionPct:reduction('initialJsDecoded'),transferReductionPct:reduction('initialJsTransfer')},null,2))
assert(reduction('initialJsDecoded')>=1 && reduction('initialJsTransfer')>=1,'NO-GO: initial JS reduction below 1% in either metric')
