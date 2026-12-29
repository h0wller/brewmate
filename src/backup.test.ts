import { describe, expect, it, vi } from 'vitest'
import { backupFileName, dialInProfilesToRestore, hasProfile, makeBackup, parseBackupJson, prepareLocalBackupDownload, profileToRestore, assertNoLiveBeanBackupCollision, readBackupFile, MAX_BACKUP_FILE_BYTES } from './backup'
import { RAW_JSON_MAX_LENGTH } from './rawJsonInspection'
import { blankCva } from './cupping/cva'
import type { DialInProfile } from './beans/dialInProfile'
import type { GrindCheck, PhotoGrindProfile } from './grind/store'
import { emptyData, mergeData, sanitizeData } from './sync/merge'
import { emptyProfile } from './grinders/profile'
import type { BrewLog, GrinderProfile } from './types'

const mine: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: { medium: '24' } }
const photoProfile: PhotoGrindProfile = { grinderId: 'comandante-c40', size: 'medium', setting: 24, measuredSetting: 22, d50: 800, updatedAt: 100, checkId: 'check-1' }

const dialInProfile = (p: Partial<DialInProfile> = {}): DialInProfile => ({
  id: 'c40:moccamaster:trial-1', grinderId: 'comandante-c40', method: 'moccamaster',
  beanId: 'bean-1', beanName: 'Ethiopia', roastDate: '2026-10-01', sourceLogId: 'trial-1',
  doseG: 20, waterG: 320, tempC: 93, grindSize: 'medium_coarse',
  steps: [{ duration: 240, pourTo: 320 }], positiveTrials: 3, totalTrials: 3, savedAt: 100,
  ...p,
})

describe('резервная копия', () => {
  it('содержит все данные, замеры помола и профиль кофемолки', () => {
    const b = makeBackup({ ...emptyData(), grindChecks: [], photoProfiles: [photoProfile], dialInProfiles: [dialInProfile()] }, mine, '2026-10-26T00:00:00.000Z', [dialInProfile()])
    expect(b.app).toBe('brewmate')
    expect(b.grinderProfile).toEqual(mine)
    expect(b.dialInProfiles).toEqual([dialInProfile()])
    expect(b.photoProfiles).toEqual([photoProfile])
    for (const k of ['recipes', 'sessions', 'beans', 'logs', 'grindChecks', 'dialInProfiles', 'photoProfiles', 'deleted']) expect(k in b).toBe(true)
    expect(backupFileName(b.exportedAt)).toBe('brewmate-2026-10-26.json')
  })
  it('копия переживает JSON и читается обратно без потерь', () => {
    const b = JSON.parse(JSON.stringify(makeBackup(emptyData(), mine, undefined, [dialInProfile()])))
    expect(sanitizeData(b).grindChecks).toEqual([])
    expect(sanitizeData(b).photoProfiles).toEqual([])
    expect(sanitizeData(b).dialInProfiles).toEqual([dialInProfile()])
    expect(profileToRestore(b, emptyProfile())).toEqual(mine)
    expect(dialInProfilesToRestore(b, []).map(p => p.id)).toEqual([dialInProfile().id])
  })
  it('сохраняет dial-in и photo-профили в JSON-копии и принимает старый формат без них', () => {
    const b = makeBackup({ ...emptyData(), dialInProfiles: [dialInProfile()], photoProfiles: [photoProfile] }, mine)
    const parsed = sanitizeData(parseBackupJson(JSON.stringify(b)))
    expect(parsed.dialInProfiles).toEqual([dialInProfile()])
    expect(parsed.photoProfiles).toEqual([photoProfile])
    expect(sanitizeData({ recipes: [] }).dialInProfiles).toEqual([])
    expect(sanitizeData({ recipes: [] }).photoProfiles).toEqual([])
  })

  it('preserves selected water TDS bands in backup and restore data', () => {
    const data = {
      ...emptyData(),
      recipes: [{ id: 'r', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 1, waterTdsBand: 'low' as const }],
      logs: [{ id: 'l', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], startedAt: 1, durationS: 150, createdAt: 1, waterTdsBand: 'high' as const }],
    }
    const backup = makeBackup(data, mine)
    const restored = sanitizeData(parseBackupJson(JSON.stringify(backup)))
    expect(restored.recipes[0].waterTdsBand).toBe('low')
    expect(restored.logs[0].waterTdsBand).toBe('high')
  })

  it('keeps the saved recipe origin through backup and restore', () => {
    const planOrigin = {
      version: 1 as const,
      kind: 'base' as const,
      source: 'Базовый рецепт Hario Switch',
      reason: 'Нет подтверждённого рецепта обжарщика.',
      considered: ['Метод · Hario Switch'],
      lotSourceUrl: 'https://shop.tastycoffee.ru/coffee/ethiopia-mukera-anaerobic',
    }
    const recipe = {
      id: 'origin', title: 'Switch', method: 'hario-switch', doseG: 12, waterG: 200, tempC: 93,
      steps: [{ duration: 120, pourTo: 200 }], createdAt: 1, planOrigin,
    }
    const restored = sanitizeData(parseBackupJson(JSON.stringify(makeBackup({ ...emptyData(), recipes: [recipe] }, mine))))
    expect(restored.recipes[0].planOrigin).toEqual(planOrigin)
  })

  it('keeps exact V60 mix snapshots apart on restore and never invents missing doses', () => {
    const plan = { title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }], createdAt: 1 }
    const composition = { name: 'Фильтр', gh: 40, alkalinity: 0 }
    const stock = { name: 'Mg', axis: 'gh' as const, concentration: 1000, ml: 40 }
    const mix = { finalMl: 1000, base: { gh: 0, alkalinity: 0 }, parts: [stock] }
    const waterPlan = { ...composition, mix }
    const waterSnapshot = { ...composition, mix: { ...mix, parts: [{ ...stock, concentration: 2000, ml: 20 }] } }
    const data = {
      ...emptyData(),
      recipes: [{ ...plan, id: 'exact', waterPlan }, { ...plan, id: 'old', waterPlan: composition }],
      logs: [{ ...plan, id: 'cup', startedAt: 1, durationS: 180, waterPlan, waterSnapshot }],
    }
    const backup = makeBackup(data, mine)
    const restored = sanitizeData(parseBackupJson(JSON.stringify(backup)))
    expect(restored.recipes.map(recipe => recipe.waterPlan)).toEqual([waterPlan, composition])
    expect(restored.logs[0]).toMatchObject({ waterPlan, waterSnapshot })
    const broken = JSON.parse(JSON.stringify(backup))
    delete broken.recipes[0].waterPlan.mix.parts[0].ml
    const recovered = sanitizeData(parseBackupJson(JSON.stringify(broken)))
    expect(recovered.recipes[0].waterPlan).toEqual(composition)
    expect(recovered.logs[0].waterSnapshot).toEqual(waterSnapshot)
  })

  it('rejects malformed backup JSON for the import error handler', () => {
    expect(() => parseBackupJson('{broken json')).toThrow()
  })

  it('sanitizes broken profiles and merges imports with local profiles', () => {
    const local = dialInProfile({ id: 'local', beanId: 'local-bean' })
    const imported = dialInProfile({ id: 'imported', beanId: 'imported-bean' })
    const invalid = { ...imported, doseG: -1 }
    expect(dialInProfilesToRestore({ dialInProfiles: [imported, invalid, null] }, [local])).toEqual([local, imported])
    expect(dialInProfilesToRestore({ dialInProfiles: 'broken' }, [local])).toEqual([local])
    expect(dialInProfilesToRestore(null, [local])).toEqual([local])
  })
})

