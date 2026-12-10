import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeBackup, parseBackupJson, prepareLocalBackupDownload } from './backup'
import { emptyData, sanitizeData } from './sync/merge'
import { emptyProfile } from './grinders/profile'
import type { BrewLog } from './types'
import type { ExtractionRecord } from './extraction/records'

const date = '2026-12-10T00:00:00Z'
const cup: BrewLog = {
  id: 'synthetic-cup', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
  tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 2, updatedAt: 3,
}
const observations: ExtractionRecord[] = [
  { version: 1, id: 'synthetic-manual', logId: cup.id, cupAnchor: { createdAt: 2, startedAt: 1 },
    measurement: { version: 1, readings: [{ source: 'manual', instrument: 'difluid-r2', tdsPercent: 1.38, recordedAtMs: 4 }], selectedReadingIndex: 0 } },
  { version: 1, id: 'synthetic-future', logId: cup.id, cupAnchor: { createdAt: 2, startedAt: 1 },
    measurement: { version: 99, opaque: { bytes: [1, 2, 3] } } },
]
const payload = makeBackup({ ...emptyData(), logs: [cup], extractionRecords: observations }, emptyProfile(), date)
const envelope = { app: 'brewmate', version: 2, payload }
const encode = (value: unknown) => JSON.stringify(value)
const decode = (value: unknown) => parseBackupJson(encode(value))

function disk(records?: string) {
  const values: Record<string, string> = { 'brewmate.logs.v1': encode([cup]), 'brewmate.deleted.v1': '{}' }
  if (records !== undefined) values['brewmate.extraction-records.v1'] = records
  const getItem = vi.fn((key: string) => values[key] ?? null)
  const setItem = vi.fn(() => { throw new Error('Backup must not write storage') })
  vi.stubGlobal('localStorage', { getItem, setItem })
  return { values, setItem }
}
afterEach(() => vi.unstubAllGlobals())

