/**
 * Browser-only harness for the isolated bag-recovery prototype. It is not
 * imported by the BrewMate runtime.
 */
import {
  beginReconcile, beginSavedCup, confirmedCup, cupAnchorKey, deleteBagRecoveryDb,
  markCupDeleted, openBagRecoveryDb, putConfirmedCup, readIntent, readLedger,
  reconcileOperationId, recoverIntent, saveCupWithFault, savedCupOperationId,
  seedLedger, updateCupDose,
} from './bagRecovery'
import type { CupAnchor, SaveCupInput } from './bagRecovery'

export type Check = { name: string; pass: boolean; detail: string }

const anchor: CupAnchor = { cupId: 'cup-1', createdAt: 1000, startedAt: 900 }
const otherAnchor: CupAnchor = { cupId: 'cup-1', createdAt: 2000, startedAt: 1900 }
const bagId = 'bag-1'

const input = (a: CupAnchor = anchor, doseMg: number | null = 12_000): SaveCupInput => ({
  operationId: savedCupOperationId(bagId, a), bagId, anchor: a, doseMg,
  doseSource: doseMg === null ? 'unknown' : 'actual-dry-dose',
})

async function fresh(name: string) {
  await deleteBagRecoveryDb(name).catch(() => {})
  const db = await openBagRecoveryDb(name)
  await seedLedger(db, bagId, 100_000)
  return db
}

async function check(name: string, run: () => Promise<{ pass: boolean; detail: string }>): Promise<Check> {
  try {
    const result = await run()
    return { name, ...result }
  } catch (error) {
    return { name, pass: false, detail: 'threw: ' + (error instanceof Error ? error.message : String(error)) }
  }
}