describe('восстановление «Моя кофемолка» из файла', () => {
  it('на устройстве без настроенной кофемолки — восстанавливается', () => {
    expect(profileToRestore({ grinderProfile: mine }, emptyProfile())).toEqual(mine)
  })
  it('уже настроенную не затирает', () => {
    expect(profileToRestore({ grinderProfile: { calibration: { fine: '10' } } }, mine)).toBeNull()
  })
  it('старый файл без профиля, мусор и пустой профиль — ничего не делают', () => {
    expect(profileToRestore({}, emptyProfile())).toBeNull()
    expect(profileToRestore(null, emptyProfile())).toBeNull()
    expect(profileToRestore({ grinderProfile: 'x' }, emptyProfile())).toBeNull()
    expect(profileToRestore({ grinderProfile: { calibration: {} } }, emptyProfile())).toBeNull()
  })
  it('hasProfile: только кофемолка или только калибровка — уже «настроено»', () => {
    expect(hasProfile(emptyProfile())).toBe(false)
    expect(hasProfile({ grinder: { id: 'x' }, calibration: {} })).toBe(true)
    expect(hasProfile({ calibration: { fine: '5' } })).toBe(true)
  })
})


describe('замеры помола в резервной копии', () => {
  const oldCheck: GrindCheck = {
    id: 'old', at: 1, createdAt: 1, updatedAt: 1, setting: 20, grinderId: 'c40', size: 'medium',
    d10: 400, d50: 600, d90: 900, n: 300,
  }
  const photoCheck: GrindCheck = {
    id: 'photo', at: 2, createdAt: 2, updatedAt: 2, source: 'photo', grinderId: 'c40', setting: 22, size: 'medium',
    d10: 420, d50: 640, d90: 980, n: 320, calibrationFactor: 1, flags: [], taste: 'ok',
  }
  const sieveCheck: GrindCheck = {
    id: 'sieve', at: 3, createdAt: 3, updatedAt: 3, source: 'sieve', sieveBracket: '600-900', rawD50: 810,
    calibrationFactor: 0.91, setting: 22, grinderId: 'c40', size: 'medium_coarse',
    d10: 600, d50: 735, d90: 900, n: 300, flags: ['clumps', 'few_particles'], taste: 'ok',
  }
  const backupOf = (checks: GrindCheck[]) =>
    makeBackup({ ...emptyData(), grindChecks: checks }, mine, '2026-12-20T00:00:00.000Z')
  const restored = (checks: GrindCheck[]) =>
    sanitizeData(parseBackupJson(JSON.stringify(backupOf(checks))))

  it('старые замеры без новых полей переживают JSON-копию без изменений', () => {
    const [r] = restored([oldCheck]).grindChecks
    expect(r).toEqual(oldCheck)
    expect(Object.hasOwn(r, 'flags')).toBe(false)
  })

  it('флаги, калибровка и ситовые поля сохраняются', () => {
    expect(restored([photoCheck, sieveCheck]).grindChecks).toEqual([photoCheck, sieveCheck])
  })

  it('confirmed physical optics witness survives backup and merge without promoting legacy rows', () => {
    const witness = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef', redClix: false }
    const bound: GrindCheck = { ...photoCheck, grinderId: witness.id, grinderProfile: witness }
    const imported = restored([oldCheck, bound])
    expect(imported.grindChecks).toEqual([oldCheck, bound])
    expect(mergeData(imported, imported).grindChecks).toEqual([oldCheck, bound])
    expect(Object.hasOwn(imported.grindChecks[0], 'grinderProfile')).toBe(false)
  })

  it('повторный импорт той же копии не создаёт дублей', () => {
    const local = sanitizeData(backupOf([photoCheck, sieveCheck]))
    const imported = restored([photoCheck, sieveCheck])
    const once = mergeData(local, imported)
    const twice = mergeData(once, imported)
    expect(twice.grindChecks.map(c => c.id)).toEqual(['photo', 'sieve'])
    expect(twice.grindChecks).toEqual(once.grindChecks)
  })

  it('неизвестные flags при импорте означают неизвестное качество, все записи остаются', () => {
    const raw = {
      ...emptyData(),
      grindChecks: [
        { ...oldCheck, flags: 'clumps' },
        { ...oldCheck, id: 'mixed', flags: ['clumps', 'weird', 'clumps'] },
        { ...oldCheck, id: 'legacy' },
      ],
    }
    const d = sanitizeData(parseBackupJson(JSON.stringify(raw)))
    expect(Object.hasOwn(d.grindChecks[0], 'flags')).toBe(false)
    expect(Object.hasOwn(d.grindChecks[1], 'flags')).toBe(false)
    expect(d.grindChecks.map(c=>c.id)).toEqual([oldCheck.id,'mixed','legacy'])
    expect(Object.hasOwn(d.grindChecks[2], 'flags')).toBe(false)
  })
})

