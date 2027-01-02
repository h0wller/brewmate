import { describe, expect, it, vi } from 'vitest'
import { buildPayload, emptyData, mergeData, sanitizeData } from './merge'
import type { GrindCheck, PhotoGrindProfile } from '../grind/store'
import type { DialInProfile } from '../beans/dialInProfile'
import type { BrewLog, Recipe } from '../types'

const recipe = (id: string, updatedAt?: number, title = id): Recipe => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], createdAt: 1, updatedAt,
})

const data = (p: Partial<ReturnType<typeof emptyData>>) => ({ ...emptyData(), ...p })

describe('mergeData', () => {
  it('объединяет записи с разными id', () => {
    const m = mergeData(data({ recipes: [recipe('a')] }), data({ recipes: [recipe('b')] }))
    expect(m.recipes.map(r => r.id).sort()).toEqual(['a', 'b'])
  })

  it('побеждает более свежая правка — с любой стороны', () => {
    const newer = mergeData(
      data({ recipes: [recipe('a', 5, 'local')] }),
      data({ recipes: [recipe('a', 9, 'remote')] }),
    )
    expect(newer.recipes[0].title).toBe('remote')

    const older = mergeData(
      data({ recipes: [recipe('a', 9, 'local')] }),
      data({ recipes: [recipe('a', 5, 'remote')] }),
    )
    expect(older.recipes[0].title).toBe('local')
  })

  it('при равном updatedAt (и у старых записей без него) побеждает локальная', () => {
    const same = mergeData(
      data({ recipes: [recipe('a', 5, 'local')] }),
      data({ recipes: [recipe('a', 5, 'remote')] }),
    )
    expect(same.recipes[0].title).toBe('local')

    const legacy = mergeData(
      data({ recipes: [recipe('a', undefined, 'local')] }),
      data({ recipes: [recipe('a', undefined, 'remote')] }),
    )
    expect(legacy.recipes[0].title).toBe('local')
  })

  it('удалённое локально не воскресает с сервера', () => {
    const m = mergeData(
      data({ deleted: { a: 10 } }),
      data({ recipes: [recipe('a', 5)] }),
    )
    expect(m.recipes).toHaveLength(0)
    expect(m.deleted).toEqual({ a: 10 })
  })

  it('удаление на другом устройстве доезжает до локальных данных', () => {
    const m = mergeData(
      data({ recipes: [recipe('a', 5)] }),
      data({ deleted: { a: 10 } }),
    )
    expect(m.recipes).toHaveLength(0)
  })

  it('запись, изменённая после удаления, остаётся', () => {
    const m = mergeData(
      data({ deleted: { a: 10 } }),
      data({ recipes: [recipe('a', 20)] }),
    )
    expect(m.recipes).toHaveLength(1)
  })

  it('журнал завариваний сливается так же: свежая правка и удаления', () => {
    const log = (id: string, updatedAt: number, notes: string) => ({
      id, title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [],
      startedAt: 1, durationS: 150, createdAt: 1, updatedAt, notes,
    })
    const m = mergeData(
      data({ logs: [log('a', 5, 'локально'), log('b', 1, 'b')] }),
      data({ logs: [log('a', 9, 'сервер'), log('c', 1, 'c')], deleted: { b: 3 } }),
    )
    expect(m.logs.map(l => l.id).sort()).toEqual(['a', 'c'])
    expect(m.logs.find(l => l.id === 'a')?.notes).toBe('сервер')
  })

  it('метки удалений объединяются по максимуму', () => {
    const m = mergeData(data({ deleted: { a: 5 } }), data({ deleted: { a: 9, b: 1 } }))
    expect(m.deleted).toEqual({ a: 9, b: 1 })
  })

  it('allows a newer tombstone to remove a log carrying opaque future provenance', () => {
    const baseLog = {
      id: 'opaque-delete', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const localEdit = { ...baseLog, updatedAt: 25, notes: 'offline edit' }
    const remoteFuture = {
      ...baseLog,
      updatedAt: 20,
      provenance: { version: 2, fields: { notes: { kind: 'verified_review', proof: 'opaque' } } },
    } as unknown as BrewLog

    const merged = mergeData(
      data({ logs: [localEdit], deleted: { 'opaque-delete': 30 } }),
      data({ logs: [remoteFuture] }),
    )

    expect(merged.logs).toEqual([])
    expect(merged.deleted['opaque-delete']).toBe(30)
  })

  it('rejects conflicting opaque metadata duplicates within either input collection', () => {
    const baseLog = {
      id: 'opaque-input-duplicate', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const future = {
      ...baseLog,
      updatedAt: 10,
      notes: 'content written by a future client',
      provenance: { version: 2, verification: { signature: 'opaque' } },
    } as unknown as BrewLog
    const newerLegacyDuplicate = {
      ...baseLog,
      updatedAt: 20,
      notes: 'legacy edit without opaque metadata',
    } as BrewLog

    expect(() => mergeData(
      data({ logs: [future, newerLegacyDuplicate] }),
      emptyData(),
    )).toThrow(/provenance неизвестной версии/)
    expect(() => mergeData(
      emptyData(),
      data({ logs: [future, newerLegacyDuplicate] }),
    )).toThrow(/provenance неизвестной версии/)
  })

  it('still merges identical opaque duplicates within one input collection', () => {
    const baseLog = {
      id: 'opaque-identical-input-duplicate', title: 'V60', method: 'v60',
      doseG: 15, waterG: 250, tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const provenance = { version: 2, verification: { signature: 'opaque' } }
    const older = { ...baseLog, updatedAt: 10, provenance } as unknown as BrewLog
    const newer = { ...baseLog, updatedAt: 20, provenance } as unknown as BrewLog

    const merged = mergeData(data({ logs: [older, newer] }), emptyData())

    expect(merged.logs).toHaveLength(1)
    expect(merged.logs[0].updatedAt).toBe(20)
    expect(merged.logs[0].provenance).toEqual(provenance)
  })

  it('checks every duplicate remote BrewLog ID for opaque future metadata conflicts', () => {
    const baseLog = {
      id: 'opaque-duplicate', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const localFuture = {
      ...baseLog,
      updatedAt: 20,
      notes: 'same content',
      provenance: { version: 2, fields: { notes: { kind: 'verified_review', proof: 'same' } } },
    } as unknown as BrewLog
    const matchingRemoteDuplicate = {
      ...baseLog,
      updatedAt: 10,
      notes: 'same content',
      provenance: { version: 2, fields: { notes: { kind: 'verified_review', proof: 'same' } } },
    } as unknown as BrewLog
    const conflictingRemoteDuplicate = {
      ...baseLog,
      updatedAt: 30,
      notes: 'different content',
      provenance: { version: 2, fields: { notes: { kind: 'verified_review', proof: 'other' } } },
    } as unknown as BrewLog

    expect(() => mergeData(
      data({ logs: [localFuture] }),
      data({ logs: [conflictingRemoteDuplicate, matchingRemoteDuplicate] }),
    )).toThrow(/provenance неизвестной версии/)
  })
})

describe('BrewLog provenance sanitization and compatibility', () => {
  const validEvidence = {
    version: 1,
    kind: 'instrument_reading',
    instrument: {
      type: 'scale',
      transport: 'web_bluetooth',
      driverId: 'futula',
      driverLabel: 'FUTULA / LFSmart',
    },
    sourceUnit: 'г',
    deviceValueG: 26.2,
    siteTareOffsetG: 1.5,
    deviceStable: true,
    receivedAtMs: 1_700_000_000_123,
  }

  const validProvenance = {
    version: 1,
    fields: {
      rating: { kind: 'user_reported', capturedAtMs: 1_700_000_000_000 },
      title: { kind: 'recipe_snapshot', capturedAtMs: 1_700_000_000_000, recipeId: 'recipe-1' },
    },
  }

  it('preserves valid v1 provenance and valid per-point evidence', () => {
    const rawLog = {
      id: 'log-1', title: 'V60', createdAt: 1, updatedAt: 2,
      notes: 'Clean cup',
      rating: 4,
      provenance: validProvenance,
      curve: [{ t: 4, g: 24.7, evidence: validEvidence }],
    }
    const clean = sanitizeData({ logs: [rawLog] }).logs[0]

    expect(clean.provenance).toEqual(validProvenance)
    expect(clean.curve).toEqual(rawLog.curve)
  })

  it('drops curve points whose timer or gram value is not a finite number', () => {
    const clean = sanitizeData({
      logs: [{
        id: 'log-1', title: 'V60', createdAt: 1,
        curve: [
          { t: 0, g: 0 },
          { t: Number.NaN, g: 10 },
          { t: 5, g: Number.POSITIVE_INFINITY },
          { t: null, g: 20 },
          { t: '7', g: 30 },
          { t: 10, g: 40 },
        ],
      }],
    }).logs[0]

    expect(clean.curve).toEqual([{ t: 0, g: 0 }, { t: 10, g: 40 }])
  })

  it('drops a non-array curve instead of letting it reach chart code', () => {
    const clean = sanitizeData({
      logs: [{ id: 'log-1', title: 'V60', createdAt: 1, curve: 'abcdef' }],
    }).logs[0]

    expect(clean.curve).toBeUndefined()
  })

  it('keeps valid edge values and does not mutate the input curve', () => {
    const curve = [{ t: 0, g: 0 }, { t: 0.5, g: -1.2 }, { t: 10, g: 24.7 }]
    const raw = { logs: [{ id: 'log-1', title: 'V60', createdAt: 1, curve }] }
    const clean = sanitizeData(raw).logs[0]

    expect(clean.curve).toEqual(curve)
    expect(raw.logs[0].curve).toEqual([{ t: 0, g: 0 }, { t: 0.5, g: -1.2 }, { t: 10, g: 24.7 }])
  })

  it('removes an invalid known v1 provenance block without dropping BrewLog values', () => {
    const rawLog = {
      id: 'log-1', title: 'V60', createdAt: 1, notes: 'Keep this note',
      provenance: {
        version: 1,
        fields: { rating: { kind: 'user_reported', capturedAtMs: Number.NaN } },
      },
      curve: [{ t: 4, g: 24.7 }],
    }
    const clean = sanitizeData({ logs: [rawLog] }).logs[0]

    expect(clean.provenance).toBeUndefined()
    expect(clean.notes).toBe('Keep this note')
    expect(clean.curve).toEqual(rawLog.curve)
  })

  it('removes only malformed point evidence while preserving point values and unknown future evidence', () => {
    const futureEvidence = { version: 2, kind: 'instrument_reading_v2', signature: 'opaque' }
    const clean = sanitizeData({
      logs: [{
        id: 'log-1', title: 'V60', createdAt: 1,
        curve: [
          { t: 1, g: 10, evidence: { ...validEvidence, receivedAtMs: -1 } },
          { t: 2, g: 20, evidence: futureEvidence },
          { t: 3, g: 30 },
        ],
      }],
    }).logs[0]

    expect(clean.curve).toEqual([
      { t: 1, g: 10 },
      { t: 2, g: 20, evidence: futureEvidence },
      { t: 3, g: 30 },
    ])
  })

  it('preserves unknown future provenance versions as opaque data', () => {
    const future = {
      version: 2,
      fields: { rating: { kind: 'human_review', reviewer: 'future-client' } },
      verification: { algorithm: 'v2', proof: 'opaque-token' },
    }
    const clean = sanitizeData({
      logs: [{ id: 'log-1', title: 'V60', createdAt: 1, provenance: future }],
    }).logs[0]

    expect(clean.provenance).toEqual(future)
  })

  it('preserves unknown field extensions inside a valid v1 provenance block', () => {
    const extended = {
      ...validProvenance,
      fields: {
        ...validProvenance.fields,
        futureField: { schema: 'opaque', value: 42 },
      },
    }
    const clean = sanitizeData({
      logs: [{ id: 'log-1', title: 'V60', rating: 4, createdAt: 1, provenance: extended }],
    }).logs[0]

    expect(clean.provenance).toEqual(extended)
  })

  it('keeps a winning BrewLog value and its provenance together during whole-record merge', () => {
    const baseLog: BrewLog = {
      id: 'log-1',
      title: 'V60',
      method: 'v60',
      doseG: 15,
      waterG: 250,
      tempC: 93,
      steps: [],
      startedAt: 1,
      durationS: 120,
      createdAt: 1,
    }
    const localLog: BrewLog = {
      ...baseLog,
      updatedAt: 10,
      notes: 'Local',
      provenance: { version: 1, fields: { notes: { kind: 'user_reported', capturedAtMs: 10 } } },
    }
    const remoteLog: BrewLog = {
      ...baseLog,
      updatedAt: 20,
      notes: 'Remote',
      provenance: { version: 1, fields: { notes: { kind: 'user_reported', capturedAtMs: 20 } } },
    }
    const merged = mergeData(data({ logs: [localLog] }), data({ logs: [remoteLog] }))

    expect(merged.logs[0].notes).toBe('Remote')
    expect(merged.logs[0].provenance).toEqual(remoteLog.provenance)
  })
})

describe('sanitizeData', () => {
  it('keeps recipe water as a clean snapshot without inventing measured values', () => {
    const data = sanitizeData({ recipes: [
      { id: 'planned', waterTdsBand: 'low', waterPlan: { id: 'profile', name: 'Фильтр', gh: 0, tds: -7, source: 'Private note' } },
      { id: 'invalid', waterPlan: { gh: 0 } },
      { id: 'old', waterTdsBand: 'high' },
    ] })
    expect(data.recipes[0]).toMatchObject({ waterTdsBand: 'low', waterPlan: { name: 'Фильтр', gh: 0 } })
    expect(data.recipes[0].waterPlan).toEqual({ name: 'Фильтр', gh: 0 })
    expect(data.recipes[1]).not.toHaveProperty('waterPlan')
    expect(data.recipes[2]).toMatchObject({ waterTdsBand: 'high' })
    expect(data.recipes[2]).not.toHaveProperty('waterPlan')
  })

  it('мусор на входе даёт пустые данные', () => {
    expect(sanitizeData(null)).toEqual(emptyData())
    expect(sanitizeData('строка')).toEqual(emptyData())
    expect(sanitizeData(42)).toEqual(emptyData())
  })

  it('отбрасывает записи без id и нечисловые метки удалений', () => {
    const d = sanitizeData({
      recipes: [{ id: 'x' }, null, 5, { title: 'без id' }],
      deleted: { a: 1, b: 'не число' },
    })
    expect(d.recipes).toHaveLength(1)
    expect(d.deleted).toEqual({ a: 1 })
  })

  it('preserves valid water TDS bands and drops invalid imported values', () => {
    const d = sanitizeData({
      recipes: [{ id: 'valid-recipe', waterTdsBand: 'low' }, { id: 'invalid-recipe', waterTdsBand: '120 ppm' }],
      logs: [{ id: 'valid-log', waterTdsBand: 'high' }, { id: 'invalid-log', waterTdsBand: 'hard' }],
    })
    expect(d.recipes[0].waterTdsBand).toBe('low')
    expect(d.recipes[1].waterTdsBand).toBeUndefined()
    expect(d.logs[0].waterTdsBand).toBe('high')
    expect(d.logs[1].waterTdsBand).toBeUndefined()
  })

  it('removes only the source for a TDS field dropped by sanitization', () => {
    const d = sanitizeData({
      logs: [{
        id: 'invalid-log',
        title: 'V60',
        waterTdsBand: 'hard',
        provenance: {
          version: 1,
          fields: {
            title: { kind: 'recipe_snapshot', capturedAtMs: 1_000, recipeId: 'recipe-1' },
            waterTdsBand: { kind: 'user_selected', capturedAtMs: 1_000, context: 'brew_context' },
          },
        },
      }],
    })
    expect(d.logs[0].waterTdsBand).toBeUndefined()
    expect(d.logs[0].provenance?.fields).toEqual({
      title: { kind: 'recipe_snapshot', capturedAtMs: 1_000, recipeId: 'recipe-1' },
    })
    expect(d.logs[0].title).toBe('V60')
  })

  it('старый помол-строка с сервера приводится к объекту', () => {
    const d = sanitizeData({ recipes: [{ id: 'x', grind: 'Comandante 24 клика' }], logs: [{ id: 'l', grind: 'мелко' }] })
    expect(d.recipes[0].grind).toEqual({ setting: 'Comandante 24 клика' })
    expect(d.logs[0].grind).toEqual({ setting: 'мелко' })
  })

  it('preserves usable journal grind and opaque evidence across a JSON round trip', () => {
    const provenance = { version: 2, fields: { opaque: true } }
    const evidence = { version: 3, opaque: 'preserve' }
    const d = sanitizeData({ logs: [
      { id: 'absent' },
      { id: 'legacy', grind: '24 клика' },
      { id: 'invalid', grind: null },
      { id: 'partial', grind: { setting: '22 клика', size: 'medium', grinder: { id: 12 } }, provenance, curve: [{ t: 1, g: 10, evidence }] },
    ] })
    expect(d.logs.map(log => log.grind)).toEqual([undefined, { setting: '24 клика' }, undefined, { setting: '22 клика', size: 'medium' }])
    expect(d.logs[3]).toMatchObject({ provenance, curve: [{ t: 1, g: 10, evidence }] })
    expect(sanitizeData(JSON.parse(JSON.stringify(d)))).toEqual(d)
  })

  it('rejects a sync payload when partially damaged grind snapshots differ in an opaque log', () => {
    const provenance = { version: 2, fields: { opaque: true } }
    const raw = (setting: string) => ({ logs: [{
      id: 'opaque-grind', updatedAt: 2,
      grind: { setting, size: 'medium', grinder: { id: 12 } },
      provenance,
    }] })
    const payload = (remote: ReturnType<typeof raw>) =>
      buildPayload(remote, mergeData(sanitizeData(raw('22 клика')), sanitizeData(remote)))

    expect(() => payload(raw('28 кликов'))).toThrow(/provenance неизвестной версии/)
    expect(payload(raw('22 клика'))).toMatchObject({
      logs: [{ grind: { setting: '22 клика', size: 'medium' }, provenance }],
    })
  })

  it.each([false, true])('serializes the actual ordinary LWW winner grind, malformed=%s', incomingDamaged => {
    const clean = { setting: '22 клика', size: 'medium' }
    const damaged = { ...clean, grinder: { id: 123 } }
    const older = { id: 'cup', updatedAt: 10, grind: incomingDamaged ? clean : damaged }
    const newer = { ...older, updatedAt: 20, grind: incomingDamaged ? damaged : clean }
    const merged = mergeData(sanitizeData({ logs: [older] }), sanitizeData({ logs: [newer] }))
    expect(merged.logs[0].grind).toEqual(clean)
    const payload = buildPayload({ logs: [newer] }, merged)
    expect(JSON.parse(JSON.stringify(payload)).logs).toEqual([newer])
  })

  it('permits identical retained raw grind and equivalent valid legacy representations with opaque provenance', () => {
    const provenance = { version: 2, fields: { opaque: true } }
    for (const [a, b] of [
      [{ setting: '22', grinder: { id: 123 } }, { grinder: { id: 123 }, setting: '22' }],
      ['22', { setting: '22' }],
    ]) {
      const local = sanitizeData({ logs: [{ id: 'cup', updatedAt: 10, grind: a, provenance }] })
      const remote = sanitizeData({ logs: [{ id: 'cup', updatedAt: 20, grind: b, provenance }] })
      expect(mergeData(local, remote).logs[0].updatedAt).toBe(20)
    }
  })

  it('honors a winning tombstone for conflicting retained raw grind', () => {
    const provenance = { version: 2, fields: { opaque: true } }
    const local = sanitizeData({ logs: [{ id: 'cup', updatedAt: 10, grind: { setting: '22', grinder: { id: 123 } }, provenance }], deleted: { cup: 30 } })
    const remote = sanitizeData({ logs: [{ id: 'cup', updatedAt: 20, grind: { setting: '22', grinder: { id: 456 } }, provenance }] })
    expect(mergeData(local, remote).logs).toEqual([])
  })

  it('принимает старый формат сервера без deleted и logs', () => {
    const d = sanitizeData({ recipes: [{ id: 'x' }], sessions: [], beans: [] })
    expect(d.deleted).toEqual({})
    expect(d.logs).toEqual([])
    expect(d.recipes).toHaveLength(1)
    expect(d.dialInProfiles).toEqual([])
    expect(d.photoProfiles).toEqual([])
  })
})

describe('замеры помола в слиянии', () => {
  const chk = (id: string, at: number, extra: Partial<GrindCheck> = {}): GrindCheck => ({
    id, at, setting: 20, size: 'medium', d10: 400, d50: 600, d90: 900, n: 300, createdAt: at, updatedAt: at, ...extra,
  })
  it('замеры с двух устройств объединяются, дубли по id не множатся', () => {
    const m = mergeData(
      data({ grindChecks: [chk('a', 1), chk('b', 2)] }),
      data({ grindChecks: [chk('b', 2), chk('c', 3)] }),
    )
    expect(m.grindChecks.map(c => c.id)).toEqual(['a', 'b', 'c'])   // от старых к новым
  })
  it('удалённый замер не возвращается с сервера', () => {
    const m = mergeData(
      data({ grindChecks: [], deleted: { a: 10 } }),
      data({ grindChecks: [chk('a', 1)] }),
    )
    expect(m.grindChecks).toEqual([])
  })
  it('старая копия без замеров читается: пусто, остальное цело', () => {
    const d = sanitizeData({ recipes: [recipe('a')] })
    expect(d.grindChecks).toEqual([])
    expect(d.recipes).toHaveLength(1)
  })
  it('замеры из файла проверяются: битые отброшены, createdAt восстанавливается из времени замера', () => {
    const d = sanitizeData({ grindChecks: [{ ...chk('a', 7), createdAt: undefined, updatedAt: undefined }, { id: 'x' }, 5] })
    expect(d.grindChecks).toHaveLength(1)
    expect(d.grindChecks[0].id).toBe('a')
    expect([d.grindChecks[0].createdAt, d.grindChecks[0].updatedAt]).toEqual([7, 7])
  })
  it('флаги и калибровка переживают слияние, побеждает более свежая правка', () => {
    const m = mergeData(
      data({ grindChecks: [chk('a', 1, { flags: [], calibrationFactor: 1, updatedAt: 5 })] }),
      data({ grindChecks: [chk('a', 1, { flags: ['clumps'], calibrationFactor: 0.9, updatedAt: 9 })] }),
    )
    expect(m.grindChecks).toHaveLength(1)
    expect(m.grindChecks[0]).toMatchObject({ flags: ['clumps'], calibrationFactor: 0.9, updatedAt: 9 })
  })
  it('повторный импорт той же копии не множит замеры', () => {
    const incoming = data({ grindChecks: [chk('a', 1, { flags: [] })] })
    const once = mergeData(data({ grindChecks: [chk('a', 1, { flags: [] })] }), incoming)
    expect(mergeData(once, incoming).grindChecks.map(c => c.id)).toEqual(['a'])
  })
  it('невалидные flags не доказывают качество, все замеры сохраняются', () => {
    const d = sanitizeData({
      grindChecks: [
        chk('mixed', 1, { flags: ['clumps', 'weird', 'clumps'] as never }),
        chk('old', 2),
        chk('nonArray', 3, { flags: 'clumps' as never }),
      ],
    })
    expect(d.grindChecks).toHaveLength(3)
    expect(Object.hasOwn(d.grindChecks.find(c => c.id === 'mixed')!, 'flags')).toBe(false)
    expect(Object.hasOwn(d.grindChecks.find(c => c.id === 'old')!, 'flags')).toBe(false)
    expect(Object.hasOwn(d.grindChecks.find(c => c.id === 'nonArray')!, 'flags')).toBe(false)
  })
})

describe('профили кофемолки в синхронизации', () => {
  const dialIn = (id: string, savedAt: number, extra: Partial<DialInProfile> = {}): DialInProfile => ({
    id, grinderId: 'c40', method: 'moccamaster', beanId: 'ethiopia', roastDate: '2026-10-01',
    sourceLogId: id, doseG: 20, waterG: 320, tempC: 93, steps: [{ duration: 240, pourTo: 320 }],
    positiveTrials: 3, totalTrials: 3, savedAt, ...extra,
  })
  const photo = (setting: number, updatedAt: number, extra: Partial<PhotoGrindProfile> = {}): PhotoGrindProfile => ({
    grinderId: 'c40', size: 'medium', setting, measuredSetting: setting, d50: 800, updatedAt, checkId: String(updatedAt), ...extra,
  })

  it('dial-in объединяется по естественному ключу, более свежий savedAt побеждает', () => {
    const merged = mergeData(
      data({ dialInProfiles: [dialIn('local-old', 10)] }),
      data({ dialInProfiles: [dialIn('remote-new', 20)] }),
    )
    expect(merged.dialInProfiles).toHaveLength(1)
    expect(merged.dialInProfiles[0].id).toBe('remote-new')
  })

  it('keeps dial-in profiles with different selected TDS bands separate during sync', () => {
    const merged = mergeData(
      data({ dialInProfiles: [dialIn('local-low', 10, { waterTdsBand: 'low' })] }),
      data({ dialInProfiles: [dialIn('remote-high', 20, { waterTdsBand: 'high' })] }),
    )
    expect(merged.dialInProfiles).toHaveLength(2)
    expect(merged.dialInProfiles.map(profile => profile.waterTdsBand).sort()).toEqual(['high', 'low'])
  })

  it('drops only invalid optional TDS metadata while keeping the synced dial-in profile', () => {
    const imported = { ...dialIn('legacy-invalid-band', 10), waterTdsBand: 'hard' }
    const sanitized = sanitizeData({ dialInProfiles: [imported] })
    expect(sanitized.dialInProfiles).toHaveLength(1)
    expect(sanitized.dialInProfiles[0].waterTdsBand).toBeUndefined()
    expect(sanitized.dialInProfiles[0].doseG).toBe(20)
    expect(sanitized.dialInProfiles[0].steps).toEqual([{ duration: 240, pourTo: 320 }])
  })

  it('учитывает tombstone для dial-in профиля', () => {
    const merged = mergeData(
      data({ dialInProfiles: [dialIn('removed', 10)], deleted: { removed: 15 } }),
      data({ dialInProfiles: [dialIn('removed', 10)] }),
    )
    expect(merged.dialInProfiles).toEqual([])
  })

  it('удаление свежего dial-in не возвращает старую версию того же естественного ключа', () => {
    const merged = mergeData(
      data({ dialInProfiles: [dialIn('old-id', 10)] }),
      data({ dialInProfiles: [dialIn('new-id', 20)], deleted: { 'new-id': 25 } }),
    )
    expect(merged.dialInProfiles).toEqual([])
  })

  it('photo-профиль объединяется по grinderId + size, побеждает updatedAt', () => {
    const merged = mergeData(
      data({ photoProfiles: [photo(12, 10), photo(15, 12, { size: 'coarse' })] }),
      data({ photoProfiles: [photo(18, 20), photo(11, 5, { size: 'coarse' })] }),
    )
    expect(merged.photoProfiles).toHaveLength(2)
    expect(merged.photoProfiles.find(p => p.size === 'medium')?.setting).toBe(18)
    expect(merged.photoProfiles.find(p => p.size === 'coarse')?.setting).toBe(15)
  })

  it('старый сервер без новых полей сохраняет остальное и даёт пустые профили', () => {
    const local = sanitizeData({ recipes: [recipe('legacy')] })
    const merged = mergeData(local, sanitizeData({ recipes: [], sessions: [], beans: [] }))
    expect(merged.recipes.map(r => r.id)).toEqual(['legacy'])
    expect(merged.dialInProfiles).toEqual([])
    expect(merged.photoProfiles).toEqual([])
  })
  it('bounds signature serialization for many identical opaque duplicate IDs', () => {
    const baseLog = {
      id: 'opaque-import-duplicate', title: 'V60', method: 'v60', doseG: 15,
      waterG: 250, tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
      provenance: {
        version: 2,
        fields: { notes: { kind: 'verified_review', proof: 'opaque' } },
        verification: { algorithm: 'future-v2', signature: 'opaque' },
      },
    } as unknown as BrewLog
    const duplicates = Array.from({ length: 100 }, (_, index) => ({
      ...baseLog,
      updatedAt: index + 1,
    }))

    const stringify = vi.spyOn(JSON, 'stringify')
    let merged: ReturnType<typeof mergeData>
    let serializationCalls = 0
    try {
      merged = mergeData(data({ logs: duplicates }), emptyData())
      serializationCalls = stringify.mock.calls.length
    } finally {
      stringify.mockRestore()
    }

    expect(merged!.logs).toHaveLength(1)
    expect(merged!.logs[0].updatedAt).toBe(100)
    expect(serializationCalls).toBeLessThan(4_000)
  })
})

describe('cupping assessment data compatibility', () => {
  const session = {
    id: 'session-1', title: 'Test cupping', form: 'sca' as const, createdAt: 1, updatedAt: 2,
    lots: [{
      id: 'lot-1', name: 'Lot 1', assessmentVersion: 2 as const, defectsReviewed: false,
      quality: { aroma: null, flavor: 7 },
      cups: { sweetness: [null, true], uniformity: [null], clean: [false] },
      defects: [], notes: '',
    }],
  }

  it('sanitizeData and mergeData preserve not-evaluated values and assessment version', () => {
    const sanitized = sanitizeData({ sessions: [session] })
    const merged = mergeData(data({ sessions: sanitized.sessions }), emptyData())

    expect(merged.sessions[0].lots[0]).toMatchObject({
      assessmentVersion: 2,
      defectsReviewed: false,
      quality: { aroma: null, flavor: 7 },
      cups: { sweetness: [null, true], uniformity: [null], clean: [false] },
    })
  })

  it('buildPayload keeps the cupping assessment markers for sync', () => {
    const payload = buildPayload({}, data({ sessions: [session] }))

    expect(payload.sessions).toEqual([session])
  })
})

describe('buildPayload', () => {
  it('сохраняет поля, которых эта версия не знает', () => {
    const p = buildPayload({ recipes: [], futureThing: { x: 1 } }, data({ recipes: [recipe('a')] }))
    expect(p.futureThing).toEqual({ x: 1 })
    expect((p.recipes as unknown[]).length).toBe(1)
  })
  it('слитые данные главнее серверных, мусорный ответ сервера не ломает', () => {
    expect(buildPayload(null, data({})).deleted).toEqual({})
    expect(buildPayload([1, 2], data({})).recipes).toEqual([])
    expect(buildPayload('x', data({ recipes: [recipe('z')] })).recipes).toHaveLength(1)
  })
  it('refuses to merge conflicting BrewLog copies when either has opaque future provenance', () => {
    const baseLog = {
      id: 'opaque-log', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const future = {
      ...baseLog,
      updatedAt: 10,
      notes: 'written by newer client',
      provenance: {
        version: 2,
        fields: { notes: { kind: 'verified_review', proof: 'opaque' } },
        verification: { algorithm: 'future-v2', signature: 'opaque' },
      },
    } as unknown as BrewLog
    const legacyEdit = { ...baseLog, updatedAt: 20, notes: 'offline edit' } as BrewLog

    expect(() => mergeData(data({ logs: [legacyEdit] }), data({ logs: [future] })))
      .toThrow(/provenance неизвестной версии/)
    expect(() => mergeData(data({ logs: [future] }), data({ logs: [legacyEdit] })))
      .toThrow(/provenance неизвестной версии/)
  })

  it('merges identical future-provenance copies when only updatedAt and key order differ', () => {
    const baseLog = {
      id: 'opaque-log', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const futureLocal = {
      ...baseLog, updatedAt: 20, notes: 'same content',
      provenance: {
        version: 2,
        fields: { notes: { kind: 'verified_review', proof: 'opaque' } },
        verification: { algorithm: 'future-v2', signature: 'opaque' },
      },
    } as unknown as BrewLog
    const futureRemote = {
      ...baseLog, updatedAt: 10, notes: 'same content',
      provenance: {
        verification: { signature: 'opaque', algorithm: 'future-v2' },
        fields: { notes: { proof: 'opaque', kind: 'verified_review' } },
        version: 2,
      },
    } as unknown as BrewLog

    const merged = mergeData(data({ logs: [futureLocal] }), data({ logs: [futureRemote] }))

    expect(merged.logs).toHaveLength(1)
    expect(merged.logs[0].updatedAt).toBe(20)
    expect(merged.logs[0].provenance).toEqual(futureLocal.provenance)
  })

  it('refuses conflicting records when either contains opaque future point evidence', () => {
    const baseLog = {
      id: 'opaque-evidence-log', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const futureEvidenceLog = {
      ...baseLog,
      updatedAt: 10,
      curve: [{
        t: 120,
        g: 240,
        evidence: { version: 2, kind: 'verified_scale_reading', payload: { proof: 'opaque' } },
      }],
    } as unknown as BrewLog
    const oldLocalEdit = {
      ...baseLog, updatedAt: 20, notes: 'offline legacy edit',
      curve: [{ t: 120, g: 240 }],
    } as BrewLog

    expect(() => mergeData(data({ logs: [oldLocalEdit] }), data({ logs: [futureEvidenceLog] })))
      .toThrow(/provenance неизвестной версии/)
  })

  it('merges structurally identical future evidence when only updatedAt and key order differ', () => {
    const baseLog = {
      id: 'opaque-evidence-same', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const local = {
      ...baseLog, updatedAt: 20,
      curve: [{
        t: 120, g: 240,
        evidence: { version: 2, kind: 'verified_scale_reading', payload: { proof: 'opaque', source: 'scale' } },
      }],
    } as unknown as BrewLog
    const remote = {
      ...baseLog, updatedAt: 10,
      curve: [{
        g: 240, t: 120,
        evidence: { payload: { source: 'scale', proof: 'opaque' }, kind: 'verified_scale_reading', version: 2 },
      }],
    } as unknown as BrewLog

    const merged = mergeData(data({ logs: [local] }), data({ logs: [remote] }))

    expect(merged.logs).toHaveLength(1)
    expect(merged.logs[0].updatedAt).toBe(20)
    expect(merged.logs[0].curve).toEqual(local.curve)
  })







})
