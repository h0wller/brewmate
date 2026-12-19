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