describe('BrewLog provenance backup compatibility', () => {
  it('preserves field provenance and point evidence through JSON backup round-trip', () => {
    const log: BrewLog = {
      id: 'log-1',
      title: 'V60',
      method: 'v60',
      doseG: 18,
      waterG: 288,
      tempC: 93,
      steps: [],
      startedAt: 1_000,
      durationS: 180,
      rating: 5,
      finalG: 24,
      curve: [{
        t: 180,
        g: 24,
        evidence: {
          version: 1,
          kind: 'instrument_reading',
          instrument: {
            type: 'scale',
            transport: 'web_bluetooth',
            driverId: 'futula',
            driverLabel: 'FUTULA / LFSmart',
          },
          sourceUnit: 'г',
          deviceValueG: 25.5,
          siteTareOffsetG: 1.5,
          deviceStable: true,
          receivedAtMs: 1_700_000_000_123,
        },
      }],
      provenance: {
        version: 1,
        fields: {
          title: { kind: 'recipe_snapshot', capturedAtMs: 1_700_000_000_000, recipeId: 'recipe-1' },
          rating: { kind: 'user_reported', capturedAtMs: 1_700_000_000_500 },
        },
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_500,
    }
    const data = { ...emptyData(), logs: [log] }
    const backup = makeBackup(data, mine, '2026-12-03T08:00:00.000Z')
    const decoded = parseBackupJson(JSON.stringify(backup))
    const restored = sanitizeData(decoded)

    expect(restored.logs).toEqual([log])
  })

  it('keeps legacy BrewLog backups without provenance unchanged', () => {
    const legacy = {
      id: 'legacy',
      title: 'Old V60',
      method: 'v60',
      doseG: 15,
      waterG: 250,
      tempC: 92,
      steps: [],
      startedAt: 1,
      durationS: 120,
      finalG: 200,
      curve: [{ t: 120, g: 200 }],
      createdAt: 1,
    }
    const backup = makeBackup({ ...emptyData(), logs: [legacy] }, mine)
    const restored = sanitizeData(parseBackupJson(JSON.stringify(backup)))

    expect(restored.logs).toEqual([legacy])
    expect(restored.logs[0].provenance).toBeUndefined()
  })

  it('preserves unknown provenance extensions and future evidence across JSON backup round-trip', () => {
    const extensible = {
      id: 'future-v1',
      title: 'V60 with an additive provenance field',
      method: 'v60',
      doseG: 18,
      waterG: 288,
      tempC: 93,
      steps: [],
      startedAt: 1_000,
      durationS: 180,
      createdAt: 181_000,
      provenance: {
        version: 1,
        fields: {
          futureField: { schema: 'future-v1', value: { opaque: true } },
        },
        futureMetadata: { retained: true },
      },
    } as unknown as BrewLog
    const futureEvidenceLog = {
      id: 'future-v2',
      title: 'V60 with future scale evidence',
      method: 'v60',
      doseG: 18,
      waterG: 288,
      tempC: 93,
      steps: [],
      startedAt: 1_000,
      durationS: 180,
      createdAt: 181_000,
      curve: [{
        t: 180,
        g: 24,
        evidence: {
          version: 2,
          kind: 'future_instrument_reading',
          payload: { signature: 'opaque' },
        },
      }],
      provenance: {
        version: 2,
        fields: { rating: { kind: 'future_review', proof: 'opaque' } },
        verifier: { algorithm: 'future-v2', signature: 'opaque' },
      },
      futureLogField: { schemaVersion: 3, value: 'keep' },
    } as unknown as BrewLog
    const data = { ...emptyData(), logs: [extensible, futureEvidenceLog] }
    const backup = makeBackup(data, mine, '2026-12-04T06:00:00.000Z')
    const decoded = parseBackupJson(JSON.stringify(backup))
    const restored = sanitizeData(decoded)

    expect(restored.logs).toEqual([extensible, futureEvidenceLog])
  })

})


describe('backup import preflight protects opaque curve evidence (#127)', () => {
  const opaque = { version: 2, kind: 'future', payload: { proof: 'opaque' } }
  const log = {
    id: 'opaque-backup', title: 'V60', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, steps: [],
    startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
  }
  const backupWith = (t: unknown, g: unknown, evidence?: unknown, deleted = {}) =>
    JSON.stringify({ ...emptyData(), logs: [{ ...log, curve: [{ t: 0, g: 0 }, { t, g, evidence }] }], deleted })

  it.each([[null, 240], [120, null], ['120', 240], [120, '240']])(
    'rejects incompatible point (%s, %s) before sanitization',
    (t, g) => {
      expect(() => parseBackupJson(backupWith(t, g, opaque))).toThrow(/provenance неизвестной версии/)
    },
  )

  it.each([null, 42, undefined])('rejects an invalid-ID record with opaque evidence (%s)', id => {
    for (const t of [null, 120]) {
      const raw = { ...emptyData(), recipes: [{ id: 'keep-recipe' }], logs: [
        { ...log, id, curve: [{ t, g: 240, evidence: opaque }] },
      ] }
      expect(() => parseBackupJson(JSON.stringify(raw))).toThrow(/provenance неизвестной версии/)
    }
  })

  it('rejects invalid-ID log-level opaque provenance before import', () => {
    expect(() => parseBackupJson(JSON.stringify({
      ...emptyData(), logs: [{ ...log, id: null, provenance: opaque }],
    }))).toThrow(/provenance неизвестной версии/)
  })

  it('still filters invalid-ID legacy logs without opaque metadata', () => {
    const raw = { ...emptyData(), logs: [{ ...log, id: null }] }
    expect(sanitizeData(parseBackupJson(JSON.stringify(raw))).logs).toEqual([])
  })

  it('does not silently discard future evidence in an imported file with a tombstone', () => {
    expect(() => parseBackupJson(backupWith(null, 240, opaque, { [log.id]: 30 })))
      .toThrow(/provenance неизвестной версии/)
  })

  it('preserves valid opaque evidence through the import boundary', () => {
    const restored = sanitizeData(parseBackupJson(backupWith(120, 240, opaque)))
    expect(restored.logs[0].curve).toEqual([{ t: 0, g: 0 }, { t: 120, g: 240, evidence: opaque }])
  })

  it('still permits normal cleanup of malformed points without opaque evidence', () => {
    const restored = sanitizeData(parseBackupJson(backupWith(null, 240)))
    expect(restored.logs[0].curve).toEqual([{ t: 0, g: 0 }])
  })

  it('still permits normal cleanup of malformed v1 points', () => {
    const restored = sanitizeData(parseBackupJson(backupWith(120, null, { version: 1 })))
    expect(restored.logs[0].curve).toEqual([{ t: 0, g: 0 }])
  })
})

describe('import timestamp preflight (#221)', () => {
  const recipe = (overrides: Record<string, unknown> = {}) => ({
    id: 'r1', title: 'Test', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [],
    createdAt: 1, updatedAt: 100, ...overrides,
  })

  it('rejects string updatedAt before any write', () => {
    const text = JSON.stringify({ recipes: [recipe({ updatedAt: 'not-a-number' })] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «updatedAt»/)
  })

  it('rejects Infinity from 1e309 before decoding', () => {
    const text = '{"recipes":[{"id":"r1","title":"Test","method":"v60","doseG":15,"waterG":250,"tempC":92,"steps":[],"createdAt":1,"updatedAt":1e309}]}'
    expect(() => parseBackupJson(text)).toThrow(/точность/)
  })

  it('rejects boolean updatedAt', () => {
    const text = JSON.stringify({ recipes: [recipe({ updatedAt: true })] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «updatedAt»/)
  })

  it('rejects object updatedAt', () => {
    const text = JSON.stringify({ recipes: [recipe({ updatedAt: { value: 100 } })] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «updatedAt»/)
  })

  it('rejects string createdAt', () => {
    const text = JSON.stringify({ recipes: [recipe({ createdAt: 'yesterday' })] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «createdAt»/)
  })

  it('rejects invalid startedAt in logs', () => {
    const text = JSON.stringify({ logs: [{ id: 'l1', startedAt: 'now', createdAt: 1 }] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «startedAt»/)
  })

  it('rejects explicitly null updatedAt; absent legacy values remain allowed', () => {
    // A missing legacy timestamp is distinguishable from explicit null.
    const text = JSON.stringify({ recipes: [recipe({ updatedAt: null })] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «updatedAt»/)
  })

  it('rejects null createdAt', () => {
    const text = JSON.stringify({ recipes: [recipe({ createdAt: null })] })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «createdAt»/)
  })

  it('allows missing updatedAt (legacy record)', () => {
    const text = JSON.stringify({ recipes: [{ id: 'r1', title: 'Test', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], createdAt: 1 }] })
    expect(() => parseBackupJson(text)).not.toThrow()
  })

  it('allows valid finite numbers', () => {
    const text = JSON.stringify({ recipes: [recipe({ updatedAt: 12345, createdAt: 1000 })] })
    expect(() => parseBackupJson(text)).not.toThrow()
  })

  it('validates inside measurement backup wrapper', () => {
    const inner = JSON.stringify({ recipes: [recipe({ updatedAt: 'bad' })] })
    const text = JSON.stringify({ app: 'brewmate-measurements-backup', version: 1, data: JSON.parse(inner) })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «updatedAt»/)
  })

  it('checks all list types: sessions, beans, logs', () => {
    expect(() => parseBackupJson(JSON.stringify({ sessions: [{ id: 's1', updatedAt: 'bad' }] }))).toThrow(/updatedAt/)
    expect(() => parseBackupJson(JSON.stringify({ beans: [{ id: 'b1', createdAt: 'bad' }] }))).toThrow(/createdAt/)
    expect(() => parseBackupJson(JSON.stringify({ logs: [{ id: 'l1', updatedAt: [] }] }))).toThrow(/updatedAt/)
  })

  it('tombstone with invalid updatedAt is rejected before filtering', () => {
    const text = JSON.stringify({
      deleted: { r1: 10000 },
      recipes: [recipe({ updatedAt: 'not-a-number' })],
    })
    expect(() => parseBackupJson(text)).toThrow(/некорректным полем «updatedAt»/)
  })

  it('equal valid dates: both allowed, merge resolves normally', () => {
    const text = JSON.stringify({ recipes: [recipe({ updatedAt: 500 })] })
    expect(() => parseBackupJson(text)).not.toThrow()
    const data = sanitizeData(parseBackupJson(text))
    const local = { ...emptyData(), recipes: [recipe({ updatedAt: 500, title: 'local' })] }
    const merged = mergeData(local, data)
    expect(merged.recipes[0].title).toBe('local')
  })

  it('rejects duplicate JSON keys before JSON.parse', () => {
    // Raw JSON with duplicate "title" key — must be rejected by raw inspection,
    // not silently resolved by JSON.parse (which keeps the last value)
    const rawText = '{"recipes":[{"id":"r1","title":"correct","title":"wrong","updatedAt":100}]}'
    expect(() => parseBackupJson(rawText)).toThrow(/дублирующиеся ключи/)
  })

  it('rejects duplicate updatedAt key: valid value lost, invalid would win', () => {
    // {"updatedAt": 100, "updatedAt": "bad"} → JSON.parse gives "bad"
    // Raw inspection must catch this before JSON.parse erases the valid 100
    const rawText = '{"recipes":[{"id":"r1","title":"Test","method":"v60","doseG":15,"waterG":250,"tempC":92,"steps":[],"createdAt":1,"updatedAt":100,"updatedAt":"bad"}]}'
    expect(() => parseBackupJson(rawText)).toThrow(/дублирующиеся ключи/)
  })

  it('rejects duplicate keys with escaped names', () => {
    // "\u0069d" decodes to "id" — same key, must be detected as duplicate
    const rawText = '{"recipes":[{"id":"r1","\\u0069d":"r2","title":"Test","updatedAt":100}]}'
    expect(() => parseBackupJson(rawText)).toThrow(/дублирующиеся ключи/)
  })

  it('rejects duplicate keys at nested level', () => {
    const rawText = '{"recipes":[{"id":"r1","grind":{"setting":"22","setting":"24"}}]}'
    expect(() => parseBackupJson(rawText)).toThrow(/дублирующиеся ключи/)
  })

  it('rejects duplicate keys in deleted tombstones', () => {
    const rawText = '{"deleted":{"r1":100,"r1":200}}'
    expect(() => parseBackupJson(rawText)).toThrow(/дублирующиеся ключи/)
  })

  it('rejects oversized input (raw_json_limit, >50MB)', () => {
    // RAW_JSON_MAX_LENGTH = 50MB (raised from 8MB for BrewMate backups)
    const bigValue = 'x'.repeat(50 * 1024 * 1024 + 1)
    const text = JSON.stringify({ recipes: [{ id: 'r1', title: bigValue }] })
    expect(() => parseBackupJson(text)).toThrow(/слишком большой/)
  })

  it('allows a backup with many valid recipe records below the old limit', () => {
    // A backup with many recipes/logs should fit under 50MB
    // 8MB was too small; 50MB accommodates real user data
    const recipes = Array.from({ length: 5000 }, (_, i) => ({
      id: `r${i}`, title: `Recipe ${i}`, method: 'v60', doseG: 15, waterG: 250,
      tempC: 92, steps: [], createdAt: i, updatedAt: i + 1000,
    }))
    const text = JSON.stringify({ recipes })
    // ~5000 recipes × ~100 bytes each ≈ 500KB, well under both limits
    expect(text.length).toBeLessThan(8 * 1024 * 1024)
    expect(() => parseBackupJson(text)).not.toThrow()
  })

  it('allows backup with large curve data (simulating real brew logs)', () => {
    // Real brew logs have curve points (t, g pairs). Simulate a backup
    // with enough curve data to exceed the old 8MB limit.
    const logs = Array.from({ length: 2000 }, (_, i) => ({
      id: `l${i}`, title: `Cup ${i}`, method: 'v60', doseG: 15, waterG: 250,
      tempC: 92, steps: [], startedAt: i, durationS: 180, createdAt: i, updatedAt: i + 180,
      curve: Array.from({ length: 100 }, (_, j) => ({ t: j * 2, g: j * 3 })),
    }))
    const text = JSON.stringify({ logs })
    // Medium-size curve data remains valid.
    expect(() => parseBackupJson(text)).not.toThrow()
  })

  it('accepts a realistic curve-heavy backup above the old 8 Mi limit', () => {
    const curve = Array.from({ length: 100 }, (_, j) => ({ t: j * 2, g: j * 3 }))
    const logs = Array.from({ length: 6000 }, (_, i) => ({
      id: `l${i}`, title: `Cup ${i}`, method: 'v60', doseG: 15, waterG: 250,
      tempC: 92, steps: [], startedAt: i, durationS: 180, createdAt: i, updatedAt: i + 180, curve,
    }))
    const text = JSON.stringify({ logs })
    expect(text.length).toBeGreaterThan(8 * 1024 * 1024)
    expect(text.length).toBeLessThan(RAW_JSON_MAX_LENGTH)
    expect(() => parseBackupJson(text)).not.toThrow()
  })

  it('accepts text just below the configured bound without truncating opaque values', () => {
    const prefix = '{"notes":"'
    const suffix = '"}'
    const note = 'x'.repeat(RAW_JSON_MAX_LENGTH - prefix.length - suffix.length)
    const parsed = parseBackupJson(prefix + note + suffix) as { notes: string }
    expect(parsed.notes).toBe(note)
  })

  it('rejects excessive depth (raw_json_limit)', () => {
    // RAW_JSON_MAX_DEPTH = 256; create nested arrays exceeding it
    let deep = '0'
    for (let i = 0; i < 300; i++) deep = '[' + deep + ']'
    const text = '{"recipes":[' + deep + ']}'
    expect(() => parseBackupJson(text)).toThrow(/слишком большой/)
  })

  it('allows normal old valid copies', () => {
    // A typical old backup: recipes with valid dates, logs without updatedAt (legacy)
    const text = JSON.stringify({
      app: 'brewmate',
      version: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      recipes: [
        { id: 'r1', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], createdAt: 1000, updatedAt: 2000 },
        { id: 'r2', title: 'Old recipe', method: 'v60', doseG: 18, waterG: 300, tempC: 93, steps: [], createdAt: 500 },
      ],
      logs: [
        { id: 'l1', title: 'Cup', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], startedAt: 1000, durationS: 180, createdAt: 1000, updatedAt: 1180 },
        { id: 'l2', title: 'Legacy cup', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], startedAt: 500, durationS: 180, createdAt: 500 },
      ],
      beans: [{ id: 'b1', name: 'Ethiopia', createdAt: 1000, updatedAt: 1000 }],
      sessions: [],
      grindChecks: [],
      dialInProfiles: [],
      photoProfiles: [],
      deleted: {},
    })
    expect(() => parseBackupJson(text)).not.toThrow()
    const data = sanitizeData(parseBackupJson(text))
    expect(data.recipes).toHaveLength(2)
    expect(data.logs).toHaveLength(2)
  })
})

describe('round-trip own exports and defect detection (#221)', () => {
  const recipe = (overrides: Record<string, unknown> = {}) => ({
    id: 'r1', title: 'Test', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [],
    createdAt: 1, updatedAt: 100, ...overrides,
  })
  const log = (overrides: Record<string, unknown> = {}) => ({
    id: 'l1', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [],
    startedAt: 1000, durationS: 180, createdAt: 1000, updatedAt: 1180, ...overrides,
  })

  // --- Round-trip: old records without timestamps ---
  it('round-trips old records without updatedAt (legacy)', () => {
    const legacyRecipe = { id: 'r1', title: 'Legacy', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], createdAt: 1 }
    const text = JSON.stringify({ recipes: [legacyRecipe] })
    const parsed = parseBackupJson(text) as any
    expect('updatedAt' in parsed.recipes[0]).toBe(false)
    const data = sanitizeData(parsed)
    expect(data.recipes[0].updatedAt).toBeUndefined()
  })

  it('round-trips old logs without updatedAt', () => {
    const legacyLog = { id: 'l1', title: 'Old', method: 'v60', doseG: 15, waterG: 250, tempC: 92, steps: [], startedAt: 1, durationS: 120, createdAt: 1 }
    const text = JSON.stringify({ logs: [legacyLog] })
    const parsed = parseBackupJson(text) as any
    expect('updatedAt' in parsed.logs[0]).toBe(false)
    const data = sanitizeData(parsed)
    expect(data.logs[0].updatedAt).toBeUndefined()
  })

  // --- Round-trip: curves ---
  it('round-trips brew log curves with valid points', () => {
    const logWithCurve = log({ curve: [{ t: 0, g: 0 }, { t: 60, g: 120 }, { t: 180, g: 250 }] })
    const text = JSON.stringify({ logs: [logWithCurve] })
    const data = sanitizeData(parseBackupJson(text))
    expect(data.logs[0].curve).toEqual([{ t: 0, g: 0 }, { t: 60, g: 120 }, { t: 180, g: 250 }])
  })

  it('round-trips curves with opaque evidence (version != 1)', () => {
    // Opaque evidence (unknown version) is retained byte-for-byte
    const logWithEvidence = log({
      curve: [{
        t: 180, g: 24,
        evidence: { version: 2, kind: 'future_instrument', opaque: 'preserve' },
      }],
    })
    const text = JSON.stringify({ logs: [logWithEvidence] })
    const data = sanitizeData(parseBackupJson(text))
    expect(data.logs[0]?.curve?.[0]?.evidence).toEqual({ version: 2, kind: 'future_instrument', opaque: 'preserve' })
  })

  // --- Round-trip: deletion markers (tombstones) ---
  it('round-trips deletion tombstones', () => {
    const text = JSON.stringify({ deleted: { 'r1': 10000, 'l1': 20000 } })
    const data = sanitizeData(parseBackupJson(text))
    expect(data.deleted).toEqual({ 'r1': 10000, 'l1': 20000 })
  })

  it('round-trips empty deletion markers', () => {
    const text = JSON.stringify({ deleted: {} })
    const data = sanitizeData(parseBackupJson(text))
    expect(data.deleted).toEqual({})
  })

  // --- Round-trip: unknown fields (opaque provenance) ---
  it('round-trips unknown provenance version fields', () => {
    const logWithOpaque = log({
      provenance: { version: 2, fields: { unknown: { kind: 'future', data: 'preserve' } } },
    })
    const text = JSON.stringify({ logs: [logWithOpaque] })
    // Version 2 provenance should be preserved (not rejected)
    const data = sanitizeData(parseBackupJson(text))
    expect(data.logs[0].provenance).toEqual({ version: 2, fields: { unknown: { kind: 'future', data: 'preserve' } } })
  })

  // --- Defect: ID collisions ---
  it('ID collision: same ID with different createdAt is caught by assertNoLiveBeanBackupCollision', () => {
    // This is tested at the merge level, not parseBackupJson level
    // The collision check happens in importJson after sanitizeData
    const local = { ...emptyData(), beans: [{ id: 'b1', name: 'Local', createdAt: 1000, updatedAt: 1000 }] }
    const incoming = sanitizeData({ beans: [{ id: 'b1', name: 'Incoming', createdAt: 2000, updatedAt: 2000 }] })
    // assertNoLiveBeanBackupCollision should throw
    expect(() => assertNoLiveBeanBackupCollision(local, incoming)).toThrow(/разные записи о зерне/)
  })

  // --- Defect: conflicting versions (opaque provenance) ---
  it('opaque evidence with valid curve coordinates is preserved (not discarded)', () => {
    // wouldDiscardOpaqueCurveEvidence only triggers when the curve sample
    // has INVALID coordinates AND opaque evidence. With valid t/g, the
    // sample is kept and its opaque evidence is preserved.
    const raw = JSON.stringify({
      logs: [{
        id: 'l1', updatedAt: 100,
        curve: [{ t: 0, g: 0, evidence: { version: 99, opaque: true } }],
      }],
    })
    const data = sanitizeData(parseBackupJson(raw))
    expect(data.logs[0]?.curve?.[0]?.evidence).toEqual({ version: 99, opaque: true })
  })

  it('opaque evidence with invalid coordinates is rejected (would be discarded)', () => {
    // When the curve sample has invalid t/g AND opaque evidence,
    // wouldDiscardOpaqueCurveEvidence throws to prevent silent data loss.
    const raw = JSON.stringify({
      logs: [{
        id: 'l1', updatedAt: 100,
        curve: [{ t: 'bad', g: 0, evidence: { version: 99, opaque: true } }],
      }],
    })
    expect(() => parseBackupJson(raw)).toThrow(/provenance неизвестной версии/)
  })

  // --- Defect: resurrection of deleted records ---
  it('resurrection: record with updatedAt <= tombstone is filtered', () => {
    const local = { ...emptyData(), deleted: { 'r1': 10000 } }
    const incoming = sanitizeData({ recipes: [recipe({ id: 'r1', updatedAt: 5000 })] })
    const merged = mergeData(local, incoming)
    expect(merged.recipes).toHaveLength(0)
  })

  it('resurrection: record with updatedAt > tombstone survives', () => {
    const local = { ...emptyData(), deleted: { 'r1': 10000 } }
    const incoming = sanitizeData({ recipes: [recipe({ id: 'r1', updatedAt: 15000 })] })
    const merged = mergeData(local, incoming)
    expect(merged.recipes).toHaveLength(1)
  })

  // --- 50MB limit: units check ---
  it('50MB limit is in UTF-16 code units (not bytes)', () => {
    // RAW_JSON_MAX_LENGTH = 50 * 1024 * 1024 code units
    // For ASCII: ~50MB of text
    // Cyrillic BMP characters: one UTF-16 code unit, typically two UTF-8 bytes.
    // This is documented in rawJsonInspection.ts
    expect(RAW_JSON_MAX_LENGTH).toBe(50 * 1024 * 1024)
  })

  // --- Rejection before any write ---
  it('preflight rejects invalid inputs before returning data', () => {
    // The key invariant: parseBackupJson either returns valid data or throws.
    // It never returns partial/ambiguous data.
    // Callers (importJson) only proceed if parseBackupJson returns.
    const cases = [
      '{"recipes":[{"id":"r1","updatedAt":"bad"}]}',  // invalid timestamp
      '{"recipes":[{"id":"r1","title":"a","title":"b"}]}',  // duplicate key
      '{"recipes":[{"id":"r1","updatedAt":1e309}]}',  // Infinity from 1e309
    ]
    for (const text of cases) {
      expect(() => parseBackupJson(text)).toThrow()
    }
    // null is valid JSON and returns null (handled as "no data" by caller)
    expect(parseBackupJson('null')).toBeNull()
  })
})

