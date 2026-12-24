import { describe, expect, it, vi } from 'vitest'
import type { BrewLog, Recipe } from './types'
import type { CvaRecord } from './cupping/cva'
import { CVA_STORAGE } from './cupping/cva'
import { DECISION_CLEARED_VALUE, decisionKey, saveDecision, sourceKey } from './brewlog/cupDecision'
import {
  applyPersonalRestore, collectPersonalBackup, localPersonalState, PERSONAL_BACKUP_VERSION, PersonalBackupError,
  personalRestoreReport, planPersonalRestore, readPersonalBackup, unreadableCva,
  type PersonalBackupV1, type PersonalRestoreLocal, type PersonalRestoreRecords,
} from './backupPersonal'

class MemoryStorage {
  private data = new Map<string, string>()
  get length() { return this.data.size }
  key(index: number) { return [...this.data.keys()][index] ?? null }
  getItem(key: string) { return this.data.get(key) ?? null }
  setItem(key: string, value: string) { this.data.set(key, value) }
  removeItem(key: string) { this.data.delete(key) }
}

const cup = (id: string, createdAt: number, extra: Partial<BrewLog> = {}): BrewLog => ({
  id, createdAt, startedAt: createdAt, durationS: 60, title: 'Чашка ' + id,
  doseG: 15, waterG: 250, tempC: 94, method: 'v60', steps: [], ...extra,
})

const recipe = (id: string, extra: Partial<Recipe> = {}): Recipe => ({
  id, title: 'Рецепт ' + id, method: 'v60', doseG: 15, waterG: 250, tempC: 94,
  steps: [], createdAt: 1, ...extra,
})

const cva = (id: string, name = 'Сессия ' + id): CvaRecord => ({
  id, name,
  intensity: Array(7).fill(null), descriptors: Array(7).fill(''), tags: [[], [], [], []],
  roast: '', quality: Array(8).fill(null), uneven: Array(5).fill(false),
  defective: Array(5).fill(false), defect: '', reviewed: false,
  descriptiveNotes: '', affectiveNotes: '',
})

const local = (overrides: Partial<PersonalRestoreLocal> = {}): PersonalRestoreLocal => ({
  decisions: new Map(), trialSources: new Map(), cva: [], ...overrides,
})

const records = (overrides: Partial<PersonalRestoreRecords> = {}): PersonalRestoreRecords => ({
  logs: [], recipes: [], deleted: {}, ...overrides,
})

const backup = (overrides: Partial<PersonalBackupV1> = {}): PersonalBackupV1 => ({
  version: PERSONAL_BACKUP_VERSION, decisions: [], trialSources: [], cva: [], ...overrides,
})

it('collects only the three personal key families in a stable order', () => {
  const storage = new MemoryStorage()
  storage.setItem(decisionKey(cup('b', 200)), 'Доработать')
  storage.setItem(decisionKey(cup('a', 100)), 'Повторить')
  storage.setItem(sourceKey('r2'), JSON.stringify(['b', 200, 'repeat']))
  storage.setItem(sourceKey('r1'), JSON.stringify(['a', 100]))
  storage.setItem(CVA_STORAGE, JSON.stringify([cva('z'), cva('y')]))
  storage.setItem('brewmate.other', 'ignored')
  storage.setItem(decisionKey(cup('c', 300)), 'future')
  storage.setItem(sourceKey(''), JSON.stringify(['a', 100]))
  storage.setItem(decisionKey(cup('d', 0)), 'Повторить')
  expect(collectPersonalBackup(storage)).toEqual({
    version: PERSONAL_BACKUP_VERSION,
    decisions: [
      { logId: 'a', logCreatedAt: 100, decision: 'Повторить' },
      { logId: 'b', logCreatedAt: 200, decision: 'Доработать' },
    ],
    trialSources: [
      { recipeId: 'r1', logId: 'a', logCreatedAt: 100 },
      { recipeId: 'r2', logId: 'b', logCreatedAt: 200, repeat: true },
    ],
    cva: [cva('y'), cva('z')],
  })
})

