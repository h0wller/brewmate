import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digestPlan } from '../harness-bench/compare.mjs';

const plan = {version:1,baselineSha:'a'.repeat(40),candidateSha:'b'.repeat(40),pairs:[['t1','tuning','c'],['t2','tuning','d'],['h1','holdout','e']].map(([id,split,hex])=>({id,task:id,taskSha:hex.repeat(40),split,model:'fixture',environmentSha:'f'.repeat(40),tokenLimit:1000,wallMs:1000,order:'baseline-first'}))};
const approvedDigest = digestPlan(plan);
const context = {plan, approvedDigest};
function make(p,variant,n,tokens=10){
  const runId=`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const assignment={version:1,runId,issue:218,startedAt:'2026-01-01T00:00:00.000Z',pairId:p.id,variant,position:variant==='baseline'?1:2,planSha:approvedDigest,variantSha:plan[variant+'Sha'],taskSha:p.taskSha,model:p.model,environmentSha:p.environmentSha,tokenLimit:p.tokenLimit,wallMs:p.wallMs};
  const approvedAssignmentSha=createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(assignment).sort().map(k=>[k,assignment[k]])))).digest('hex');
  const metric={version:2,type:'metric',recordedAt:'2026-01-01T00:00:01.000Z',issue:218,reportedStatus:'DONE',runId,assignmentSha:approvedAssignmentSha,elapsedMs:100,inputTokens:tokens,outputTokens:5,toolCalls:1,reviewRounds:1,ownerInterventions:0};
  const identity={runId,assignmentSha:approvedAssignmentSha,finishedAt:'2026-01-01T00:00:02.000Z',outcome:'accepted',criticalRegression:false,evidenceSha:'1'.repeat(40)};
  return {assignment,approvedAssignmentSha,metric,identity};
}
const a=make(plan.pairs[0],'candidate',1), b=make(plan.pairs[1],'candidate',2,20);
const controls=[make(plan.pairs[0],'baseline',3),make(plan.pairs[1],'baseline',4),make(plan.pairs[2],'baseline',5),make(plan.pairs[2],'candidate',6)];
const cli=fileURLToPath(new URL('./bound-registry.mjs',import.meta.url));
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'bm-registry-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'qa.sqlite');
  function call(command,input=context){
    const p=spawnSync(process.execPath,[cli,command,path],{input:typeof input === 'string' ? input : JSON.stringify(input),encoding:'utf8',timeout:12000});
    assert.ifError(p.error);assert.ok(p.stdout, p.stderr);return {code:p.status,body:JSON.parse(p.stdout)};
  }
  return {path,call,init:()=>call('init'),ingest:runs=>call('ingest',{...context,runs}),report:()=>call('report')};
}
function initialized(t){const f=fixture(t);assert.equal(f.init().code,0);return f;}
function complete(r){assert.equal(r.code,0);assert.equal(r.body.status,'COMPLETE_NO_OBSERVED_REGRESSION');assert.equal(r.body.splits.tuning.observedRuns,4);assert.equal(r.body.splits.tuning.acceptance.candidate,2);assert.equal(r.body.splits.tuning.metrics.inputTokens.candidateTotal,30);assert.equal(r.body.splits.holdout.observedRuns,2);}
function conflict(r,reason){assert.equal(r.code,1);assert.equal(r.body.status,'CONFLICT');assert.equal(r.body.reason,reason);assert.equal(Object.hasOwn(r.body,'splits'),false);}
function error(r){assert.equal(r.code,2);assert.equal(r.body.status,'ERROR');assert.equal(Object.hasOwn(r.body,'splits'),false);}
function flip(x){return x && typeof x==='object' ? Object.fromEntries(Object.entries(x).reverse().map(([k,v])=>[k,flip(v)])):x;}

test('separate processes: exact and reordered replays count once in final report; all distinct runs survive',t=>{
  const f=initialized(t);assert.equal(f.ingest([a]).body.insertedRuns,1);
  const replay=f.ingest([flip(a),a]);assert.equal(replay.body.insertedRuns,0);assert.equal(replay.body.replayedRuns,2);
  assert.equal(f.ingest([b,...controls]).body.insertedRuns,5);const r=f.report();complete(r);assert.deepEqual(f.report(),r);
  assert.equal(f.ingest([a,b,...controls]).body.insertedRuns,0);assert.deepEqual(f.report(),r);
});
test('same ID with different metrics quarantines registry across process restart',t=>{
  const f=initialized(t);f.ingest([a,b,...controls]);complete(f.report());
  const r=f.ingest([{...a,metric:{...a.metric,inputTokens:99}}]);conflict(r,'RUN_ID_CONFLICT');assert.deepEqual(f.report(),r);assert.deepEqual(f.ingest([a]),r);
});
test('same ID reassigned to another slot cannot be counted; conflict rolls back other new records',t=>{
  const f=initialized(t);f.ingest([a]);const r=f.ingest([b,make(plan.pairs[1],'candidate',1,20)]);conflict(r,'RUN_ID_CONFLICT');assert.deepEqual(f.report(),r);
  // Inspect storage only to establish rollback, not as the counting oracle.
  const p=spawnSync(process.execPath,['-e',`const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);console.log(d.prepare('SELECT count(*) AS n FROM runs').get().n);d.close()`,f.path],{encoding:'utf8'});assert.equal(p.status,0);assert.equal(p.stdout.trim(),'1');
});
test('different IDs competing for one slot quarantine without a partial report',t=>{
  const f=initialized(t);const r=f.ingest([a,make(plan.pairs[0],'candidate',7)]);conflict(r,'SLOT_CONFLICT');assert.deepEqual(f.report(),r);
});
test('invalid later record does not commit earlier records; valid retry succeeds',t=>{
  const f=initialized(t);assert.equal(f.ingest([a]).code,0);error(f.ingest([b,{...controls[0],metric:{...controls[0].metric,inputTokens:-1}}]));
  const r=f.report();assert.equal(r.code,1);assert.equal(r.body.splits.tuning.observedRuns,1);assert.equal(f.ingest([b,...controls]).body.insertedRuns,5);complete(f.report());
});
test('missing database does not auto-create, existing database cannot be reinitialized, plan is pinned',t=>{
  const f=fixture(t);error(f.report());assert.equal(existsSync(f.path),false);assert.equal(f.init().code,0);f.ingest([a]);error(f.init());
  const changed={...plan,candidateSha:'9'.repeat(40)};error(f.call('report',{plan:changed,approvedDigest:digestPlan(changed)}));assert.equal(f.report().body.splits.tuning.observedRuns,1);
});
test('concurrent exact replay is serialized and neither writer loses legitimate runs',async t=>{
  const f=initialized(t);
  const run=runs=>new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,[cli,'ingest',f.path],{stdio:['pipe','pipe','pipe']});let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.stdin.on('error',reject);p.on('close',code=>{try{assert.ok(out,err);resolve({code,body:JSON.parse(out)});}catch(e){reject(e);}});p.stdin.end(JSON.stringify({...context,runs}));
  });
  const results=await Promise.all([run([a,b]),run([a,...controls])]);assert.deepEqual(results.map(x=>x.code),[0,0]);assert.equal(results.reduce((n,x)=>n+x.body.insertedRuns,0),6);assert.equal(results.reduce((n,x)=>n+x.body.replayedRuns,0),1);complete(f.report());
});


test('exact signed zero JSON replay survives persistence normalization',t=>{
  const f=initialized(t);
  const raw=JSON.stringify({...context,runs:[a]}).replace('"ownerInterventions":0','"ownerInterventions":-0');
  assert.equal(f.call('ingest',raw).body.insertedRuns,1);
  assert.equal(f.call('ingest',raw).body.replayedRuns,1);
  assert.equal(f.report().body.splits.tuning.observedRuns,1);
});
test('changed final timestamp is a conflict even when comparator row is unchanged',t=>{
  const f=initialized(t);f.ingest([a]);
  conflict(f.ingest([{...a,identity:{...a.identity,finishedAt:'2026-01-01T00:00:03.000Z'}}]),'RUN_ID_CONFLICT');
  assert.equal(f.report().body.status,'CONFLICT');
});
test('malformed retained record fails closed rather than reporting a partial snapshot',t=>{
  const f=initialized(t);f.ingest([a,b,...controls]);complete(f.report());
  const p=spawnSync(process.execPath,['-e',`const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.prepare('UPDATE runs SET supplied=? WHERE run_id=?').run('{}',process.argv[2]);d.close()`,f.path,a.assignment.runId],{encoding:'utf8'});assert.equal(p.status,0);error(f.report());error(f.ingest([a]));
});
test('non-finite numeric JSON cannot normalize into a valid unknown counter',t=>{
  const f=initialized(t);
  const raw=JSON.stringify({...context,runs:[a]}).replace('"inputTokens":10','"inputTokens":1e999');
  error(f.call('ingest',raw));assert.equal(f.report().body.splits.tuning.observedRuns,0);
});