describe('личные данные в копии', () => {
  /* The download path reads the browser storage: decisions, trial links and CVA live outside AppData. */
  it('includes personal decisions, trial links and CVA in the downloaded backup', () => {
    const values = new Map<string, string>()
    const fake = {
      get length() { return values.size },
      key: (i: number) => [...values.keys()][i] ?? null,
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => { values.set(k, String(v)) },
      removeItem: (k: string) => { values.delete(k) },
      clear: () => values.clear(),
    } as Storage
    vi.stubGlobal('localStorage', fake)
    try {
      fake.setItem('brewmate.decision.v1.' + JSON.stringify(['cup-1', 100]), 'Повторить')
      fake.setItem('brewmate.trial-source.v1.recipe-1', JSON.stringify(['cup-1', 100, 'repeat']))
      fake.setItem('brewmate.cva.103-104.v1', JSON.stringify([{ ...blankCva(), id: 'cva-1', name: 'Мукера' }]))
      const file = prepareLocalBackupDownload(emptyData(), emptyProfile(), '2026-12-21T00:00:00.000Z')
      const saved = JSON.parse(file.text)
      expect(saved.personal).toMatchObject({
        version: 1,
        decisions: [{ logId: 'cup-1', logCreatedAt: 100, decision: 'Повторить' }],
        trialSources: [{ recipeId: 'recipe-1', logId: 'cup-1', logCreatedAt: 100, repeat: true }],
      })
      expect(saved.personal.cva).toMatchObject([{ id: 'cva-1', name: 'Мукера' }])
      fake.clear()
      const id = 'a'.repeat(32)
      const report = {id,method:'sca-103-2024',savedAt:100,lots:['Кения'],report:'CVA-103'}
      fake.setItem('brewmate.room-report.v1.'+id,JSON.stringify(report))
      fake.setItem('bm-room-session:'+id,JSON.stringify({kind:'host',key:'private-secret'}))
      const reportOnly = prepareLocalBackupDownload(emptyData(),emptyProfile(),'2026-12-21T00:00:00.000Z')
      expect(JSON.parse(reportOnly.text).personal.roomReports).toEqual([report])
      expect(reportOnly.text).not.toContain('private-secret')
    } finally { vi.unstubAllGlobals() }
  })
})