it('orders collected records independently of storage order', () => {
  const one = new MemoryStorage()
  const two = new MemoryStorage()
  one.setItem(decisionKey(cup('b', 200)), 'Повторить')
  one.setItem(decisionKey(cup('a', 100)), 'Доработать')
  two.setItem(decisionKey(cup('a', 100)), 'Доработать')
  two.setItem(decisionKey(cup('b', 200)), 'Повторить')
  expect(collectPersonalBackup(one)).toEqual(collectPersonalBackup(two))
})

it('drops a malformed CVA value instead of failing the whole collection', () => {
  const storage = new MemoryStorage()
  storage.setItem(CVA_STORAGE, '{"not":"a list"}')
  storage.setItem(decisionKey(cup('a', 100)), 'Повторить')
  expect(collectPersonalBackup(storage)).toEqual(backup({
    decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }],
  }))
})

it('reads a valid v1 file and ignores unknown versions or shapes', () => {
  const valid = backup({
    decisions: [
      { logId: 'b', logCreatedAt: 200, decision: 'Доработать' },
      { logId: 'a', logCreatedAt: 100, decision: 'Повторить' },
    ],
    trialSources: [{ recipeId: 'r', logId: 'a', logCreatedAt: 100, repeat: true }],
    cva: [cva('z'), cva('y')],
  })
  expect(readPersonalBackup(valid)).toEqual({
    ...valid,
    decisions: [...valid.decisions].reverse(),
    cva: [cva('y'), cva('z')],
  })
  for (const raw of [undefined, null, 'text', 42, [], {}, { version: 2, decisions: [], trialSources: [], cva: [] },
    { version: '1', decisions: [], trialSources: [], cva: [] },
    { version: 1 }, { app: 'brewmate', version: 1, logs: [], recipes: [] }]) {
    expect(readPersonalBackup(raw)).toBeUndefined()
  }
})

it('round-trips collect through read', () => {
  const storage = new MemoryStorage()
  storage.setItem(decisionKey(cup('a', 100)), 'Повторить')
  storage.setItem(sourceKey('r'), JSON.stringify(['a', 100]))
  storage.setItem(CVA_STORAGE, JSON.stringify([cva('x')]))
  expect(readPersonalBackup(collectPersonalBackup(storage))).toEqual(collectPersonalBackup(storage))
})

it('rejects a broken v1 entry instead of accepting it partly', () => {
  const broken = (overrides: Record<string, unknown>) =>
    () => readPersonalBackup({ version: 1, decisions: [], trialSources: [], cva: [], ...overrides })
  expect(() => readPersonalBackup({ version: 1, decisions: [] })).toThrow(PersonalBackupError)
  expect(broken({ decisions: [null] })).toThrow(/решения\[0\]/)
  expect(broken({ decisions: [{ logId: '', logCreatedAt: 1, decision: 'Повторить' }] })).toThrow(/logId/)
  expect(broken({ decisions: [{ logId: 'a\uD800', logCreatedAt: 1, decision: 'Повторить' }] })).toThrow(/суррогат/)
  expect(broken({ decisions: [{ logId: 'a', logCreatedAt: 0, decision: 'Повторить' }] })).toThrow(/logCreatedAt/)
  expect(broken({ decisions: [{ logId: 'a', logCreatedAt: 1.5, decision: 'Повторить' }] })).toThrow(/logCreatedAt/)
  expect(broken({ decisions: [{ logId: 'a', logCreatedAt: 1, decision: 'future' }] })).toThrow(/решение/)
  expect(broken({ decisions: [
    { logId: 'a', logCreatedAt: 1, decision: 'Повторить' },
    { logId: 'a', logCreatedAt: 1, decision: 'Доработать' },
  ] })).toThrow(/разные решения/)
  expect(broken({ trialSources: [{ recipeId: '', logId: 'a', logCreatedAt: 1 }] })).toThrow(/recipeId/)
  expect(broken({ trialSources: [{ recipeId: 'r', logId: 'a\uDC00', logCreatedAt: 1 }] })).toThrow(/logId/)
  expect(broken({ trialSources: [{ recipeId: 'r', logId: 'a', logCreatedAt: 1, repeat: false }] })).toThrow(/repeat/)
  expect(broken({ cva: [{ ...cva('x'), quality: [1] }] })).toThrow(/CVA/)
})

