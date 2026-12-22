import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeStorageError } from '../storageError'

afterEach(() => vi.unstubAllGlobals())
import { activeCalibrationFactor, capChecks, curvePoints, loadChecks, sanitizeChecks, sanitizePhotoProfiles, saveChecks, savePhotoProfiles } from './store'
import type { GrindCheck, PhotoGrindProfile } from './store'
import { SIEVE_REFERENCES } from './target'

const c = (p: Partial<GrindCheck>): GrindCheck => ({
  id: 'a', at: 1, setting: 20, size: 'medium', d10: 400, d50: 600, d90: 900, n: 300, ...p,
})

describe('условные ориентиры ситовых фракций', () => {
  it('сохраняет существующие условные значения для совместимости', () => {
    expect(SIEVE_REFERENCES['under-600']).toEqual({ label: '< 600 мкм (проход 600)', minUm: 250, maxUm: 600, d50Um: 450 })
    expect(SIEVE_REFERENCES['600-900']).toEqual({ label: '600–900 мкм (между 600 и 900)', minUm: 600, maxUm: 900, d50Um: 735 })
    expect(SIEVE_REFERENCES['900-1400']).toEqual({ label: '900–1400 мкм (между 900 и 1400)', minUm: 900, maxUm: 1400, d50Um: 1122 })
    expect(SIEVE_REFERENCES['over-1400']).toEqual({ label: '> 1400 мкм (остаток на 1400)', minUm: 1400, maxUm: 2000, d50Um: 1620 })
  })
})

describe('замеры помола', () => {
  it('мусор из хранилища отбрасывается', () => {
    expect(sanitizeChecks(null)).toEqual([])
    expect(sanitizeChecks([null, 1, { id: 'x' }, c({ d50: -1 }), c({ size: 'huge' as never }), c({ d50: NaN })])).toEqual([])
    expect(sanitizeChecks([c({}), { ...c({ id: 'b' }), taste: 'weird' }]).map(x => x.taste)).toEqual([undefined, undefined])
  })
  it('сохраняет только известные источники замера и не ломает старые записи', () => {
    expect(sanitizeChecks([c({ source: 'sieve' }), c({ id: 'photo', source: 'photo' }), c({ id: 'bad', source: 'other' as never })]).map(x => x.source)).toEqual(['sieve', 'photo', undefined])
  })
  it('сохраняет валидные ситовые поля и принимает оптический референс без настройки', () => {
    const [saved] = sanitizeChecks([c({ id: 'sieve', source: 'sieve', setting: undefined, sieveBracket: '600-900', rawD50: 810, calibrationFactor: 0.91 })])
    expect(saved).toMatchObject({ source: 'sieve', sieveBracket: '600-900', rawD50: 810, calibrationFactor: 0.91 })
    expect(saved.setting).toBeUndefined()
    const [invalid] = sanitizeChecks([c({ sieveBracket: 'not-a-bracket' as never, rawD50: -1, calibrationFactor: 2 })])
    expect(invalid.sieveBracket).toBeUndefined()
    expect(invalid.rawD50).toBeUndefined()
    expect(invalid.calibrationFactor).toBeUndefined()
  })

  it('activeCalibrationFactor использует медиану ситовых референсов, игнорируя обычные фото', () => {
    const checks = [
      c({ id: 's1', source: 'sieve', grinderId: 'g', calibrationFactor: 0.8 }),
      c({ id: 's2', source: 'sieve', grinderId: 'g', calibrationFactor: 1.0 }),
      c({ id: 's3', source: 'sieve', grinderId: 'g', calibrationFactor: 1.2 }),
      c({ id: 'photo', source: 'photo', grinderId: 'g', calibrationFactor: 0.6 }),
      c({ id: 'other', source: 'sieve', grinderId: 'other', calibrationFactor: 1.4 }),
    ]
    expect(activeCalibrationFactor(checks, 'g')).toBe(1)
    expect(activeCalibrationFactor(checks, 'missing')).toBe(1.1)
    expect(activeCalibrationFactor([c({ source: 'photo', calibrationFactor: 0.7 })], 'g')).toBe(1)
    expect(activeCalibrationFactor([], 'g')).toBe(1)
  })

  it('never trains a grinder curve on nominal sieve D50, even with photo and factor evidence', () => {
    const photo = c({ id: 'photo', source: 'photo', grinderId: 'g', setting: 20, d50: 520, at: 1 })
    const sieve = c({
      id: 'sieve', source: 'sieve', grinderId: 'g', setting: 20, at: 5,
      sieveBracket: '600-900', rawD50: 810, calibrationFactor: 0.91, d50: 735,
    })
    const sieveOnly = { ...sieve, id: 'sieve-only', setting: 30 }
    const legacy = c({ id: 'legacy', grinderId: 'g', setting: 40, d50: 950, at: 2 })
    const other = c({ id: 'other', grinderId: 'other', setting: 50, d50: 1000 })
    const checks = sanitizeChecks([photo, sieve, sieveOnly, legacy, other])
    const snapshot = JSON.stringify(checks)

    expect(curvePoints(checks, 'g').sort((a, b) => a.setting - b.setting)).toEqual([
      { setting: 20, d50: 520 },
      { setting: 40, d50: 950 },
    ])
    expect(curvePoints([sieve], 'g')).toEqual([])
    expect(activeCalibrationFactor(checks, 'g')).toBe(0.91)
    expect(JSON.stringify(checks)).toBe(snapshot)
    expect(checks.find(check => check.id === 'sieve')).toMatchObject({
      source: 'sieve', rawD50: 810, d50: 735, calibrationFactor: 0.91,
    })
  })

  it('точки кривой: только своя кофемолка, по настройке — самый свежий замер', () => {
    const list = [
      c({ id: '1', setting: 20, d50: 500, at: 1, grinderId: 'g' }),
      c({ id: '2', setting: 20, d50: 520, at: 5, grinderId: 'g' }),
      c({ id: '3', setting: 30, d50: 760, at: 2, grinderId: 'g' }),
      c({ id: '4', setting: 25, d50: 999, at: 3, grinderId: 'other' }),
      c({ id: 'sieve-optical-only', source: 'sieve', setting: undefined, grinderId: 'g', d50: 735, at: 8 }),
      c({ id: 'legacy-fake-sieve', source: 'sieve', setting: 12, grinderId: 'g', d50: 735, n: 0, at: 9 }),
    ]
    const pts = curvePoints(list, 'g').sort((a, b) => a.setting - b.setting)
    expect(pts).toEqual([{ setting: 20, d50: 520 }, { setting: 30, d50: 760 }])
  })
})

