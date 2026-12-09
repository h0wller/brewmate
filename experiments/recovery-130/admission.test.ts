import { describe, expect, it } from 'vitest'
import { parseBackupJson } from './backup'

describe('ordinary backup admission #130', () => {
  const ordinary = { app: 'brewmate', version: 1, recipes: [{ id: 'qa130-ordinary' }], deleted: { 'retired': 42 } }
  it.each([null, '', ' { "version": 999 } ', {}, [], 0].map(value => ({ value })))('rejects own raw extraction recovery field: $value', ({ value: rawExtractionRecordsRecovery }) => {
    expect(() => parseBackupJson(JSON.stringify({ ...ordinary, rawExtractionRecordsRecovery }))).toThrow(/необработанные измерения.*Сохраните исходный файл/i)
  })
  it('accepts ordinary legacy and current data without recovery-only field', () => {
    expect(parseBackupJson(JSON.stringify(ordinary))).toEqual(ordinary)
    expect(parseBackupJson(JSON.stringify({ recipes: ordinary.recipes }))).toEqual({ recipes: ordinary.recipes })
  })
  it('does not reject unrelated nested metadata or ordinary extraction collection', () => {
    const data = { ...ordinary, extractionRecords: [], extension: { rawExtractionRecordsRecovery: 'nested' } }
    expect(parseBackupJson(JSON.stringify(data))).toEqual(data)
  })
})
