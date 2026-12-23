import { expect, test, type Page } from '@playwright/test'

const harness = '/experiments/bag-recovery/browserHarness.ts'

async function loadHarness(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.evaluate(async path => {
    ;(window as unknown as { h: unknown }).h = await import(/* @vite-ignore */ path)
  }, harness)
}

test('real IndexedDB: isolated recovery scenarios', async ({ page }) => {
  await loadHarness(page)
  const checks = await page.evaluate(async () => {
    const h = (window as unknown as { h: { runScenarios: () => Promise<Array<{ name: string; pass: boolean; detail: string }>> } }).h
    return h.runScenarios()
  })
  for (const check of checks) expect.soft(check.pass, `${check.name} :: ${check.detail}`).toBe(true)
  expect(checks).toHaveLength(17)
})

test('real IndexedDB: two tabs are idempotent and a conflicting dose is explicit', async ({ context, page }) => {
  await loadHarness(page)
  const other = await context.newPage()
  await loadHarness(other)
  const dbName = 'bm-two-tabs-' + Math.random().toString(16).slice(2)

  await page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabSetup: (name: string) => Promise<void> }
    await h.twoTabSetup(dbName)
  }, { dbName, harness })

  const begin = (target: import('@playwright/test').Page, doseMg: number) =>
    target.evaluate(async ({ dbName, harness, doseMg }) => {
      const h = await import(/* @vite-ignore */ harness) as { twoTabBegin: (name: string, dose: number) => Promise<unknown> }
      return h.twoTabBegin(dbName, doseMg)
    }, { dbName, harness, doseMg })

  const [first, second] = await Promise.all([begin(page, 12_000), begin(other, 12_000)])
  expect(first).toMatchObject({ status: 'pending' })
  expect(second).toMatchObject({ status: 'pending' })

  const write = (target: import('@playwright/test').Page) =>
    target.evaluate(async ({ dbName, harness }) => {
      const h = await import(/* @vite-ignore */ harness) as { twoTabWriteCup: (name: string, dose: number) => Promise<void> }
      await h.twoTabWriteCup(dbName, 12_000)
    }, { dbName, harness })
  await Promise.all([write(page), write(other)])

  const recover = (target: import('@playwright/test').Page) =>
    target.evaluate(async ({ dbName, harness }) => {
      const h = await import(/* @vite-ignore */ harness) as { twoTabRecover: (name: string) => Promise<unknown> }
      return h.twoTabRecover(dbName)
    }, { dbName, harness })
  const [recoveredA, recoveredB] = await Promise.all([recover(page), recover(other)])
  expect(recoveredA).toMatchObject({ status: 'committed' })
  expect(recoveredB).toMatchObject({ status: 'committed' })

  const read = async () => page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabRead: (name: string) => Promise<unknown> }
    return h.twoTabRead(dbName)
  }, { dbName, harness })
  const ledger = await read() as { remainingMg: number; entries: Array<{ status: string }> }
  expect(ledger.remainingMg).toBe(88_000)
  expect(ledger.entries.filter(entry => entry.status === 'committed')).toHaveLength(1)

  // Same operation ID, different payload: preserve the first intent, add an
  // explicit conflict entry, and never deduct the second dose.
  const conflictDb = dbName + '-conflict'
  await page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabSetup: (name: string) => Promise<void> }
    await h.twoTabSetup(dbName)
  }, { dbName: conflictDb, harness })
  const conflictBegin = (target: import('@playwright/test').Page, doseMg: number) =>
    target.evaluate(async ({ dbName, harness, doseMg }) => {
      const h = await import(/* @vite-ignore */ harness) as { twoTabBegin: (name: string, dose: number) => Promise<unknown> }
      return h.twoTabBegin(dbName, doseMg)
    }, { dbName: conflictDb, harness, doseMg })
  const [kept, rejected] = await Promise.all([conflictBegin(page, 12_000), conflictBegin(other, 15_000)])
  expect(kept).toMatchObject({ status: 'pending' })
  expect(rejected).toMatchObject({ status: 'conflict', reason: 'payload-mismatch' })
  const conflictLedger = await page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabRead: (name: string) => Promise<unknown> }
    return h.twoTabRead(dbName)
  }, { dbName: conflictDb, harness }) as { remainingMg: number; entries: Array<{ status: string }> }
  expect(conflictLedger.remainingMg).toBe(100_000)
  expect(conflictLedger.entries.some(entry => entry.status === 'conflict')).toBe(true)

  // The conflict must not block the first intent: the confirmed cup can still
  // commit exactly once.
  await page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabWriteCup: (name: string, dose: number) => Promise<void> }
    await h.twoTabWriteCup(dbName, 12_000)
  }, { dbName: conflictDb, harness })
  const recoveredConflict = await page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabRecover: (name: string) => Promise<unknown> }
    return h.twoTabRecover(dbName)
  }, { dbName: conflictDb, harness })
  expect(recoveredConflict).toMatchObject({ status: 'committed' })
  const afterConflictRecovery = await page.evaluate(async ({ dbName, harness }) => {
    const h = await import(/* @vite-ignore */ harness) as { twoTabRead: (name: string) => Promise<unknown> }
    return h.twoTabRead(dbName)
  }, { dbName: conflictDb, harness }) as { remainingMg: number; entries: Array<{ status: string }> }
  expect(afterConflictRecovery.remainingMg).toBe(88_000)
  expect(afterConflictRecovery.entries.filter(entry => entry.status === 'committed')).toHaveLength(1)

  for (const name of [dbName, conflictDb]) {
    await page.evaluate(async ({ dbName, harness }) => {
      const h = await import(/* @vite-ignore */ harness) as { twoTabCleanup: (name: string) => Promise<void> }
      await h.twoTabCleanup(dbName)
    }, { dbName: name, harness })
  }
})