it('restores a decision only for the exact live cup', () => {
  const kept = cup('a', 100)
  const removed = cup('b', 200)
  const plan = planPersonalRestore(backup({ decisions: [
    { logId: 'a', logCreatedAt: 100, decision: 'Повторить' },
    { logId: 'b', logCreatedAt: 200, decision: 'Доработать' },
    { logId: 'c', logCreatedAt: 300, decision: 'Не повторять' },
    { logId: 'a', logCreatedAt: 101, decision: 'Доработать' },
  ] }), local(), records({ logs: [kept, removed], deleted: { b: 250 } }))
  expect(plan.decisions.write).toEqual({ [decisionKey(kept)]: 'Повторить' })
  expect(plan.decisions.skipped.map(entry => entry.reason))
    .toEqual(['чашка удалена', 'чашки нет', 'ID совпал, запись другая'])
  expect(plan.report[0]).toBe('Личные данные')
  expect(plan.report).toContain('Добавлено решений: 1')
  expect(plan.report).toContain('Пропущено: чашка удалена')
})

it('uses merge tombstone semantics: equal updatedAt is deleted, newer is live', () => {
  const deleted = { a: 100, b: 100 }
  const plan = planPersonalRestore(backup({ decisions: [
    { logId: 'a', logCreatedAt: 1, decision: 'Повторить' },
    { logId: 'b', logCreatedAt: 1, decision: 'Повторить' },
  ] }), local(), records({ logs: [cup('a', 1, { updatedAt: 100 }), cup('b', 1, { updatedAt: 101 })], deleted }))
  expect(plan.decisions.write).toEqual({ [decisionKey(cup('b', 1))]: 'Повторить' })
  expect(plan.decisions.skipped.map(entry => entry.reason)).toEqual(['чашка удалена'])
})

it('keeps any existing local decision', () => {
  const plan = planPersonalRestore(
    backup({ decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }] }),
    local({ decisions: new Map([[JSON.stringify(['a', 100]), 'Не повторять']]) }),
    records({ logs: [cup('a', 100)] }),
  )
  expect(plan.decisions.write).toEqual({})
  expect(plan.decisions.kept).toEqual([decisionKey(cup('a', 100))])
})

it('links a trial source only when both exact records are live', () => {
  const source = cup('a', 100)
  const plan = planPersonalRestore(backup({ trialSources: [
    { recipeId: 'r1', logId: 'a', logCreatedAt: 100 },
    { recipeId: 'r2', logId: 'missing', logCreatedAt: 100 },
    { recipeId: 'r3', logId: 'a', logCreatedAt: 100 },
    { recipeId: 'r4', logId: 'a', logCreatedAt: 100 },
    { recipeId: 'r5', logId: 'a', logCreatedAt: 100 },
    { recipeId: 'r6', logId: 'a', logCreatedAt: 101 },
    { recipeId: 'r7', logId: 'Чашка a', logCreatedAt: 100 },
    { recipeId: 'r8', logId: 'a', logCreatedAt: 100, repeat: true },
  ] }), local({
    trialSources: new Map([
      ['r4', JSON.stringify(['a', 100])],
      ['r5', JSON.stringify(['other', 1])],
    ]),
  }), records({
    logs: [source],
    recipes: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'].map(id => recipe(id)),
    deleted: { r3: Number.MAX_SAFE_INTEGER },
  }))
  expect(plan.trialSources.write).toEqual({
    [sourceKey('r1')]: JSON.stringify(['a', 100]),
    [sourceKey('r8')]: JSON.stringify(['a', 100, 'repeat']),
  })
  expect(plan.trialSources.kept).toEqual([sourceKey('r4')])
  expect(plan.trialSources.conflicts).toEqual([{ key: sourceKey('r5'), reason: 'локальная связь другая' }])
  expect(plan.trialSources.skipped.map(entry => entry.reason))
    .toEqual(['чашки нет', 'рецепт удалён', 'ID совпал, запись другая', 'чашки нет'])
})