export async function runScenarios(): Promise<Check[]> {
  const checks: Check[] = []
  const withDb = async (name: string, run: (db: IDBDatabase) => Promise<{ pass: boolean; detail: string }>) => {
    const db = await fresh(name)
    try { return await run(db) } finally { db.close(); await deleteBagRecoveryDb(name) }
  }

  checks.push(await check('fault before ledger leaves no intent and no movement', () => withDb('bm-f1', async db => {
    const result = await saveCupWithFault(db, input(), 'before-ledger')
    const ledger = await readLedger(db, bagId)
    const intent = await readIntent(db, input().operationId)
    return { pass: result.status === 'pending' && !intent && ledger?.remainingMg === 100_000 && ledger.entries.length === 0,
      detail: JSON.stringify({ result: result.status, intent: Boolean(intent), remaining: ledger?.remainingMg, entries: ledger?.entries.length }) }
  })))

  checks.push(await check('fault after ledger, before cup: recovery stays pending without deduction', () => withDb('bm-f2', async db => {
    const saved = await saveCupWithFault(db, input(), 'after-ledger')
    const recovered = await recoverIntent(db, input().operationId)
    const ledger = await readLedger(db, bagId)
    return { pass: saved.status === 'pending' && recovered.status === 'pending' && recovered.reason === 'cup-missing' && ledger?.remainingMg === 100_000,
      detail: JSON.stringify({ saved: saved.status, recovered: recovered.status, reason: recovered.reason, remaining: ledger?.remainingMg }) }
  })))

  checks.push(await check('fault after cup: recovery commits once and retry does not double deduct', () => withDb('bm-f3', async db => {
    const saved = await saveCupWithFault(db, input(), 'after-cup')
    const first = await recoverIntent(db, input().operationId)
    const second = await recoverIntent(db, input().operationId)
    const ledger = await readLedger(db, bagId)
    const committed = ledger?.entries.filter(entry => entry.status === 'committed').length
    return { pass: saved.status === 'pending' && first.status === 'committed' && first.deducted === true &&
      second.status === 'committed' && second.deducted === false && ledger?.remainingMg === 88_000 && committed === 1,
    detail: JSON.stringify({ saved: saved.status, first, second, remaining: ledger?.remainingMg, committed }) }
  })))

  checks.push(await check('fault after recovery: retry is a no-op', () => withDb('bm-f4', async db => {
    const first = await saveCupWithFault(db, input(), 'after-recover')
    const retry = await saveCupWithFault(db, input())
    const ledger = await readLedger(db, bagId)
    return { pass: first.status === 'pending' && retry.status === 'committed' && ledger?.remainingMg === 88_000 && ledger.entries.length === 1,
      detail: JSON.stringify({ first: first.status, retry: retry.status, remaining: ledger?.remainingMg, entries: ledger?.entries.length }) }
  })))

  checks.push(await check('same cup ID with another anchor is an explicit conflict, never a second deduction', () => withDb('bm-f5', async db => {
    await putConfirmedCup(db, confirmedCup({ bagId, anchor, doseMg: 12_000, doseSource: 'actual-dry-dose' }))
    await beginSavedCup(db, input())
    await recoverIntent(db, input().operationId)
    await putConfirmedCup(db, confirmedCup({ bagId, anchor: otherAnchor, doseMg: 5_000, doseSource: 'actual-dry-dose' }))
    await beginSavedCup(db, input(otherAnchor, 5_000))
    const conflict = await recoverIntent(db, input(otherAnchor, 5_000).operationId)
    const ledger = await readLedger(db, bagId)
    return { pass: conflict.status === 'conflict' && conflict.reason === 'same-id-multiple-anchors' && ledger?.remainingMg === 88_000,
      detail: JSON.stringify({ conflict, remaining: ledger?.remainingMg }) }
  })))

  checks.push(await check('two-tab reconcile conflict keeps the first measured value', () => withDb('bm-f6', async db => {
    const first = reconcileOperationId(bagId, 100_000, 90_000, 0)
    const second = reconcileOperationId(bagId, 100_000, 80_000, 0)
    await beginReconcile(db, { operationId: first, bagId, expectedRevision: 0, expectedRemainingMg: 100_000, measuredMg: 90_000 })
    const firstOutcome = await recoverIntent(db, first)
    await beginReconcile(db, { operationId: second, bagId, expectedRevision: 0, expectedRemainingMg: 100_000, measuredMg: 80_000 })
    const secondOutcome = await recoverIntent(db, second)
    const ledger = await readLedger(db, bagId)
    return { pass: firstOutcome.status === 'committed' && secondOutcome.status === 'conflict' &&
      secondOutcome.reason === 'stale-reconcile' && ledger?.remainingMg === 90_000,
    detail: JSON.stringify({ firstOutcome, secondOutcome, remaining: ledger?.remainingMg }) }
  })))

  checks.push(await check('deleting the cup does not return consumed mass', () => withDb('bm-f7', async db => {
    await beginSavedCup(db, input())
    await putConfirmedCup(db, confirmedCup({ bagId, anchor, doseMg: 12_000, doseSource: 'actual-dry-dose' }))
    await recoverIntent(db, input().operationId)
    await markCupDeleted(db, cupAnchorKey(anchor))
    const after = await recoverIntent(db, input().operationId)
    const ledger = await readLedger(db, bagId)
    return { pass: after.status === 'committed' && ledger?.remainingMg === 88_000,
      detail: JSON.stringify({ after: after.status, remaining: ledger?.remainingMg }) }
  })))

  checks.push(await check('unknown dose stays pending and later confirmed dose deducts once', () => withDb('bm-f8', async db => {
    const unknown = input(anchor, null)
    await saveCupWithFault(db, unknown)
    const pending = await recoverIntent(db, unknown.operationId)
    const before = await readLedger(db, bagId)
    await updateCupDose(db, cupAnchorKey(anchor), 12_000, 'user-confirmed')
    const after = await recoverIntent(db, unknown.operationId)
    const ledger = await readLedger(db, bagId)
    return { pass: pending.status === 'pending' && pending.reason === 'unknown-dose' && before?.remainingMg === null &&
      after.status === 'committed' && ledger?.remainingMg === 88_000,
    detail: JSON.stringify({ pending, before: before?.remainingMg, after, remaining: ledger?.remainingMg }) }
  })))

  checks.push(await check('unavailable history stays pending without deduction', () => withDb('bm-f9', async db => {
    await beginSavedCup(db, input())
    await putConfirmedCup(db, confirmedCup({ bagId, anchor, doseMg: 12_000, doseSource: 'actual-dry-dose' }))
    const blocked = await recoverIntent(db, input().operationId, { historyAvailable: false })
    const before = await readLedger(db, bagId)
    const after = await recoverIntent(db, input().operationId)
    const ledger = await readLedger(db, bagId)
    return { pass: blocked.status === 'pending' && blocked.reason === 'history-unavailable' && before?.remainingMg === 100_000 &&
      after.status === 'committed' && ledger?.remainingMg === 88_000,
    detail: JSON.stringify({ blocked, before: before?.remainingMg, after: after.status, remaining: ledger?.remainingMg }) }
  })))

  checks.push(await check('same operation ID with another payload is a conflict and preserves the first intent', () => withDb('bm-f10', async db => {
    const first = input(anchor, 12_000)
    await beginSavedCup(db, first)
    const conflicting = await beginSavedCup(db, { ...first, doseMg: 15_000 })
    const intent = await readIntent(db, first.operationId)
    const ledger = await readLedger(db, bagId)
    return { pass: conflicting.status === 'conflict' && intent?.status === 'pending' && intent.doseMg === 12_000 &&
      ledger?.remainingMg === 100_000,
    detail: JSON.stringify({ conflicting, intent: intent?.doseMg, remaining: ledger?.remainingMg }) }
  })))
  checks.push(await check('late confirmed cup survives recovery in another connection', () => withDb('bm-f11', async db => {
    await beginSavedCup(db, input())
    const other = await openBagRecoveryDb('bm-f11')
    try {
      const pending = await recoverIntent(other, input().operationId)
      await putConfirmedCup(db, confirmedCup(input()))
      const done = await recoverIntent(other, input().operationId)
      return {pass: pending.status === 'pending' && done.status === 'committed' && done.remainingMg === 88_000, detail: JSON.stringify({pending,done})}
    } finally { other.close() }
  })))
  checks.push(await check('duplicate cup anchor across operations and bags never double spends', () => withDb('bm-f12', async db => {
    await seedLedger(db, 'second', 100_000)
    await saveCupWithFault(db, input())
    const same = await saveCupWithFault(db, {...input(), operationId: 'other'})
    const cross = await saveCupWithFault(db, {...input(), operationId: 'cross', bagId: 'second'})
    return {pass: same.status === 'conflict' && cross.status === 'conflict' && (await readLedger(db, bagId))?.remainingMg === 88_000 && (await readLedger(db, 'second'))?.remainingMg === 100_000, detail: JSON.stringify({same,cross})}
  })))
  checks.push(await check('unconfirmed intent dose cannot substitute confirmed unknown', () => withDb('bm-f13', async db => {
    await beginSavedCup(db, input())
    await putConfirmedCup(db, confirmedCup(input(anchor, null)))
    const unknown = await recoverIntent(db, input().operationId)
    return {pass: unknown.status === 'pending' && unknown.remainingMg === null, detail: JSON.stringify(unknown)}
  })))
  checks.push(await check('unknown dose after weighed reconciliation changes history not stock', () => withDb('bm-f14', async db => {
    await saveCupWithFault(db, input(anchor, null))
    await beginReconcile(db, {operationId:'measure', bagId, expectedRevision:1, expectedRemainingMg:null, measuredMg:80_000})
    await recoverIntent(db, 'measure')
    await updateCupDose(db, cupAnchorKey(anchor), 12_000, 'user-confirmed')
    const result = await recoverIntent(db, input().operationId)
    return {pass: result.status === 'committed' && result.remainingMg === 80_000, detail: JSON.stringify(result)}
  })))
  checks.push(await check('transaction abort preserves old balance and intent across reopen', () => withDb('bm-f15', async db => {
    await beginSavedCup(db, input())
    await putConfirmedCup(db, confirmedCup(input()))
    let aborted = false
    try { await recoverIntent(db, input().operationId, {abortBeforeCommit:true}) } catch { aborted = true }
    const other = await openBagRecoveryDb('bm-f15')
    try {
      const before = await readLedger(other,bagId)
      const pending = await readIntent(other,input().operationId)
      const done = await recoverIntent(other,input().operationId)
      return {pass: aborted && before?.remainingMg===100_000 && pending?.status==='pending' && done.remainingMg===88_000, detail: JSON.stringify({aborted,before,pending,done})}
    } finally { other.close() }
  })))
  checks.push(await check('immutable confirmed cup and stale same-remaining measurement', () => withDb('bm-f16', async db => {
    await saveCupWithFault(db,input())
    let refused = false
    try { await putConfirmedCup(db,confirmedCup({...input(),doseMg:9000})) } catch { refused=true }
    await beginReconcile(db,{operationId:'stale',bagId,expectedRevision:1,expectedRemainingMg:88_000,measuredMg:87_000})
    await beginReconcile(db,{operationId:'fresh',bagId,expectedRevision:1,expectedRemainingMg:88_000,measuredMg:88_000})
    await recoverIntent(db,'fresh')
    const stale = await recoverIntent(db,'stale')
    return {pass:refused && stale.status==='conflict' && stale.reason==='stale-reconcile' && stale.remainingMg===88_000, detail:JSON.stringify({refused,stale})}
  })))
  checks.push(await check('cup first recorded after measurement is an explicit ambiguous-order conflict', () => withDb('bm-f17', async db => {
    await beginSavedCup(db,input())
    await beginReconcile(db,{operationId:'measure',bagId,expectedRevision:0,expectedRemainingMg:100_000,measuredMg:88_000})
    await recoverIntent(db,'measure')
    await putConfirmedCup(db,confirmedCup(input()))
    const outcome=await recoverIntent(db,input().operationId)
    return {pass:outcome.status==='conflict' && outcome.reason==='reconcile-order-unknown' && outcome.remainingMg===88_000,detail:JSON.stringify(outcome)}
  })))
  return checks
}

