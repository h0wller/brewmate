import { describe, expect, it, vi } from 'vitest'
import { backupFileName, dialInProfilesToRestore, hasProfile, makeBackup, parseBackupJson, prepareLocalBackupDownload, profileToRestore } from './backup'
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

  it('повторный импорт той же копии не создаёт дублей', () => {
    const local = sanitizeData(backupOf([photoCheck, sieveCheck]))
    const imported = restored([photoCheck, sieveCheck])
    const once = mergeData(local, imported)
    const twice = mergeData(once, imported)
    expect(twice.grindChecks.map(c => c.id)).toEqual(['photo', 'sieve'])
    expect(twice.grindChecks).toEqual(once.grindChecks)
  })

  it('битые flags отбрасываются при импорте, старые записи остаются без поля', () => {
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
    expect(d.grindChecks[1].flags).toEqual(['clumps'])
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
    } finally { vi.unstubAllGlobals() }
  })
})