describe('R2 nested backup v2 file contract', () => {
  it('exports actual persisted known and opaque records only inside the complete v2 payload', () => {
    const { values, setItem } = disk(encode(observations))
    const before = { ...values }
    const file = prepareLocalBackupDownload({ ...emptyData(), logs: [cup] }, emptyProfile(), date)
    const serialized = JSON.parse(file.text)
    expect(serialized).toEqual(envelope)
    expect(Object.keys(serialized).sort()).toEqual(['app', 'payload', 'version'])
    expect(sanitizeData(parseBackupJson(file.text)).extractionRecords).toEqual(observations)
    expect(file.notice).toMatch(/совместим/)
    expect(values).toEqual(before)
    expect(setItem).not.toHaveBeenCalled()
  })

  it('unwraps a complete nested archive without dropping a single observation or ordinary field', () => {
    expect(decode(envelope)).toEqual(payload)
    expect(sanitizeData(decode(envelope)).logs).toEqual([cup])
    expect(sanitizeData(decode(envelope)).extractionRecords).toEqual(observations)
  })

  it('leaves ordinary flat v1 unchanged, including an explicit empty extraction collection', () => {
    for (const raw of [undefined, '[]']) {
      disk(raw)
      const file = prepareLocalBackupDownload({ ...emptyData(), logs: [cup] }, emptyProfile(), date)
      const expected = makeBackup({ ...emptyData(), logs: [cup], ...(raw === undefined ? {} : { extractionRecords: [] }) }, emptyProfile(), date)
      expect(JSON.parse(file.text)).toEqual(JSON.parse(encode(expected)))
      expect(JSON.parse(file.text).version).toBe(1)
      expect(JSON.parse(file.text)).not.toHaveProperty('payload')
    }
  })

  it('retains the historical flat v1 R2 preview reader', () => {
    expect(decode(payload)).toEqual(payload)
    expect(sanitizeData(decode(payload)).extractionRecords).toEqual(observations)
  })

  it.each([
    { ...envelope, logs: [cup] },
    { ...envelope, grinderProfile: emptyProfile() },
    { ...envelope, deleted: {} },
    { ...envelope, extension: true },
    { ...envelope, version: 3 },
    { ...envelope, version: 1 },
    { ...envelope, app: 'other' },
    { version: 2, payload },
    { app: 'brewmate', version: 2 },
    { ...payload, version: 2 },
    { ...envelope, payload: null },
    { ...envelope, payload: [] },
    { ...envelope, payload: { ...payload, app: 'other' } },
    { ...envelope, payload: { ...payload, version: 2 } },
    { ...envelope, payload: { ...payload, logs: undefined } },
    { ...envelope, payload: { ...payload, recipes: {} } },
    { ...envelope, payload: { ...payload, deleted: [] } },
    { ...envelope, payload: { ...payload, grinderProfile: null } },
    { ...envelope, payload: { ...payload, payload: {} } },
    { ...envelope, payload: { ...payload, stagedExtraction: [] } },
    { ...envelope, payload: { ...payload, unknownCollection: [1] } },
    { ...envelope, payload: { ...payload, extractionRecords: [] } },
    { ...envelope, payload: { ...payload, extractionRecords: null } },
  ].map(value => ({ value })))('rejects malformed, mixed or unsupported v2 file %# before normal import', ({ value }) => {
    expect(() => decode(value)).toThrow(/Сохраните исходный файл/)
  })

  it.each([
    { key: 'recipes', row: { title: 'No ID' } },
    { key: 'recipes', row: null },
    { key: 'sessions', row: { title: 'No ID' } },
    { key: 'beans', row: { name: 'No ID' } },
    { key: 'logs', row: { title: 'No ID' } },
    { key: 'grindChecks', row: { id: 'invalid-check', d50: 0 } },
    { key: 'dialInProfiles', row: { id: 'invalid-profile' } },
    { key: 'photoProfiles', row: { grinderId: 'invalid-photo-profile' } },
  ] as const)('rejects a row dropped by sanitizer in $key (v2 only)', ({ key, row }) => {
    const malformed = { ...payload, [key]: [...payload[key], row] }
    expect(() => decode({ ...envelope, payload: malformed })).toThrow(/Сохраните исходн/)
    // Retain D4's already stricter bean/session admission in both formats.
    if (key === 'beans' || key === 'sessions') {
      expect(() => decode(malformed)).toThrow(/Несовместимые данные/)
    } else {
      expect(decode(malformed)).toEqual(malformed)
      expect(sanitizeData(decode(malformed))[key]).toHaveLength(payload[key].length)
    }
  })

  it('retains D4 strict bean/session admission even if rows would survive permissive sanitizer', () => {
    for (const malformed of [
      { ...payload, beans: [{ id: 'bean', createdAt: 1, name: 23 }] },
      { ...payload, sessions: [{ id: 'session', createdAt: 1, title: 'S', form: 'sca', lots: [] }] },
    ]) {
      expect(() => decode(malformed)).toThrow(/Несовместимые данные/)
      expect(() => decode({ ...envelope, payload: malformed })).toThrow(/Несовместимые данные/)
    }
  })

  it('exports committed grinder profile inside measured v2 rather than stale UI memory', () => {
    const { values, setItem } = disk(encode(observations))
    const persisted = { calibration: { fine: '12', coarse: '30' } }
    values['brewmate.grinder.v1'] = encode(persisted)
    const before = { ...values }
    const file = prepareLocalBackupDownload({ ...emptyData(), logs: [cup] }, { calibration: { fine: 'old' } }, date)
    expect(JSON.parse(file.text)).toMatchObject({ version: 2, payload: { grinderProfile: persisted, extractionRecords: observations } })
    expect(values).toEqual(before)
    expect(setItem).not.toHaveBeenCalled()
  })

  it('retains D4 raw grinder recovery rather than falsely exporting a complete v2', () => {
    const { values, setItem } = disk(encode(observations))
    const raw = ' { "futureProfile": true } '
    values['brewmate.grinder.v1'] = raw
    const file = prepareLocalBackupDownload({ ...emptyData(), logs: [cup] }, emptyProfile(), date)
    expect(file).toMatchObject({ recovery: true, text: raw })
    expect(file.filename).toMatch(/^brewmate-grinder-recovery-/)
    expect(setItem).not.toHaveBeenCalled()
  })

  it('allows supported normalization without dropping the recipe row or opaque observations', () => {
    const recipe = { id: 'migrated-recipe', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], createdAt: 2, waterTdsBand: 'unsupported-legacy-band' }
    const normalized = { ...payload, recipes: [recipe] }
    expect(decode({ ...envelope, payload: normalized })).toEqual(normalized)
    const result = sanitizeData(decode({ ...envelope, payload: normalized }))
    expect(result.recipes).toHaveLength(1)
    expect(result.recipes[0].id).toBe(recipe.id)
    expect(result.extractionRecords).toEqual(observations)
  })

  it('continues existing opaque curve preflight after unwrapping', () => {
    const bad = { ...payload, logs: [{ ...cup, curve: [{ t: null, g: 220, evidence: { version: 99 } }] }] }
    expect(() => decode({ ...envelope, payload: bad })).toThrow(/provenance неизвестной версии/)
  })

  it('refuses unresolved raw recovery in either v1 or v2 instead of reporting partial restore as success', () => {
    const partial = { ...payload, rawExtractionRecordsRecovery: ' { "unknown": 123 } ' }
    for (const input of [partial, { ...envelope, payload: partial }]) {
      expect(() => decode(input)).toThrow(/Сохраните исходный файл/)
    }
  })

  it('keeps standalone raw recovery byte-exact and wraps memory recovery without making it importable', () => {
    const raw = ' { "unknown": 123 } '
    const { setItem } = disk(raw)
    const data = { ...emptyData(), logs: [cup] }
    const recovery = prepareLocalBackupDownload(data, emptyProfile(), date)
    expect(recovery.recovery).toBe(true)
    expect(recovery.text).toBe(raw)
    const memory = prepareLocalBackupDownload(data, emptyProfile(), date, undefined, true)
    const serialized = JSON.parse(memory.text)
    expect(serialized.version).toBe(2)
    expect(serialized.payload.rawExtractionRecordsRecovery).toBe(raw)
    expect(serialized).not.toHaveProperty('logs')
    expect(() => parseBackupJson(memory.text)).toThrow(/Сохраните исходный файл/)
    expect(setItem).not.toHaveBeenCalled()
  })
})
