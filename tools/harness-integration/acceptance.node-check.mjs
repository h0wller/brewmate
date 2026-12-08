import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestPlan, compare } from '../harness-bench/compare.mjs';
import { convert } from './metric-to-run.mjs';

const sha = c => c.repeat(40);
const cli = (name, args, data, cwd) => {
  const p = spawnSync(process.execPath, [fileURLToPath(new URL(name, import.meta.url)), ...args], {
    input: typeof data === 'string' ? data : JSON.stringify(data), encoding: 'utf8', cwd, timeout: 10000,
  });
  assert.equal(p.error, undefined); assert.equal(p.signal, null);
  return { code: p.status, data: JSON.parse(p.stdout) };
};
function fixture() {
  const pair = (id, split, ch, order) => ({ id, task: id, taskSha: sha(ch), split, model: 'fixture-model', environmentSha: sha('b'), tokenLimit: 1000, wallMs: 60000, order });
  const plan = { version: 1, baselineSha: sha('c'), candidateSha: sha('d'), pairs: [pair('tune','tuning','a','baseline-first'), pair('held','holdout','f','candidate-first')] };
  const approvedDigest = digestPlan(plan);
  const input = (p, variant, metrics = {}, outcome = 'accepted') => {
    const r = cli('../harness-v2/pilot.mjs', ['metric'], { issue: 218, status: 'DONE', elapsedMs: 20, inputTokens: 10, outputTokens: 5, ...metrics });
    assert.equal(r.code, 0);
    return { plan, approvedDigest, metric: r.data, identity: { issue: 218, pairId: p.id, variant, position: p.order === variant + '-first' ? 1 : 2, planSha: approvedDigest, variantSha: plan[variant + 'Sha'], taskSha: p.taskSha, model: p.model, environmentSha: p.environmentSha, tokenLimit: p.tokenLimit, wallMs: p.wallMs, outcome, criticalRegression: false, evidenceSha: sha('e') } };
  };
  return { plan, approvedDigest, input };
}

test('actual P0 metric records convert into complete paired comparison, including both run orders', () => {
  const f = fixture();
  const rows = f.plan.pairs.flatMap(p => ['baseline','candidate'].map(v => convert(f.input(p,v))));
  const result = compare(f.plan, rows, f.approvedDigest);
  assert.equal(result.status, 'COMPLETE_NO_OBSERVED_REGRESSION');
  assert.equal(result.splits.holdout.metrics.elapsedMs.delta, 0);
  assert.equal(result.splits.tuning.metrics.toolCalls.baselineTotal, null);
  assert.ok(!('reportedStatus' in rows[0]) && !('issue' in rows[0]));
});
test('reported DONE never overrides independent failure, and unknown token data stays unknown', () => {
  const f = fixture();
  const row = convert(f.input(f.plan.pairs[1], 'candidate', { inputTokens: null }, 'failed'));
  assert.equal(row.outcome, 'failed'); assert.equal(row.inputTokens, null);
  const rows = [row, convert(f.input(f.plan.pairs[1], 'baseline'))];
  assert.equal(compare(f.plan,rows,f.approvedDigest).status,'QUALITY_REGRESSION');
});
test('rejects mismatched issue, supplied extra fields, wrong plan digest, missing or negative metrics', () => {
  const f = fixture(); const x = f.input(f.plan.pairs[0],'baseline');
  for (const patch of [ {identity:{...x.identity,issue:219}}, {identity:{...x.identity,notes:'secret'}}, {metric:{...x.metric,raw:'secret'}}, {approvedDigest:'0'.repeat(64)}, {metric:{...x.metric,inputTokens:-1}}, {identity:{...x.identity,model:'different'}} ]) {
    assert.throws(() => convert({...x,...patch}));
  }
  const {outputTokens, ...rest} = x.metric; assert.equal(outputTokens, 5);
  assert.throws(() => convert({...x,metric:rest}));
});
test('CLI returns sanitized errors without echoing private input', () => {
  const f = fixture(); const x = f.input(f.plan.pairs[0],'baseline');
  const valid = cli('./metric-to-run.mjs',[],x); assert.equal(valid.code,0); assert.equal(valid.data.pairId,'tune');
  const bad = cli('./metric-to-run.mjs',[],{...x,raw:'PRIVATE'}); assert.equal(bad.code,2); assert.deepEqual(bad.data,{status:'ERROR',reason:'INVALID_INPUT_OR_RUN'});
  assert.equal(cli('./metric-to-run.mjs',[],'x'.repeat(1024*1024+1)).code,2);
});
test('real Git checkpoint and resume detect drift; loop warning cannot override gate or judge', t => {
  const root = mkdtempSync(join(tmpdir(),'bm-integration-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  git('init','-b','pilot');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  writeFileSync(join(root,'allowed.txt'),'base');git('add','.');git('commit','-m','base');const base=git('rev-parse','HEAD');
  writeFileSync(join(root,'allowed.txt'),'changed');git('commit','-am','change');const head=git('rev-parse','HEAD');
  const contract={issue:218,branch:'pilot',base,allowedPaths:['allowed.txt'],requiredChecks:['unit']};
  const evidence={head,checks:[{id:'unit',head,exitCode:0}],judge:{head,verdict:'PASS'}};
  const p=(cmd,input)=>cli('../harness-v2/pilot.mjs',[cmd],input,root);
  const checkpoint=p('checkpoint',{contract,stage:'review',evidence});assert.equal(checkpoint.code,0);
  assert.equal(p('resume',{contract,checkpoint:checkpoint.data}).code,0);
  const events=[1,2,3].map(seq=>({seq,state:'a'.repeat(64),action:'b'.repeat(64),kind:'read',outcome:'succeeded'}));
  const warning=cli('../harness-loop/detect.mjs',[],events);assert.equal(warning.data.status,'WARN');
  assert.equal(p('gate',{contract,evidence}).code,0);
  writeFileSync(join(root,'allowed.txt'),'dirty');
  assert.equal(p('resume',{contract,checkpoint:checkpoint.data}).code,1);
  assert.equal(p('gate',{contract,evidence}).code,1);
  git('restore','allowed.txt');
  assert.equal(p('gate',{contract,evidence:{...evidence,judge:{head,verdict:'FAIL'}}}).code,1);
});