test('real two-tab different-operation and different-bag cup anchor collision', async ({ context, page }) => {
  const other = await context.newPage()
  await loadHarness(page)
  await loadHarness(other)
  const name = 'bm-cross-bag-' + Math.random().toString(16).slice(2)
  const setup = '/experiments/bag-recovery/bagRecovery.ts'
  await page.evaluate(async ({name,setup}) => {
    const m = await import(/* @vite-ignore */ setup)
    const db = await m.openBagRecoveryDb(name)
    await m.seedLedger(db,'a',100_000)
    await m.seedLedger(db,'b',100_000)
    db.close()
  },{name,setup})
  const begin = (target: import('@playwright/test').Page, bagId: string) => target.evaluate(async ({name,setup,bagId})=>{
    const m=await import(/* @vite-ignore */ setup)
    const db=await m.openBagRecoveryDb(name)
    try {return await m.beginSavedCup(db,{bagId,operationId:'op-'+bagId,anchor:{cupId:'same',createdAt:1000,startedAt:900},doseMg:12_000,doseSource:'actual-dry-dose'})}
    finally{db.close()}
  },{name,setup,bagId})
  const [a,b]=await Promise.all([begin(page,'a'),begin(other,'b')])
  expect([a.status,b.status].sort()).toEqual(['conflict','pending'])
  const winner=a.status==='pending'?'a':'b'
  const outcome=await page.evaluate(async ({name,setup,winner})=>{
    const m=await import(/* @vite-ignore */ setup)
    const db=await m.openBagRecoveryDb(name)
    try {
      await m.putConfirmedCup(db,m.confirmedCup({bagId:winner,anchor:{cupId:'same',createdAt:1000,startedAt:900},doseMg:12_000,doseSource:'actual-dry-dose'}))
      const done=await m.recoverIntent(db,'op-'+winner)
      return [done.remainingMg,(await m.readLedger(db,winner==='a'?'b':'a')).remainingMg]
    }finally{db.close()}
  },{name,setup,winner})
  expect(outcome).toEqual([88_000,100_000])
  await page.evaluate(async ({name,setup})=>{const m=await import(/* @vite-ignore */ setup);await m.deleteBagRecoveryDb(name)},{name,setup})
})

