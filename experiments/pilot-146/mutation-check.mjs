import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const mutations=[
 ['late witness before readwrite rejects',"a.state!=='ACTIVE'||!same(current,a.witness)","a.state!=='ACTIVE'"],
 ['absent IDB cannot be recreated with marker',"if(marker){reason='RECOVERY';req.transaction.abort();return}",""],
 ['nonempty store refuses initial activation',"if(Object.values(counts).some(n=>n!==0))return abort(new PilotError('ALREADY_ACTIVATED'));",""],
 ['witness hash tamper rejected',"if(!same(await hashes(a.witness),a.hashes))fail('RECOVERY');",""],
 ['authority dbId changes before write transaction',"if(!a||a.dbId!==marker.dbId)return abort(new PilotError('RECOVERY'));","if(!a)return abort(new PilotError('RECOVERY'));"],
 ['injected blocked request has explicit reason',"req.onblocked=()=>{clearTimeout(timeout);abandoned=true;reject(new PilotError('UPGRADE_BLOCKED'))};",""],
 ['injected versionchange closes live connection',"db.onversionchange=()=>db.close();",""],
];
const base=process.cwd(), original=await fs.readFile(join(base,'pilot.mjs'),'utf8'), temp=await fs.mkdtemp(join(base,'mutation-copy-')),results=[];
try{
 for(const f of ['check.mjs','fixtures.mjs','index.html','page.mjs','raw-fidelity.mjs','server.mjs'])await fs.copyFile(join(base,f),join(temp,f));
 for(const [name,from,to] of mutations){
  assert.equal(original.split(from).length,2,name+' mutation must target exactly one location');
  await fs.writeFile(join(temp,'pilot.mjs'),original.replace(from,to));
  const result=spawnSync(process.execPath,['check.mjs'],{cwd:temp,env:{...process.env,PILOT_CASE:name,PILOT_QA_PATH:'mutation-result.json'},encoding:'utf8',timeout:45000});
  const qa=JSON.parse(await fs.readFile(join(temp,'mutation-result.json'),'utf8'));
  const caught=result.status===1&&qa.complete&&qa.executed===2&&qa.failed===2&&qa.results.every(x=>x.name.endsWith(' '+name)&&x.pass===false);
  results.push({name,caught,exit:result.status,qa});
  console.log(name,caught?'CAUGHT':'NOT CAUGHT');
 }
}finally{await fs.rm(temp,{recursive:true,force:true});await fs.writeFile('mutation-qa.json',JSON.stringify(results,null,2))}
assert.equal(results.filter(x=>x.caught).length,mutations.length)
