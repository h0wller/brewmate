import { readFile,writeFile,mkdtemp,mkdir,copyFile,rm,rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const here=dirname(fileURLToPath(import.meta.url))
const output=resolve(process.env.BAG_PILOT_MUTATION_QA_PATH??'bag-pilot-mutation-qa.json')
const source=await readFile(join(here,'bagRecovery.ts'),'utf8')
const modulePath=process.env.PLAYWRIGHT_MODULE??fileURLToPath(import.meta.resolve('playwright'))
const guard="  if (intent.status !== 'pending') {\n"
const correction="append({ id: 'correction:' + JSON.stringify(operationId), kind: 'correct-cup', cupId: eventId, expectedDoseMg: null, doseMg: cup.doseMg, reason: 'confirmed dose' })"
const duplicate=guard+`    // TEST MUTATION: a retry debits the same physically consumed cup again.
    if (intent.status === 'committed' && ledger && intent.kind === 'saved-cup' && intent.anchor) {
      const prior=ledger.events.find(event=>event.id===savedCupEventId(intent.anchor!))
      if (prior?.kind==='saved-cup') {
        ledger.events=[...ledger.events,{...prior,id:prior.id+':mutant-duplicate'}]
        ledger.remainingMg=replayBagInventory({bagId:ledger.bagId,beanId:ledger.bagId,initialMg:ledger.initialMg},ledger.events).remainingMg
        ledgers.put(ledger)
      }
    }
`
const mutations=[
  ['double debit on committed retry','response lost after-recover then reload and retry',guard,duplicate,76000,88000],
  ['ignore terminal cancellation','cancelled intent never deducts despite later historical cup',guard,"  if (intent.status !== 'pending' && intent.status !== 'cancelled') {\n",88000,100000],
  ['history correction replaced with fresh debit','confirm after physical reconcile is history only',correction,
    "append({ id: 'correction:' + JSON.stringify(operationId), kind: 'saved-cup', portionId: null, doseMg: cup.doseMg })",68000,80000],
  ['repeat conflicting witness appended','review payload mismatch lost reply then repeat retains exactly one witness',
    '      if (!witnessed) {','      if (true) {',3,1,'REPLAY_WITNESS_COUNT'],
]
const results=[]
await writeFile(output,JSON.stringify({expected:mutations.length,complete:false,success:false,results},null,2))
try{
  for(const [name,target,needle,replacement,actual,wanted,marker] of mutations){
    const first=source.indexOf(needle)
    if(first<0||source.indexOf(needle,first+needle.length)>=0)throw Error('Mutation not unique: '+name)
    const temp=await mkdtemp(join(tmpdir(),'bag454-mutant-'))
    try{
      const path=join(temp,'experiments/bag-recovery'),domain=join(temp,'src/beans')
      await mkdir(path,{recursive:true});await mkdir(domain,{recursive:true})
      for(const file of ['bagCupPilot.ts','pilot-page.mjs','pilot-index.html','pilot-server.mjs','pilot-check.mjs'])
        await copyFile(join(here,file),join(path,file))
      await copyFile(join(here,'../../src/beans/bagInventory.ts'),join(domain,'bagInventory.ts'))
      await writeFile(join(path,'bagRecovery.ts'),source.replace(needle,replacement))
      const report=join(temp,'qa.json')
      const proc=spawnSync(process.execPath,['pilot-check.mjs'],{cwd:path,encoding:'utf8',timeout:45000,
        env:{...process.env,PLAYWRIGHT_MODULE:modulePath,BAG_PILOT_CASE:target,BAG_PILOT_QA_PATH:report}})
      let qa=null
      try{qa=JSON.parse(await readFile(report,'utf8'))}catch{/* incomplete */}
      const caught=proc.status===1&&qa?.complete===true&&qa.executed===2&&qa.failed===2&&qa.passed===0&&
        qa.results.every(r=>r.case===target&&String(r.error).includes('AssertionError')&&String(r.error).includes(String(actual))&&String(r.error).includes(String(wanted))&&(!marker||String(r.error).includes(marker)))&&
        new Set(qa.results.map(r=>r.engine)).size===2
      results.push({name,target,caught,...(marker?{expectedWrongWitnessCount:actual,requiredWitnessCount:wanted,marker}:{expectedWrongMg:actual,requiredMg:wanted}),exit:proc.status,qa,stdout:proc.stdout,stderr:proc.stderr})
      console.log(name,caught?'CAUGHT (2/2 semantic failures, '+actual+' vs '+wanted+(marker?' witnesses)':' mg)'):'MISSED / INCOMPLETE')
    }finally{await rm(temp,{recursive:true,force:true})}
  }
}finally{
  const complete=results.length===mutations.length,caught=results.filter(r=>r.caught).length
  const report={expected:mutations.length,complete,caught,success:complete&&caught===mutations.length,results}
  await writeFile(output+'.tmp',JSON.stringify(report,null,2));await rename(output+'.tmp',output)
  console.log(JSON.stringify({expected:report.expected,caught,complete,success:report.success}))
  if(!report.success)process.exitCode=1
}
