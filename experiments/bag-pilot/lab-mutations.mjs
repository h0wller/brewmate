import { readFile, writeFile, mkdir, mkdtemp, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const playwright = process.env.PLAYWRIGHT_MODULE ?? fileURLToPath(import.meta.resolve('playwright'))
const out = resolve(process.env.BAG_PILOT_MUTATION_EVIDENCE ?? 'bag-pilot-mutations.json')
const mutationCases = [
  { name:'retry duplicates debit', target:'response-lost на всех 6', file:'labModel.ts', diagnostic:/retryAgain|repeat state|repeat no debit|repeat status|retry remaining|76000/,
    replacements:[[
      "const ledger = await runTx(db, ['ledgers'], 'readonly', async tx =>\n      await requestResult(tx.objectStore('ledgers').get(operation.bagId)) as LabLedger | undefined,\n    )",
      `const ledger = await runTx(db, ['ledgers'], 'readwrite', async tx => {
      const store=tx.objectStore('ledgers')
      const row=await requestResult(store.get(operation.bagId)) as LabLedger | undefined
      if(row && operation.status==='committed' && operation.anchor) {
        const prior=row.events.find(event=>event.id===savedCupEventId(operation.anchor!))
        if(prior?.kind==='saved-cup') { row.events.push({...prior,id:prior.id+':mutation'});store.put(row) }
      }
      return row
    })`]] },
  { name:'cancel debits before cup', target:'API отмена до записи чашки', file:'labModel.ts', diagnostic:/5 !== 4|88000 !== 100000/,
    replacements:[[ "operation.reason = 'cancelled-before-cup'\n    operations.put(operation)", `operation.reason = 'cancelled-before-cup'
    if(ledger && operation.anchor) {
      ledger.events.push({id:savedCupEventId(operation.anchor),kind:'saved-cup',portionId:operation.portionId??null,doseMg:operation.doseMg??null})
      ledgers.put(ledger)
    }
    operations.put(operation)` ]] },
  { name:'late pending crosses reconcile', target:'две вкладки:', file:'labModel.ts', diagnostic:/committed|reconcile-order-unknown/,
    replacements:[
      ['if (operation.reconcileCount !== undefined && operation.reconcileCount !== currentReconcileCount) {','if (false) {'],
      ['if (operation.reconcileCount !== reconcileCount || cup.confirmedReconcileCount !== reconcileCount) {','if (false) {']
    ] },
  {name:'B cup incorrectly debits A',target:'two bags UI explicit',file:'app.mjs',diagnostic:/B debit must not target A/,
    replacements:[["const request = {\n      bagId,\n      anchor:","const request = {\n      bagId: pure.BAG_ID,\n      anchor:"]]},
  {name:'cross-bag prefix copy ignores anchor collision',target:'two independent bags API',file:'labModel.ts',diagnostic:/cup-identity-collision/,
    replacements:[["if (crossBagEvent || crossBagIntent || crossBagCup) {","if (false) {"]]},
  {name:'unknown displayed as zero',target:'UI unknown≠0',file:'labPure.ts',diagnostic:/unknownTotal.text.includes|unknownTotal.text.startsWith/,
    replacements:[["if (mg === null) return 'неизвестно'","if (mg === null) return '0 г'"]]},
]
const results=[]
for (const m of mutationCases) {
  const temp=await mkdtemp(join(tmpdir(),'bm454-lab-mutant-'))
  try {
    const pilot=join(temp,'experiments/bag-pilot'), recovery=join(temp,'experiments/bag-recovery'), domain=join(temp,'src/beans')
    await Promise.all([pilot,recovery,domain].map(path=>mkdir(path,{recursive:true})))
    for (const file of ['app.css','app.mjs','index.html','lab-check.mjs','labModel.ts','labPure.ts','server.mjs','sw.mjs'])
      await copyFile(join(here,file),join(pilot,file))
    await copyFile(join(here,'../bag-recovery/bagRecovery.ts'),join(recovery,'bagRecovery.ts'))
    await copyFile(join(here,'../../src/beans/bagInventory.ts'),join(domain,'bagInventory.ts'))
    const path=join(pilot,m.file)
    let source=await readFile(path,'utf8')
    for (const [needle,replacement] of m.replacements) {
      if (source.split(needle).length!==2) throw Error('Mutation needle missing/nonunique: '+m.name)
      source=source.replace(needle,replacement)
    }
    await writeFile(path,source)
    const evidence=join(temp,'evidence')
    const env={...process.env,PLAYWRIGHT_MODULE:playwright,BAG_PILOT_CASE:m.target,BAG_PILOT_EVIDENCE:evidence}
    delete env.BAG_PILOT_ENGINE
    const proc=spawnSync(process.execPath,['lab-check.mjs'],{cwd:pilot,env,encoding:'utf8',timeout:120000})
    let report=null
    try{report=JSON.parse(await readFile(join(evidence,'lab-check.json'),'utf8'))}catch{}
    const caught=proc.status===1 && report?.complete===true && report.executed===2 && report.failed===2 &&
      report.results.every(r=>!r.pass && /AssertionError/.test(r.error) && m.diagnostic.test(r.error))
    results.push({name:m.name,caught,exit:proc.status,report,stdout:proc.stdout,stderr:proc.stderr})
    console.log(m.name,caught?'CAUGHT (2/2 semantic RED)':'MISSED / INCOMPLETE')
  } finally { await rm(temp,{recursive:true,force:true}) }
}
const success=results.length===mutationCases.length && results.every(r=>r.caught)
await writeFile(out,JSON.stringify({success,results},null,2))
if(!success)process.exitCode=1