it('skips a trial source when its recipe is missing or deleted', () => {
  const plan = planPersonalRestore(backup({ trialSources: [
    { recipeId: 'gone', logId: 'a', logCreatedAt: 100 },
    { recipeId: 'dead', logId: 'a', logCreatedAt: 100 },
  ] }), local(), records({ logs: [cup('a', 100)], recipes: [recipe('dead')], deleted: { dead: 1 } }))
  expect(plan.trialSources.write).toEqual({})
  expect(plan.trialSources.skipped.map(entry => entry.reason)).toEqual(['рецепта нет', 'рецепт удалён'])
})

it('merges CVA by ID without overwriting local records', () => {
  const keep = cva('x', 'одна')
  const localCva = [keep]
  const plan = planPersonalRestore(backup({ cva: [cva('x', 'одна'), cva('x', 'другая'), cva('y')] }),
    local({ cva: localCva }), records())
  expect(plan.cva.kept).toEqual(['x'])
  expect(plan.cva.conflicts).toEqual([{ key: 'x', reason: 'тот же ID, другое содержимое' }])
  expect(JSON.parse(plan.cva.write[CVA_STORAGE])).toEqual([keep, cva('y')])
  expect(localCva).toEqual([keep])
})

it('matches CVA without an ID by canonical JSON', () => {
  const record = { ...cva(''), name: 'без id' }
  const plan = planPersonalRestore(backup({ cva: [record] }), local({ cva: [record] }), records())
  expect(plan.cva.write).toEqual({})
  expect(plan.cva.kept).toHaveLength(1)
})

it('is idempotent: applying the same file twice writes nothing new', () => {
  const personal = backup({
    decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }],
    trialSources: [{ recipeId: 'r', logId: 'a', logCreatedAt: 100 }],
    cva: [cva('x')],
  })
  const data = records({ logs: [cup('a', 100)], recipes: [recipe('r')] })
  const storage = new MemoryStorage()
  const first = planPersonalRestore(personal, local(), data)
  expect(applyPersonalRestore(first, storage)).toEqual({ written: Object.keys({ ...first.decisions.write, ...first.trialSources.write, ...first.cva.write }), failed: [] })
  const collected = collectPersonalBackup(storage)
  const second = planPersonalRestore(collected, local({
    decisions: new Map(collected.decisions.map(entry => [JSON.stringify([entry.logId, entry.logCreatedAt]), entry.decision])),
    trialSources: new Map(collected.trialSources.map(entry => [entry.recipeId,
      JSON.stringify(entry.repeat ? [entry.logId, entry.logCreatedAt, 'repeat'] : [entry.logId, entry.logCreatedAt])])),
    cva: collected.cva,
  }), data)
  expect(second.decisions.write).toEqual({})
  expect(second.trialSources.write).toEqual({})
  expect(second.cva.write).toEqual({})
  expect(second.decisions.kept).toHaveLength(1)
  expect(second.trialSources.kept).toHaveLength(1)
  expect(second.cva.kept).toHaveLength(1)
})

it('reports failed writes without throwing', () => {
  const plan = planPersonalRestore(
    backup({ decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }] }),
    local(), records({ logs: [cup('a', 100)] }),
  )
  const key = decisionKey(cup('a', 100))
  expect(applyPersonalRestore(plan, { setItem: () => { throw new Error('quota') }, getItem: () => null }))
    .toEqual({ written: [], failed: [key] })
  expect(applyPersonalRestore(plan, { setItem: () => {}, getItem: () => null }))
    .toEqual({ written: [], failed: [key] })
})

describe('повреждённая локальная CVA', () => {
  const storage = (value: string | null) => ({ getItem: (key: string) => key === 'brewmate.cva.103-104.v1' ? value : null })
  it('отличает нечитаемый ключ от пустого и валидного', () => {
    expect(unreadableCva(storage(null))).toBe(false)
    expect(unreadableCva(storage('[]'))).toBe(false)
    expect(unreadableCva(storage('not json'))).toBe(true)
    expect(unreadableCva(storage('[{"id":""}]'))).toBe(true)
  })
})