describe('лимит замеров', () => {
  it('остаются самые свежие по времени, независимо от порядка в списке', () => {
    const many = Array.from({ length: 230 }, (_, i) => c({ id: 'id' + i, at: 1000 - i }))   // от новых к старым
    const kept = capChecks(many)
    expect(kept).toHaveLength(200)
    expect(kept[0].at).toBe(801)          // самые старые 30 отброшены
    expect(kept.at(-1)!.at).toBe(1000)
  })
  it('старый замер без createdAt получает его из времени замера; logId сохраняется', () => {
    const [x] = sanitizeChecks([{ ...c({ id: 'q', at: 42 }), logId: 'log1' }])
    expect([x.createdAt, x.updatedAt, x.logId]).toEqual([42, 42, 'log1'])
  })
})

describe('флаги качества и калибровка в замерах', () => {
  it('старая запись без flags остаётся без поля, пустой массив сохраняется', () => {
    const [old, none, some] = sanitizeChecks([
      c({ id: 'old' }), c({ id: 'none', flags: [] }), c({ id: 'some', flags: ['clumps', 'few_particles'] }),
    ])
    expect(Object.hasOwn(old, 'flags')).toBe(false)
    expect(none.flags).toEqual([])
    expect(some.flags).toEqual(['clumps', 'few_particles'])
  })

  it('неизвестные флаги отбрасываются, дубли схлопываются, не-массив = нет поля', () => {
    const [dedup] = sanitizeChecks([c({ flags: ['clumps', 'weird', 'clumps', 'low_resolution'] as never })])
    expect(dedup.flags).toEqual(['clumps', 'low_resolution'])
    const [bad] = sanitizeChecks([c({ flags: 'clumps' as never })])
    expect(Object.hasOwn(bad, 'flags')).toBe(false)
    const [allBad] = sanitizeChecks([c({ flags: ['weird', 'other'] as never })])
    expect(allBad.flags).toEqual([])
  })

  it('калибровка фото сохраняется, включая 1 («без поправки»), в пределах 0.55..1.45', () => {
    const saved = (calibrationFactor: number) => sanitizeChecks([c({ source: 'photo', calibrationFactor })])[0].calibrationFactor
    expect(saved(1)).toBe(1)
    expect(saved(0.88)).toBe(0.88)
    expect(saved(0.55)).toBe(0.55)
    expect(saved(1.45)).toBe(1.45)
    expect(saved(1.46)).toBeUndefined()
    expect(saved(0.54)).toBeUndefined()
  })

  it('JSON-круговорот не теряет старые и новые поля', () => {
    const list = sanitizeChecks([
      c({ id: 'old' }),
      c({ id: 'new', source: 'photo', calibrationFactor: 0.88, flags: ['clumps'] }),
      c({ id: 'empty', source: 'photo', calibrationFactor: 1, flags: [] }),
      c({ id: 'sieve', source: 'sieve', sieveBracket: '600-900', rawD50: 810, calibrationFactor: 0.91, d50: 735 }),
    ])
    expect(sanitizeChecks(JSON.parse(JSON.stringify(list)))).toEqual(list)
  })

  it('save/load возвращают тот же набор', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    })
    const list = [c({ id: 'old' }), c({ id: 'new', source: 'photo', flags: ['clumps'], calibrationFactor: 0.9 })]
    expect(saveChecks(list)).toBe(true)
    expect(loadChecks()).toEqual(sanitizeChecks(list))
  })
})

