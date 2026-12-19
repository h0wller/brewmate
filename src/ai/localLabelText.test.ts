import { describe, expect, it } from 'vitest'
import { localLabelFields } from './localLabelText'

describe('local label hints', () => {
  it('uses only explicit labelled lines in English and Russian', () => {
    expect(localLabelFields('Coffee name: Rwanda Kivu\nСтрана: Руанда\nРазновидность: Bourbon\nОбработка: мытая\nAltITUDe: 1850 m'))
      .toEqual({ name: 'Rwanda Kivu', origin: 'Руанда', variety: 'Bourbon', process: 'washed', elevationM: { min: 1850, max: 1850 }, notes: '' })
  })
  it('ignores conflicting or empty labels without borrowing a neighboring line', () => {
    expect(localLabelFields('Country:\nVariety: Bourbon\nProcess: washed\nОбработка: натуральная'))
      .toEqual({ name: '', origin: '', variety: 'Bourbon', notes: '' })
  })
  it('removes a stray separator at the end of a labelled variety', () => {
    expect(localLabelFields('GESHA BUESACO\nVariety: GESHA:').variety).toBe('GESHA')
  })
  it('does not turn unsupported values or free text into facts', () => {
    expect(localLabelFields('RWANDA KIVU\nWashed\nElevation: 6080 ft\nОбработка: супер сухая\n1850'))
      .toEqual({ name: '', origin: '', notes: '' })
  })
})

describe('other explicit formatting on a printed label', () => {
  it('accepts a dash, Russian synonyms, and a labelled height with metres', () => {
    expect(localLabelFields('Страна — Эфиопия\nОбработка — мытая\nВысота 1900-2100 м\nСорт — Heirloom'))
      .toEqual({ name: '', origin: 'Эфиопия', variety: 'Heirloom', process: 'washed', elevationM: { min: 1900, max: 2100 }, notes: '' })
    expect(localLabelFields('Название: Нариньо Эль-Тамбо\nРегион: Нариньо, Колумбия\nСпособ обработки: натуральная\nСорт: Кастильо'))
      .toEqual({ name: 'Нариньо Эль-Тамбо', origin: 'Нариньо, Колумбия', variety: 'Кастильо', process: 'natural', notes: '' })
  })
  it('accepts dash variants without merging values across lines', () => {
    expect(localLabelFields('Region – Guji, Ethiopia\nVariety - Bourbon\nProcess –\nAltitude 1850 masl'))
      .toEqual({ name: '', origin: 'Guji, Ethiopia', variety: 'Bourbon', elevationM: { min: 1850, max: 1850 }, notes: '' })
  })
  it('does not guess missing values, missing units, or conflicting labels', () => {
    expect(localLabelFields('NORTH STAR ROASTERS\nKIVU\nPROCESS\nWashed\nСтрана: Руанда\nРегион — Нариньо\nВысота 1850'))
      .toEqual({ name: '', origin: '', notes: '' })
    expect(localLabelFields('Altitude: 1850 m\nВысота 2000 м').elevationM).toBeUndefined()
    expect(localLabelFields('Altitude 1850 mas!').elevationM).toBeUndefined()
  })
})
