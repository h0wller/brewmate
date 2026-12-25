import { describe, expect, it } from 'vitest'
import {
  confirmedCup, cupAnchorKey, savedCupEventId, cupAnchorFromEventId, isValidCupAnchor, reconcileOperationId, savedCupOperationId,
} from './bagRecovery'
import type { CupAnchor } from './bagRecovery'
import { legacyBackupAction, readBagLedgersFromBackup } from './oldBackup'

const anchor: CupAnchor = { cupId: 'cup-1', createdAt: 1000, startedAt: 900 }
const other: CupAnchor = { cupId: 'cup-1', createdAt: 2000, startedAt: 1900 }

describe('bag recovery domain contract', () => {
  it('binds identity to the exact cup anchor, not the cup ID alone', () => {
    expect(isValidCupAnchor(anchor)).toBe(true)
    expect(isValidCupAnchor({ ...anchor, createdAt: 0 })).toBe(false)
    expect(isValidCupAnchor({ ...anchor, cupId: '' })).toBe(false)
    expect(cupAnchorKey(anchor)).not.toBe(cupAnchorKey(other))
    expect(cupAnchorKey(anchor)).toBe(cupAnchorKey({ ...anchor }))
  })

  it('derives deterministic, bag-scoped operation IDs', () => {
    expect(savedCupOperationId('bag-a', anchor)).toBe(savedCupOperationId('bag-a', { ...anchor }))
    expect(savedCupOperationId('bag-a', anchor)).not.toBe(savedCupOperationId('bag-b', anchor))
    expect(savedCupOperationId('bag-a', anchor)).not.toBe(savedCupOperationId('bag-a', other))
    expect(reconcileOperationId('bag-a', 88_000, 87_000, 1)).toBe(reconcileOperationId('bag-a', 88_000, 87_000, 1))
    expect(reconcileOperationId('bag-a', 88_000, 87_000, 1)).not.toBe(reconcileOperationId('bag-a', 88_000, 86_000, 1))
  })

  it('changes reconcile identity with the observed revision and encodes exact global cup identity', () => {
    expect(reconcileOperationId('bag-a', 88_000, 87_000, 1)).not.toBe(reconcileOperationId('bag-a', 88_000, 87_000, 2))
    expect(cupAnchorFromEventId(savedCupEventId(anchor))).toEqual(anchor)
    expect(cupAnchorFromEventId('cup-anchor:'+JSON.stringify(['a',0,1]))).toBeNull()
    expect(cupAnchorFromEventId('cup:legacy')).toBeNull()
  })

  it('does not turn a plan dose into a known cup dose', () => {
    const record = confirmedCup({ bagId: 'bag-a', anchor, doseMg: null, doseSource: 'unknown', ...( { doseG: 15 } as object) })
    expect(record.doseMg).toBeNull()
    expect(record.doseSource).toBe('unknown')
    expect(() => confirmedCup({ bagId: 'bag-a', anchor, doseMg: 12_000, doseSource: 'unknown' })).toThrow(/source/)
  })
})

describe('old backup contract', () => {
  const legacy = {
    app: 'brewmate', version: 1,
    logs: [{ id: 'cup-1', doseG: 15, notes: 'plan only' }],
    deleted: { 'cup-1': 5000 },
  }

  it('preserves local bag history when the backup has no bag section', () => {
    expect(legacyBackupAction(legacy)).toEqual({ action: 'preserve-local', reason: 'absent' })
  })

  it('never synthesizes movements from BrewLog.doseG or applies cup tombstones', () => {
    const result = readBagLedgersFromBackup({
      ...legacy,
      bagLedgers: [{ version: 1, bagId: 'bag-a', beanId: 'bean-a', initialMg: 100_000, events: [] }],
    })
    expect(result.action).toBe('merge')
    if (result.action === 'merge') expect(result.ledgers).toHaveLength(1)
    expect(JSON.stringify(readBagLedgersFromBackup(legacy))).not.toContain('doseG')
  })

  it('refuses an unknown bag version and preserves the source', () => {
    expect(readBagLedgersFromBackup({ bagLedgers: [{ version: 2, bagId: 'bag-a' }] }))
      .toEqual({ action: 'refuse', reason: 'unsupported-version', preserveSource: true })
  })

  it('refuses invalid events and duplicate cup across bags', () => {
    const ledger = {version:1, bagId:'a', beanId:'x', initialMg:100_000, events:[{id:'cup', kind:'saved-cup', portionId:null,doseMg:10_000}]}
    expect(readBagLedgersFromBackup({bagLedgers:[ledger,{...ledger,bagId:'b'}]})).toMatchObject({action:'refuse'})
    expect(readBagLedgersFromBackup({bagLedgers:[{...ledger,events:[{kind:'unknown'}]}]})).toMatchObject({action:'refuse'})
    expect(readBagLedgersFromBackup({bagLedgers:[{...ledger,initialMg:-1}]})).toMatchObject({action:'refuse'})
  })
  it('accepts distinct anchored cups but refuses a legacy unproven cup even alone', () => {
    const ledger = {version:1, bagId:'a', beanId:'x', initialMg:100_000, events:[{id:savedCupEventId(anchor), kind:'saved-cup', portionId:null,doseMg:10_000}]}
    expect(readBagLedgersFromBackup({bagLedgers:[ledger]}).action).toBe('merge')
    expect(readBagLedgersFromBackup({bagLedgers:[ledger,{...ledger,bagId:'b'}]}).action).toBe('refuse')
    expect(readBagLedgersFromBackup({bagLedgers:[ledger,{...ledger,bagId:'b',events:[{...ledger.events[0],id:savedCupEventId(other)}]}]}).action).toBe('refuse')
    expect(readBagLedgersFromBackup({bagLedgers:[ledger,{...ledger,bagId:'b',events:[{...ledger.events[0],id:savedCupEventId({...other,cupId:'cup-2'})}]}]}).action).toBe('merge')
    expect(readBagLedgersFromBackup({bagLedgers:[{...ledger,events:[{...ledger.events[0],id:'legacy'}]}]}).action).toBe('refuse')
  })
  it('refuses a malformed bag section instead of dropping it', () => {
    expect(readBagLedgersFromBackup({ bagLedgers: {} }))
      .toEqual({ action: 'refuse', reason: 'malformed', preserveSource: true })
    expect(readBagLedgersFromBackup({ bagLedgers: [{ bagId: 'bag-a' }] }))
      .toEqual({ action: 'refuse', reason: 'malformed', preserveSource: true })
  })
})