describe('B1 · явное снятие в том же ключе решения', () => {
  it('collect несёт снятие отдельным значением и переживает round-trip', () => {
    const storage = new MemoryStorage()
    storage.setItem(decisionKey(cup('a', 100)), DECISION_CLEARED_VALUE)
    const collected = collectPersonalBackup(storage)
    expect(collected.decisions).toEqual([])
    expect(collected.clearedDecisions).toEqual([{ logId: 'a', logCreatedAt: 100 }])
    expect(readPersonalBackup(collected)).toEqual(collected)
  })

  it('снять → экспорт → чистое устройство → старая копия не возвращает отметку', () => {
    const c = cup('a', 100)
    const source = new MemoryStorage()
    source.setItem(decisionKey(c), DECISION_CLEARED_VALUE)
    const file = readPersonalBackup(collectPersonalBackup(source))!
    const clean = new MemoryStorage()
    const first = planPersonalRestore(file, localPersonalState(collectPersonalBackup(clean)), records({ logs: [c] }))
    expect(first.cleared.write).toEqual({ [decisionKey(c)]: DECISION_CLEARED_VALUE })
    applyPersonalRestore(first, clean)
    expect(clean.getItem(decisionKey(c))).toBe(DECISION_CLEARED_VALUE)
    const old = backup({ decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }] })
    const second = planPersonalRestore(old, localPersonalState(collectPersonalBackup(clean)), records({ logs: [c] }))
    expect(second.decisions.write).toEqual({})
    expect(second.decisions.kept).toEqual([decisionKey(c)])
    applyPersonalRestore(second, clean)
    expect(clean.getItem(decisionKey(c))).toBe(DECISION_CLEARED_VALUE)
  })

  it('снятие восстанавливается только для живой чашки с точным id+createdAt', () => {
    const file = backup({ clearedDecisions: [{ logId: 'a', logCreatedAt: 100 }] })
    expect(planPersonalRestore(file, local(), records({ logs: [cup('a', 100)], deleted: { a: 500 } })).cleared.write).toEqual({})
    expect(planPersonalRestore(file, local(), records({ logs: [cup('a', 999)] })).cleared.write).toEqual({})
    expect(planPersonalRestore(file, local(), records({ logs: [] })).cleared.write).toEqual({})
    expect(planPersonalRestore(file, local(), records({ logs: [cup('a', 100)] })).cleared.write).toEqual({ [decisionKey(cup('a', 100))]: DECISION_CLEARED_VALUE })
  })

  it('старая копия без маркера переносит действующую отметку в чистый профиль', () => {
    const plan = planPersonalRestore(backup({ decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }] }), local(), records({ logs: [cup('a', 100)] }))
    expect(plan.decisions.write).toEqual({ [decisionKey(cup('a', 100))]: 'Повторить' })
  })

  it('saveDecision снимает одной записью; сбой сохраняет исходную отметку', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    try {
      const c = cup('a', 100)
      expect(saveDecision(c, null, 'Повторить')).toBe(true)
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => storage.getItem(k),
        setItem: () => { throw new Error('quota') },
        removeItem: (k: string) => storage.removeItem(k),
      })
      expect(saveDecision(c, 'Повторить', null)).toBe(false)
      expect(storage.getItem(decisionKey(c))).toBe('Повторить')
    } finally { vi.unstubAllGlobals() }
  })
})

