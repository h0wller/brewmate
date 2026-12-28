import { describe, expect, it } from 'vitest'
import { compactLabelDraft, mergeLabelDraft, emptyLabelReview, editLabelReview, mergeLabelReview, replaceLabelPhoto, clearUnconfirmedProcess } from './compactLabelDraft'

describe('compact OCR review', () => {
  it('keeps a literal compound heading and only separately stated facts', () => {
    const result = compactLabelDraft('КОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ\n= НАТУРАЛЬНЫЙ\nМИЯ/ОБЖАРКИ: 27.10.2026.\nГОСТ 32775-2014')
    expect(result).toMatchObject({ name: 'КОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ', origin: '', notes: '', process: 'natural', roastDate: '2026-10-27' })
    expect(result.variety).toBeUndefined()
  })
  it('fills explicit roast level and tasting notes, not marketing or unsupported terms', () => {
    expect(compactLabelDraft('Coffee name: Amber Hill\nRoast level: light\nNotes: Honey, jasmine\nVariety: SL28')).toMatchObject({name:'Amber Hill',roastLevel:'light',notes:'Honey, jasmine',variety:'SL28'})
    expect(compactLabelDraft('Roast: filter\nNotes: @@@MANGO').roastLevel).toBeUndefined()
    expect(compactLabelDraft('Roast: filter\nNotes: @@@MANGO').notes).toBe('')
    expect(compactLabelDraft('LIMITED EDITION\nКОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ').name).toBe('КОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ')
  })
  it('drops only leading OCR punctuation from an otherwise literal compound name',()=>{
    expect(compactLabelDraft('‚ КОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ').name).toBe('КОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ')
    expect(compactLabelDraft('- КОЛУМБИЯ FERIA МОНТЕВЕРДЕ').name).toBe('')
  })
  it('leaves conflicting names and garbage blank', () => {
    expect(compactLabelDraft('Name: A@@@\nCountry: ##123\nVariety: ***\nProcess: natural flavors')).toEqual({name:'',origin:'',notes:''})
    expect(compactLabelDraft('КОЛУМБИЯ ГЕЙША МОНТЕВЕРДЕ\nКОЛУМБИЯ ГЕЙША ДРУГАЯ').name).toBe('')
  })
  it('fills only empty untouched review fields, never overwrites, even after explicit clear', () => {
    const current = {name:'My coffee',origin:'',notes:'',variety:'Mine'}
    const parsed = compactLabelDraft('Name: Amber Hill\nCountry: Rwanda\nVariety: Bourbon\nProcess: washed')
    expect(mergeLabelDraft(current, parsed, new Set(['origin']))).toEqual({...current,process:'washed'})
    expect(current).toEqual({name:'My coffee',origin:'',notes:'',variety:'Mine'})
  })
  it('does not guess an unmatched origin-only or incomplete heading', () => {
    expect(compactLabelDraft('КОЛУМБ\nГЕЙ\nМОНТЕВЕРДЕ\n= НАТУРАЛЬНЫЙ').name).toBe('')
  })
})

it('replacement photo drops previous OCR-only facts but keeps manual edits and explicit clear',()=>{
  let current=mergeLabelReview(emptyLabelReview(),compactLabelDraft('Name: First lot\nCountry: Colombia\nProcess: washed\nVariety: Bourbon'),new Set())
  current=editLabelReview(current,{name:'My name',origin:''})
  const touched=new Set<'name'|'origin'>(['name','origin'])
  const replaced=replaceLabelPhoto(current,touched)
  expect(replaced.label).toEqual({name:'My name',origin:'',notes:''})
  const second=mergeLabelReview(replaced,compactLabelDraft('Name: Second lot\nCountry: Rwanda\nProcess: natural'),touched)
  expect(second.label).toEqual({name:'My name',origin:'',notes:'',process:'natural'})
  expect(second.fromOcr).toEqual(new Set(['process']))
})

it('does not turn a short isolated OCR fragment into an unlabelled lot name',()=>{
  expect(compactLabelDraft('ть.\nSon\n= НАТУРАЛЬНЫЙ\nМИЯ/ОБЖАРКИ: 27.10.2026.')).toMatchObject({name:'',process:'natural',roastDate:'2026-10-27'})
  expect(compactLabelDraft('Rio').name).toBe('')
  expect(compactLabelDraft('Name: Son').name).toBe('Son')
  expect(compactLabelDraft('Name — Rio').name).toBe('Rio')
})

it('retains the literal two-word lot title without inventing fields', () => {
  expect(compactLabelDraft('РУАНДА КИВУ', 'title')).toMatchObject({name:'РУАНДА КИВУ',origin:''})
})

it('a user-selected title never becomes origin or overwrites other fields', () => {
  expect(compactLabelDraft('RWANDA KIVU','title')).toMatchObject({name:'RWANDA KIVU',origin:''})
  expect(compactLabelDraft('RWANDA\nCountry: Kenya','title').name).toBe('')
  expect(compactLabelDraft('###@@','title').name).toBe('')
  expect(compactLabelDraft('РУАНДА КИВУ').name).toBe('')
})

it('ignores a detached frame edge but never edits text inside a title',()=>{
  expect(compactLabelDraft('FINCA TRANCA |','title').name).toBe('FINCA TRANCA')
  expect(compactLabelDraft('El | Sol','title').name).toBe('')
})

it('does not fill a label from two letters or an isolated guess surrounded by debris',()=>{
  expect(compactLabelDraft('СУ','title').name).toBe('')
  expect(compactLabelDraft('Ae\n\nGreen Coffe\n\n+]').name).toBe('')
  expect(compactLabelDraft('Coffee name: Green Hills\n+]').name).toBe('Green Hills')
})

it('removes only an earlier unconfirmed OCR processing class before preserving an explicit literal',()=>{
 const review=mergeLabelReview(emptyLabelReview(),compactLabelDraft('Process: natural'),new Set())
 expect(review.label.process).toBe('natural')
 expect(clearUnconfirmedProcess(review,new Set(),new Set()).label.process).toBeUndefined()
 expect(clearUnconfirmedProcess(review,new Set(['process']),new Set()).label.process).toBe('natural')
 expect(clearUnconfirmedProcess(review,new Set(),new Set(['process'])).label.process).toBe('natural')
 const manual=editLabelReview(review,{process:'washed'})
 expect(clearUnconfirmedProcess(manual,new Set(),new Set()).label.process).toBe('washed')
})