describe('raw numeric fidelity and merge timestamps (#221)', () => {
  it.each([
    '{"deleted":{"cup":9007199254740993}}',
    '{"deleted":{"cup":1e-400}}',
    '{"logs":[{"id":"cup","curve":[{"t":1.0,"g":0.10000000000000001}]}]}',
    '{"logs":[{"id":"cup","provenance":{"version":2,"opaque":1.7976931348623158e308}}]}',
    '{"recipes":[{"id":"a","opaque":-0}]}',
  ])('refuses numeric information loss from %s', raw => {
    expect(() => parseBackupJson(raw)).toThrow(/точност|числ/)
  })
  it.each([
    '{"deleted":{"cup":"10"}}',
    '{"deleted":{"cup":null}}',
    '{"deleted":[100]}',
    '{"grindChecks":[{"id":"g","at":1,"updatedAt":"bad"}]}',
    '{"photoProfiles":[{"grinderId":"g","updatedAt":"bad"}]}',
    '{"dialInProfiles":[{"id":"p","savedAt":null}]}',
    '{"recipes":[{"id":"r","updatedAt":9007199254740992}]}',
    '{"beans":[{"id":"b","createdAt":1.5}]}',
  ])('refuses invalid merge timestamps from %s', raw => {
    expect(() => parseBackupJson(raw)).toThrow(/некорректн/)
  })
  it('accepts equivalent decimal/exponent spellings and JSON-shaped strings', () => {
    expect(parseBackupJson('{"recipes":[{"id":"r","doseG":1.50e1,"opaque":"1e-400","updatedAt":1e3}]}')).toEqual({ recipes:[{id:'r',doseG:15,opaque:'1e-400',updatedAt:1000}] })
  })
  it('bounds numerical token processing', () => {
    expect(() => parseBackupJson('{"recipes":[{"id":"r","opaque":1.' + '0'.repeat(1023) + '}]}')).toThrow(/слишком большой/)
  })
})

 describe('file read guard for raw backup import', () => {
  it('refuses oversized files without allocating their contents', async () => {
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
    await expect(readBackupFile({size:MAX_BACKUP_FILE_BYTES+1,arrayBuffer})).rejects.toThrow(/слишком большой/)
    expect(arrayBuffer).not.toHaveBeenCalled()
  })
  it('rejects malformed UTF-8 instead of silently inserting replacement characters', async () => {
    const file = new File([new Uint8Array([0x22,0xc0,0x22])], 'invalid.json')
    await expect(readBackupFile(file)).rejects.toThrow(/UTF-8/)
  })
  it('supports UTF-8 BOM, Russian text and ordinary numeric strings', async () => {
    const raw = { recipes:[{id:'r',title:'Кофе ☕',createdAt:100,opaque:'1e-400'}] }
    await expect(readBackupFile(new File(['\ufeff'+JSON.stringify(raw)], 'backup.json'))).resolves.toEqual(raw)
  })
})