/* Two real tabs in one origin share IndexedDB. Each helper opens and closes its
   own connection so Playwright can run them concurrently. */
export async function twoTabSetup(dbName: string): Promise<void> {
  const db = await fresh(dbName)
  db.close()
}

export async function twoTabBegin(dbName: string, doseMg: number): Promise<unknown> {
  const db = await openBagRecoveryDb(dbName)
  try { return await beginSavedCup(db, input(anchor, doseMg)) } finally { db.close() }
}

export async function twoTabWriteCup(dbName: string, doseMg: number): Promise<void> {
  const db = await openBagRecoveryDb(dbName)
  try {
    await putConfirmedCup(db, confirmedCup({ bagId, anchor, doseMg, doseSource: 'actual-dry-dose' }))
  } finally { db.close() }
}

export async function twoTabRecover(dbName: string): Promise<unknown> {
  const db = await openBagRecoveryDb(dbName)
  try { return await recoverIntent(db, input().operationId) } finally { db.close() }
}

export async function twoTabRead(dbName: string): Promise<unknown> {
  const db = await openBagRecoveryDb(dbName)
  try {
    const ledger = await readLedger(db, bagId)
    return { remainingMg: ledger?.remainingMg, entries: ledger?.entries }
  } finally { db.close() }
}

export async function twoTabCleanup(dbName: string): Promise<void> {
  await deleteBagRecoveryDb(dbName)
}