describe('профили помола по фото', () => {
  const profile: PhotoGrindProfile = {
    grinderId: 'comandante-c40', size: 'medium_fine', setting: 18, measuredSetting: 20,
    d50: 620, updatedAt: 100, checkId: 'check-1',
  }
  it('сохраняет отдельную рекомендацию для конкретной кофемолки и размера', () => {
    expect(sanitizePhotoProfiles([profile])).toEqual([profile])
  })
  it('отбрасывает профиль с отсутствующей кофемолкой или некорректным D50', () => {
    expect(sanitizePhotoProfiles([{ ...profile, grinderId: '' }, { ...profile, d50: 0 }])).toEqual([])
  })

  it('возвращает false и уведомляет при ошибке сохранения замеров и фото-профилей', () => {
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('QuotaExceededError') } })
    const errors: string[] = []
    const unsubscribe = subscribeStorageError(error => errors.push(error.key))
    expect(saveChecks([c({})])).toBe(false)
    expect(savePhotoProfiles([profile])).toBe(false)
    unsubscribe()
    expect(errors).toEqual(['brewmate.grindchecks.v1', 'brewmate.photo-grind-profiles.v1'])
  })

  it('preserves corrupted bytes: saveChecks refuses to overwrite damaged JSON', () => {
    const store = new Map<string, string>([['brewmate.grindchecks.v1', '{protected-synthetic-json']])
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    })
    const errors: string[] = []
    const unsubscribe = subscribeStorageError(error => errors.push(error.key))
    expect(saveChecks([c({})])).toBe(false)
    unsubscribe()
    expect(store.get('brewmate.grindchecks.v1')).toBe('{protected-synthetic-json')
    expect(errors).toEqual(['brewmate.grindchecks.v1'])
  })

  it('preserves corrupted bytes: savePhotoProfiles refuses to overwrite damaged JSON', () => {
    const store = new Map<string, string>([['brewmate.photo-grind-profiles.v1', '{broken']])
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    })
    const errors: string[] = []
    const unsubscribe = subscribeStorageError(error => errors.push(error.key))
    expect(savePhotoProfiles([profile])).toBe(false)
    unsubscribe()
    expect(store.get('brewmate.photo-grind-profiles.v1')).toBe('{broken')
    expect(errors).toEqual(['brewmate.photo-grind-profiles.v1'])
  })

  it('preserves corrupted bytes: saveChecks refuses non-array JSON', () => {
    const store = new Map<string, string>([['brewmate.grindchecks.v1', '{"not":"array"}']])
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    })
    expect(saveChecks([c({})])).toBe(false)
    expect(store.get('brewmate.grindchecks.v1')).toBe('{"not":"array"}')
  })

  it('allows normal save when storage is valid or empty', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    })
    expect(saveChecks([c({ id: 'x' })])).toBe(true)
    expect(store.has('brewmate.grindchecks.v1')).toBe(true)
    expect(saveChecks([c({ id: 'y' })])).toBe(true)
  })
})