describe('ambiguous incoming identities cannot be silently merged (#133)', () => {
  it.each(['recipes','sessions','beans','logs','grindChecks'])('rejects different live %s records sharing an ID inside one file', key => {
    const raw = {[key]: [{id:'same',createdAt:100,updatedAt:101}, {id:'same',createdAt:200,updatedAt:201}]}
    expect(() => parseBackupJson(JSON.stringify(raw))).toThrow(/одинаковым ID/)
  })
  it('does not reject two versions if a tombstone supersedes the older identity', () => {
    const raw = {beans:[{id:'same',createdAt:100,updatedAt:101},{id:'same',createdAt:200,updatedAt:201}],deleted:{same:150}}
    expect(() => parseBackupJson(JSON.stringify(raw))).not.toThrow()
  })
  it.each(['__proto__','constructor','toString'])('refuses a record ID that collides with the inherited tombstone lookup: %s', id => {
    expect(() => parseBackupJson(JSON.stringify({beans:[{id,createdAt:100,updatedAt:101}]}))).toThrow(/идентификатор/)
  })
  it('does not mistake opaque JSON member names for record IDs', () => {
    expect(parseBackupJson('{"recipes":[{"id":"normal","opaque":{"__proto__":1,"constructor":2}}]}')).toMatchObject({recipes:[{id:'normal'}]})
  })
})