const domain='/experiments/bag-recovery/bagRecovery.ts'
const backup='/experiments/bag-recovery/oldBackup.ts'
const anchor={cupId:'independent-cup',createdAt:100,startedAt:90}
async function open(page:Page){await page.goto('/')}
const name=(suffix:string)=>'review465-'+suffix+'-'+Math.random().toString(16).slice(2)
test('late intent must not double count a confirmed cup included in a physical measurement',async({page})=>{
  await open(page)
  const result=await page.evaluate(async({domain,anchor,dbName})=>{
    const d=await import(/* @vite-ignore */domain);const db=await d.openBagRecoveryDb(dbName)
    const input={operationId:'late-intent',bagId:'a',anchor,doseMg:12_000,doseSource:'actual-dry-dose'}
    try{await d.seedLedger(db,'a',100_000)
      // Independent confirmed cup boundary can precede beginSavedCup (the original f5 harness does this).
      await d.putConfirmedCup(db,d.confirmedCup({...input,savedAt:1_000}))
      await d.beginReconcile(db,{operationId:'measure',bagId:'a',expectedRevision:0,expectedRemainingMg:100_000,measuredMg:88_000},2_000)
      const measured=await d.recoverIntent(db,'measure')
      // Retry cannot overwrite the original write witness.
      await d.putConfirmedCup(db,d.confirmedCup({...input,savedAt:3_000}))
      await d.beginSavedCup(db,input,3_000)
      const recovered=await d.recoverIntent(db,input.operationId)
      return{measured,recovered,ledger:await d.readLedger(db,'a')}
    }finally{db.close();await d.deleteBagRecoveryDb(dbName)}
  },{domain,anchor,dbName:name('late')})
  console.log('LATE_INTENT',JSON.stringify(result))
  expect(result.measured.remainingMg).toBe(88_000)
  expect(result.recovered).toMatchObject({status:'conflict',reason:'reconcile-order-unknown',remainingMg:88_000,deducted:false})
  expect(result.ledger.events.map((event:{kind:string})=>event.kind)).toEqual(['reconcile'])
})
test('backup: same stable cup anchor from separately recorded bags must not be a validated merge candidate',async({page})=>{
  await open(page)
  const result=await page.evaluate(async({domain,backup,anchor,dbName})=>{
    const d=await import(/* @vite-ignore */domain);const b=await import(/* @vite-ignore */backup);const records=[]
    for(const bagId of ['a','b']){const db=await d.openBagRecoveryDb(dbName+bagId)
      try{await d.seedLedger(db,bagId,100_000)
        const operationId=d.savedCupOperationId(bagId,anchor)
        await d.saveCupWithFault(db,{operationId,bagId,anchor,doseMg:12_000,doseSource:'actual-dry-dose'})
        const ledger=await d.readLedger(db,bagId)
        records.push({version:1,bagId,beanId:'bean',initialMg:ledger.initialMg,events:ledger.events})
      }finally{db.close();await d.deleteBagRecoveryDb(dbName+bagId)}
    }
    return{records,candidate:b.readBagLedgersFromBackup({bagLedgers:records})}
  },{domain,backup,anchor,dbName:name('backup')})
  console.log('BACKUP_ANCHOR',JSON.stringify(result))
  expect(result.candidate.action,'same physical cup witness, bag-scoped event IDs distinct').toBe('refuse')
})
test('reconcile must bind to observed revision, not merely a repeated numeric balance',async({page})=>{
  await open(page)
  const result=await page.evaluate(async({domain,dbName})=>{
    const d=await import(/* @vite-ignore */domain);const db=await d.openBagRecoveryDb(dbName)
    try{await d.seedLedger(db,'a',100_000)
      const observed=await d.readLedger(db,'a')
      // Old tab measured 90g before other tab committed a new physical observation of 100g.
      await d.beginReconcile(db,{operationId:'second-observation',bagId:'a',expectedRevision:0,expectedRemainingMg:100_000,measuredMg:100_000},2_000)
      const newer=await d.recoverIntent(db,'second-observation')
      let missingRevisionRefused=false
      try{await d.beginReconcile(db,{operationId:'missing-revision',bagId:'a',expectedRemainingMg:100_000,measuredMg:50_000})}catch{missingRevisionRefused=true}
      // Old caller passes its own observed revision, not the current revision.
      await d.beginReconcile(db,{operationId:'old-observation',bagId:'a',expectedRevision:observed.events.length,expectedRemainingMg:observed.remainingMg,measuredMg:90_000},3_000)
      const stale=await d.recoverIntent(db,'old-observation')
      return{observedRevision:observed.events.length,newer,stale,missingRevisionRefused,ledger:await d.readLedger(db,'a')}
    }finally{db.close();await d.deleteBagRecoveryDb(dbName)}
  },{domain,dbName:name('revision')})
  console.log('STALE_OBSERVATION',JSON.stringify(result))
  expect(result.stale).toMatchObject({status:'conflict',reason:'stale-reconcile',remainingMg:100_000})
  expect(result.ledger.events).toHaveLength(1)
  expect(result.missingRevisionRefused).toBe(true)
})
test('positive control: two tabs resolving an unknown after physical measurement append one correction and keep observed balance',async({context,page})=>{
  const other=await context.newPage();await open(page);await open(other);const dbName=name('control')
  const setup=await page.evaluate(async({domain,anchor,dbName})=>{
    const d=await import(/* @vite-ignore */domain);const db=await d.openBagRecoveryDb(dbName)
    try{await d.seedLedger(db,'a',100_000)
      const before=await d.saveCupWithFault(db,{operationId:'unknown',bagId:'a',anchor,doseMg:null,doseSource:'unknown'})
      await d.beginReconcile(db,{operationId:'weigh',bagId:'a',expectedRevision:1,expectedRemainingMg:null,measuredMg:80_000})
      const measured=await d.recoverIntent(db,'weigh')
      await d.updateCupDose(db,d.cupAnchorKey(anchor),12_000,'user-confirmed')
      let refused=false;try{await d.updateCupDose(db,d.cupAnchorKey(anchor),15_000,'actual-dry-dose')}catch{refused=true}
      return{before,measured,refused}
    }finally{db.close()}
  },{domain,anchor,dbName})
  expect(setup).toMatchObject({before:{status:'pending',remainingMg:null},measured:{remainingMg:80_000},refused:true})
  const recover=(target:Page)=>target.evaluate(async({domain,dbName})=>{
    const d=await import(/* @vite-ignore */domain);const db=await d.openBagRecoveryDb(dbName)
    try{return await d.recoverIntent(db,'unknown')}finally{db.close()}
  },{domain,dbName})
  const results=await Promise.all([recover(page),recover(other)])
  const ledger=await page.evaluate(async({domain,dbName})=>{
    const d=await import(/* @vite-ignore */domain);const db=await d.openBagRecoveryDb(dbName)
    try{return await d.readLedger(db,'a')}finally{db.close();await d.deleteBagRecoveryDb(dbName)}
  },{domain,dbName})
  console.log('CONTROL',JSON.stringify({results,ledger}))
  for(const result of results)expect(result).toMatchObject({status:'committed',remainingMg:80_000})
  expect(ledger.events.map((event:{kind:string})=>event.kind)).toEqual(['saved-cup','reconcile','correct-cup'])
  expect(ledger.remainingMg).toBe(80_000)
})
