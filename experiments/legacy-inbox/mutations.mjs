import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
const here=dirname(fileURLToPath(import.meta.url))
const original=readFileSync(join(here,'inbox.mjs'),'utf8')
const variants=[
  ['unsticky-conflict','F02','status:stronger(state.status,observedStatus)','status:observedStatus'],
  ['repeat-masks-conflict','F02','snapshotId,isRepeat,observedStatus,reasons,disposition','snapshotId,isRepeat,observedStatus:isRepeat?"SAME_OBSERVED":observedStatus,reasons,disposition'],
  ['equal-timestamp-drops-conflict','F03','if (previous && !isDeepStrictEqual(previous,row))','if (previous && previous.updatedAt!==row.updatedAt)'],
  ['property-order-false-conflict','real 44c1735 order-only','if (previous && !isDeepStrictEqual(previous,row))','if (previous && !equal(previous,row))'],
  ['discard-raw-versions','F12','v.domain===entry.domain && v.raw===entry.raw','v.domain===entry.domain'],
  ['utf8-replacement-collision','UTF-16 raw fidelity',"Buffer.from(raw,'utf16le')","Buffer.from(raw,'utf8')"],
  ['tombstone-last-value-only','observed tombstone facts','fact.id===cupId&&fact.at===at','fact.id===cupId'],
  ['unsafe-autoapply','F13',"status:stronger(state.status,observedStatus),completeness:'observed-only',autoApply:false","status:stronger(state.status,observedStatus),completeness:'observed-only',autoApply:true"],
  ['capture-excluded-key','F15','for (const domain of DOMAINS) {','for (const domain of Object.keys(rawByDomain)) {'],
]
const temp=mkdtempSync(join(tmpdir(),'bm146-inbox-mutations-'))
const dest=join(temp,'experiments','legacy-inbox'),pilot=join(temp,'experiments','pilot-146')
mkdirSync(dest,{recursive:true});mkdirSync(pilot,{recursive:true})
copyFileSync(join(here,'inbox.test-node.mjs'),join(dest,'inbox.test-node.mjs'))
copyFileSync(join(here,'../pilot-146/raw-fidelity.mjs'),join(pilot,'raw-fidelity.mjs'))
const evidence=[]
try {
  for(const [name,pattern,from,to] of variants) {
    assert.equal(original.split(from).length,2,'Mutation must hit exactly one site: '+name)
    writeFileSync(join(dest,'inbox.mjs'),original.replace(from,to))
    const result=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern',pattern,join(dest,'inbox.test-node.mjs')],{encoding:'utf8',timeout:10000})
    const log=result.stdout+'\n'+result.stderr
    const targeted=log.split('\n').find(line=>line.startsWith('not ok ')&&line.includes(pattern))
    const caught=result.status===1&&Boolean(targeted)&&!result.error&&/AssertionError|TypeError/.test(log)
    evidence.push({name,pattern,caught,exit:result.status,targeted:targeted??null,log})
    console.log(name,caught?'CAUGHT':'NOT CAUGHT')
    assert(caught,'Expected semantic failure, not incidental runner failure: '+name)
  }
  // Positive collision probe: force both hashes equal but keep exact raw refs;
  // the evidence must still retain two distinct raw versions and snapshots.
  const hashLine="return h.update(raw===null ? Buffer.of(0) : Buffer.concat([Buffer.of(1),Buffer.from(raw,'utf16le')])).digest('hex')"
  assert.equal(original.split(hashLine).length,2)
  const forced=original.replace(hashLine,"return '0'.repeat(64)")
  writeFileSync(join(dest,'inbox.mjs'),forced)
  const collision=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern','exact raw collision guard',join(dest,'inbox.test-node.mjs')],{encoding:'utf8',timeout:10000,env:{...process.env,FORCE_HASH_COLLISION:'1'}})
  const collisionLog=collision.stdout+'\n'+collision.stderr
  const collisionPassed=collision.status===0&&/ok .+exact raw collision guard/.test(collisionLog)&&!collision.error
  evidence.push({name:'forced-hash-collision',positive:true,passed:collisionPassed,exit:collision.status,log:collisionLog})
  assert(collisionPassed,'Distinct raw evidence must survive equal hashes')
  console.log('forced-hash-collision PASS')
} finally {
  rmSync(temp,{recursive:true,force:true})
  const path=process.env.MUTATION_EVIDENCE
  if(path)writeFileSync(path,JSON.stringify(evidence,null,2))
}
console.log(evidence.filter(x=>x.caught).length+' / '+variants.length+' mutations caught; 1 collision probe passed')