describe('Enso observation backup wire compatibility', () => {
  function fixture() {
    const row: BrewLog={id:'cup',recipeId:'r',title:'V60',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:180,pourTo:250}],
      createdAt:1780000,startedAt:1000000,updatedAt:1780000,durationS:780}
    const record={version:1,source:'user_reported',recordedAtMs:1800000,cup:{logId:row.id,createdAt:row.createdAt,startedAt:row.startedAt},
      context:{method:'v60',recipeId:'r',durationS:780,durationSource:null},answers:{finish:'unknown',flow:'slow'}}
    const entry={key:'brewmate.observation.v1.'+JSON.stringify([row.id,row.createdAt,row.startedAt]),raw:JSON.stringify(record,null,2)+'\n'}
    const bytes=new Map<string,string>([['brewmate.logs.v1',JSON.stringify([row])]])
    const fake={get length(){return bytes.size},key:(i:number)=>[...bytes.keys()][i]??null,getItem:(k:string)=>bytes.get(k)??null}
    return {row,entry,bytes,fake}
  }

  it.each(['length','key','getItem','all','late getItem'])('keeps emergency one-cup memory copy on inaccessible observation %s', broken=>{
    const {row,entry,bytes,fake}=fixture()
    bytes.set(entry.key,entry.raw)
    let observationReads=0
    const store={
      get length(){if(broken==='length'||broken==='all')throw Error('storage length unavailable');return fake.length},
      key:(index:number)=>{if(broken==='key'||broken==='all')throw Error('storage enumeration unavailable');return fake.key(index)},
      getItem:(key:string)=>{
        if(broken==='getItem'||broken==='all')throw Error('storage read unavailable')
        if(broken==='late getItem'&&key===entry.key&&++observationReads>1)throw Error('storage changed during verification')
        return fake.getItem(key)
      },
    }
    vi.stubGlobal('localStorage',store)
    try{
      const data={...emptyData(),logs:[row]}
      const file=prepareLocalBackupDownload(data,emptyProfile(),'2026-12-29T00:00:00.000Z',undefined,true)
      expect(file.filename).toBe('brewmate-memory-2026-12-29.json')
      expect(file.recovery).toBe(false)
      expect(JSON.parse(file.text).logs).toMatchObject([row])
      expect(JSON.parse(file.text).brewObservations).toBeUndefined()
      expect(file.notice).toContain('Копия из памяти')
      expect(file.notice).toContain('Копия неполная: исходные байты наблюдений Enso прочитать не удалось')
      expect(file.notice).not.toContain('Резервная копия скачана.')
      expect(bytes.get(entry.key)).toBe(entry.raw)
    }finally{vi.unstubAllGlobals()}
  })

  it('still refuses a complete ordinary backup if observation enumeration fails',()=>{
    const {row,entry,bytes,fake}=fixture()
    bytes.set(entry.key,entry.raw)
    vi.stubGlobal('localStorage',{...fake,key:()=>{throw Error('storage enumeration unavailable')}})
    try{
      expect(()=>prepareLocalBackupDownload({...emptyData(),logs:[row]},emptyProfile())).toThrow('storage enumeration unavailable')
    }finally{vi.unstubAllGlobals()}
  })

  it('still includes readable emergency observation bytes as recovery only, and refuses a late read failure in an ordinary complete copy',()=>{
    const {row,entry,bytes,fake}=fixture()
    bytes.set(entry.key,entry.raw)
    vi.stubGlobal('localStorage',fake)
    try{
      const data={...emptyData(),logs:[row]}
      const memory=prepareLocalBackupDownload(data,emptyProfile(),undefined,undefined,true)
      expect(JSON.parse(memory.text).data.brewObservations).toEqual({version:1,active:[],archived:[],recovery:[entry]})
      expect(memory.notice).toContain('Обычный импорт недоступен')
      expect(()=>parseBackupJson(memory.text)).toThrow(/ручного восстановления/)
      let reads=0
      vi.stubGlobal('localStorage',{...fake,getItem:(key:string)=>{
        if(key===entry.key&&++reads>1)throw Error('late observation read unavailable')
        return fake.getItem(key)
      }})
      expect(()=>prepareLocalBackupDownload(data,emptyProfile())).toThrow('late observation read unavailable')
    }finally{vi.unstubAllGlobals()}
  })

  it('exports v2 ONLY when observation bytes exist; exact nested raw roundtrip and legacy formats remain',()=>{
    const {row,entry,bytes,fake}=fixture()
    vi.stubGlobal('localStorage',fake)
    try{
      const data={...emptyData(),logs:[row]}
      const noReport=prepareLocalBackupDownload(data,emptyProfile())
      expect(JSON.parse(noReport.text)).toMatchObject({app:'brewmate',version:1})
      bytes.set(entry.key,entry.raw)
      const exported=prepareLocalBackupDownload(data,emptyProfile())
      const wrapper=JSON.parse(exported.text)
      expect(wrapper).toMatchObject({app:'brewmate-measurements-backup',version:2})
      expect(wrapper.logs).toBeUndefined()
      expect(wrapper.data.brewObservations).toEqual({version:1,active:[entry],archived:[],recovery:[]})
      expect(parseBackupJson(exported.text)).toEqual(wrapper.data)
      expect(parseBackupJson(JSON.stringify({app:'brewmate-measurements-backup',version:1,data:{logs:[row]}}))).toEqual({logs:[row]})
      expect(()=>parseBackupJson(JSON.stringify(wrapper.data))).toThrow(/Формат копии наблюдений/)
      expect(()=>parseBackupJson(JSON.stringify({...wrapper,version:1}))).toThrow(/Формат копии наблюдений/)
      expect(()=>parseBackupJson(JSON.stringify({...wrapper,data:{logs:[row]}}))).toThrow(/Формат копии наблюдений/)
      expect(()=>parseBackupJson(JSON.stringify({...wrapper,logs:[row]}))).toThrow(/размещение наблюдений/)
      expect(()=>parseBackupJson(JSON.stringify({...wrapper,data:{...wrapper.data,brewObservations:{...wrapper.data.brewObservations,version:2}}}))).toThrow(/некорректные наблюдения/)
      expect(()=>parseBackupJson(JSON.stringify({...wrapper,data:{...wrapper.data,brewObservations:{...wrapper.data.brewObservations,extra:true}}}))).toThrow(/некорректные наблюдения/)
      expect(()=>parseBackupJson(exported.text.replace('"brewObservations":','"brewObservations":{},"brewObservations":'))).toThrow(/дублирующиеся/)
    }finally{vi.unstubAllGlobals()}
  })

  it('exports exact unknown and ambiguous raw bytes as recovery; normal restore rejects without dropping the file',()=>{
    const {row,entry,bytes,fake}=fixture()
    const ambiguous=' {"version":1,"version":2,"raw":1e400} '
    bytes.set(entry.key,ambiguous)
    vi.stubGlobal('localStorage',fake)
    try{
      const exported=prepareLocalBackupDownload({...emptyData(),logs:[row]},emptyProfile())
      const wrapper=JSON.parse(exported.text)
      expect(wrapper.version).toBe(2)
      expect(wrapper.data.brewObservations).toEqual({version:1,active:[],archived:[],recovery:[{key:entry.key,raw:ambiguous}]})
      expect(exported.notice).toContain('Обычный импорт недоступен')
      expect(()=>parseBackupJson(exported.text)).toThrow(/ручного восстановления/)
      expect(bytes.get(entry.key)).toBe(ambiguous)
    }finally{vi.unstubAllGlobals()}
  })

  it('known archived observations remain exact file bytes and are not an active restore',()=>{
    const {row,entry,bytes,fake}=fixture()
    bytes.set(entry.key,entry.raw)
    bytes.set('brewmate.deleted.v1',JSON.stringify({cup:row.createdAt}))
    bytes.set('brewmate.logs.v1','[]')
    vi.stubGlobal('localStorage',fake)
    try{
      const exported=prepareLocalBackupDownload(emptyData(),emptyProfile())
      const inner=JSON.parse(exported.text).data
      expect(inner.brewObservations).toEqual({version:1,active:[],archived:[entry],recovery:[]})
      expect(parseBackupJson(exported.text)).toEqual(inner)
      expect(exported.notice).toContain('Сохраните исходный файл')
    }finally{vi.unstubAllGlobals()}
  })
})
