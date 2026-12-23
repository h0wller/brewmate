import { expect, test } from '@playwright/test'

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