describe('B2 · «Добавлено» считается по успешным записям', () => {
  const personal = () => backup({
    decisions: [{ logId: 'a', logCreatedAt: 100, decision: 'Повторить' }],
    trialSources: [{ recipeId: 'r', logId: 'a', logCreatedAt: 100 }],
    cva: [cva('x')],
  })
  const data = () => records({ logs: [cup('a', 100)], recipes: [recipe('r')] })

  it('отказ записи CVA не называется добавлением и именует потерянное', () => {
    const plan = planPersonalRestore(personal(), local(), data())
    const storage = new MemoryStorage()
    const failing = { getItem: (k: string) => storage.getItem(k), setItem: (k: string, v: string) => { if (k === CVA_STORAGE) throw new Error('quota'); storage.setItem(k, v) } }
    const report = personalRestoreReport(plan, applyPersonalRestore(plan, failing))
    expect(report).toContain('Добавлено решений: 1')
    expect(report).toContain('Добавлено связей: 1')
    expect(report).not.toContain('Добавлено записей CVA: 1')
    expect(report).toContain('Не перенеслось: CVA')
    expect(storage.getItem(CVA_STORAGE)).toBeNull()
  })

  it('отказ записи решения именован отдельно от связей и CVA', () => {
    const plan = planPersonalRestore(personal(), local(), data())
    const storage = new MemoryStorage()
    const decisionK = decisionKey(cup('a', 100))
    const failing = { getItem: (k: string) => storage.getItem(k), setItem: (k: string, v: string) => { if (k === decisionK) throw new Error('quota'); storage.setItem(k, v) } }
    const report = personalRestoreReport(plan, applyPersonalRestore(plan, failing))
    expect(report).not.toContain('Добавлено решений: 1')
    expect(report).toContain('Добавлено связей: 1')
    expect(report).toContain('Добавлено записей CVA: 1')
    expect(report).toContain('Не перенеслось: решения (1)')
  })

  it('повтор после устранения сбоя дописывает недостающее без дублей', () => {
    const storage = new MemoryStorage()
    let failCva = true
    const guarded = { getItem: (k: string) => storage.getItem(k), setItem: (k: string, v: string) => { if (failCva && k === CVA_STORAGE) throw new Error('quota'); storage.setItem(k, v) } }
    applyPersonalRestore(planPersonalRestore(personal(), local(), data()), guarded)
    failCva = false
    const second = planPersonalRestore(personal(), localPersonalState(collectPersonalBackup(storage)), data())
    const report = personalRestoreReport(second, applyPersonalRestore(second, guarded))
    expect(report).toContain('Добавлено записей CVA: 1')
    expect(report).toContain('Сохранено локальных: 2')
    expect(report).not.toContain('Не удалось записать')
    expect(second.decisions.write).toEqual({})
    expect(second.trialSources.write).toEqual({})
    expect(JSON.parse(storage.getItem(CVA_STORAGE)!)).toEqual([cva('x')])
  })
})

it('round trips completed group reports without credentials, local conflicts win and late storage writes are protected', () => {
  const storage = new MemoryStorage()
  const id = 'a'.repeat(32)
  const key = 'brewmate.room-report.v1.'+id
  const report = {id,method:'sca-103-2024' as const,savedAt:100,lots:['Кения'],report:'BrewMate · CVA-103\nЯгоды: 1 из 2'}
  storage.setItem(key,JSON.stringify(report))
  storage.setItem('bm-room-session:'+id,JSON.stringify({kind:'host',key:'secret'}))
  const exported = collectPersonalBackup(storage)
  expect(exported.roomReports).toEqual([report])
  expect(JSON.stringify(exported)).not.toContain('secret')
  const parsed = readPersonalBackup(JSON.parse(JSON.stringify(exported)))!
  const target = new MemoryStorage()
  const plan = planPersonalRestore(parsed,local(),records())
  expect(applyPersonalRestore(plan,target)).toEqual({written:[key],failed:[]})
  expect(collectPersonalBackup(target).roomReports).toEqual([report])
  const same = planPersonalRestore(parsed,localPersonalState(collectPersonalBackup(target)),records())
  expect(same.roomReports.kept).toEqual([key])
  expect(same.roomReports.write).toEqual({})
  const conflict = planPersonalRestore(backup({roomReports:[{...report,report:'other'}]}),localPersonalState(collectPersonalBackup(target)),records())
  expect(conflict.roomReports.conflicts).toHaveLength(1)
  expect(conflict.roomReports.write).toEqual({})
  const invalid = new MemoryStorage()
  invalid.setItem(key,'unreadable original')
  expect(applyPersonalRestore(plan,invalid)).toEqual({written:[],failed:[key]})
  expect(invalid.getItem(key)).toBe('unreadable original')
  expect(() => readPersonalBackup(backup({roomReports:[report,{...report,report:'other'}]}))).toThrow()
})
