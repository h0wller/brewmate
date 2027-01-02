import { describe, expect, it } from 'vitest'
import { localLabelFields, localLabelFieldsWithSources, localLabelOriginChoices, manualCountryTextFromScan } from './localLabelText'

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

describe('Cyrillic label chain from on-device OCR', () => {
  it('uses the only suitable heading when there is no explicit name', () => {
    expect(localLabelFields('МУКЕКА АА\nСтрана: Кения\nВысота: 1800 м'))
      .toEqual({ name: 'МУКЕКА АА', origin: 'Кения', elevationM: { min: 1800, max: 1800 }, notes: '' })
  })
  it('does not mistake a country or process row for the name heading', () => {
    expect(localLabelFields('РУАНДА\nОбработка: натуральная').name).toBe('')
  })
  it('reads a process by its root in any case instead of dropping it', () => {
    expect(localLabelFields('Обработка: НАТУРАЛЬНЫЙ ФАНКИ').process).toBe('natural')
    expect(localLabelFields('Process: natural anaerobic').process).toBe('natural-anaerobic')
    expect(localLabelFields('Обработка: натуральная анаэробная').process).toBe('natural-anaerobic')
    expect(localLabelFields('Обработка: мытая анаэробная').process).toBe('washed-anaerobic')
    expect(localLabelFields('Process: anaerobic honey').process).toBe('honey-anaerobic')
    expect(localLabelFields('Обработка: хани 72 часа').process).toBe('honey')
  })
  it('keeps fields when unrelated rows sit between them', () => {
    expect(localLabelFields('Название: Мукека АА\nСПАСИБО ЗА ПОКУПКУ\nСтрана: Кения\n---\nСорт: SL28\nОбработка: мытая'))
      .toEqual({ name: 'Мукека АА', origin: 'Кения', variety: 'SL28', process: 'washed', notes: '' })
  })
  it('leaves the name empty when two rows could be the heading', () => {
    expect(localLabelFields('ФЕРМА МУКЕКА\nСПАСИБО ЗА ПОКУПКУ\nСтрана: Кения').name).toBe('')
  })
  it('prefers an explicit name over a free heading', () => {
    expect(localLabelFields('МУКЕКА АА\nНазвание: Мукека AB').name).toBe('Мукека AB')
  })
  it('does not let a readable process win over an unreadable one', () => {
    expect(localLabelFields('Process: washed\nОбработка: супер сухая').process).toBeUndefined()
  })
})

describe('bilingual processing on a multi-column label', () => {
  const repeated = 'PROCESO/PROCESS:\nLAVADO/WASHED\nPROCESO/PROCESS:\nLAVADO/WASHED'
  it('does not let repeated bilingual blocks hide a conflicting process', () => {
    expect(localLabelFields(repeated + '\nProcess: natural').process).toBeUndefined()
  })
  it('counts repeated confirmations of the same process once', () => {
    expect(localLabelFields(repeated).process).toBe('washed')
    expect(localLabelFields(repeated + '\nProcess: WASHED\nОбработка: мытая').process).toBe('washed')
  })
  it('reads an explicit translation pair even with an intervening numeric row', () => {
    expect(localLabelFields('ORIGEN / ORIGIN:\n\nPROCESO/PROCESS:\n\n6600\n\nLAVADO/WASHED\nNSA-0019103-2024'))
      .toEqual({ name: '', origin: '', notes: '', process: 'washed' })
    expect(localLabelFields('Proceso / Process:\r\nLavado / Washed').process).toBe('washed')
  })
  it('keeps an equivalent explicit process regardless of capitalization or language', () => {
    for (const other of ['Process: WASHED', 'Обработка: мытая']) {
      expect(localLabelFields('PROCESO/PROCESS:\nLAVADO/WASHED\n' + other).process).toBe('washed')
    }
  })
  it('requires both labels and matching translations without conflicting claims', () => {
    for (const text of [
      'LAVADO/WASHED',
      'PROCESO/PROCESS:\nWashed',
      'PROCESO/PROCESS:\nNATURAL/NATURAL',
      'PROCESO/PROCESS:\nNATURAL/WASHED',
      'PROCESO/PROCESS:\nFarm: Sierra\nLAVADO/WASHED',
      'PROCESO/PROCESS:\nLAVADO/WASHED + HONEY',
      'PROCESO/PROCESS:\nLAVADO/WASHED\nProcess: natural',
      'PROCESO/PROCESS:\nLAVADO/WASHED\nPROCESO/PROCESS:\nNATURAL/NATURAL',
    ]) expect(localLabelFields(text).process, text).toBeUndefined()
  })
})

describe('local label field sources', () => {
  it('returns the actual OCR line for each unambiguous field in Russian and English', () => {
    const { label, sources } = localLabelFieldsWithSources(
      'Coffee name: Rwanda Kivu\nСтрана: Руанда\nРазновидность: Bourbon\nОбработка: мытая\nAltitude: 1850 m'
    )
    expect(label).toEqual({
      name: 'Rwanda Kivu', origin: 'Руанда', variety: 'Bourbon',
      process: 'washed', elevationM: { min: 1850, max: 1850 }, notes: '',
    })
    expect(sources.origin).toBe('Страна: Руанда')
    expect(sources.variety).toBe('Разновидность: Bourbon')
    expect(sources.process).toBe('Обработка: мытая')
    expect(sources.elevationM).toBe('Altitude: 1850 m')
  })

  it('returns the actual OCR line for English-only labels', () => {
    const { label, sources } = localLabelFieldsWithSources(
      'Country: Ethiopia\nVariety: Gesha\nProcess: natural\nElevation: 2000-2100 masl'
    )
    expect(label.origin).toBe('Ethiopia')
    expect(label.variety).toBe('Gesha')
    expect(label.process).toBe('natural')
    expect(label.elevationM).toEqual({ min: 2000, max: 2100 })
    expect(sources.origin).toBe('Country: Ethiopia')
    expect(sources.variety).toBe('Variety: Gesha')
    expect(sources.process).toBe('Process: natural')
    expect(sources.elevationM).toBe('Elevation: 2000-2100 masl')
  })

  it('returns no source for conflicting fields', () => {
    const { label, sources } = localLabelFieldsWithSources(
      'Country: Rwanda\nCountry: Kenya\nVariety: Bourbon\nProcess: washed\nProcess: natural'
    )
    expect(label.origin).toBe('')
    expect(label.process).toBeUndefined()
    expect(sources.origin).toBeUndefined()
    expect(sources.process).toBeUndefined()
    expect(sources.variety).toBe('Variety: Bourbon')
  })

  it('returns no source for empty or missing fields', () => {
    const { label, sources } = localLabelFieldsWithSources('Just some text\nNo labels here')
    expect(label.name).toBe('')
    expect(label.origin).toBe('')
    expect(sources.origin).toBeUndefined()
    expect(sources.variety).toBeUndefined()
    expect(sources.process).toBeUndefined()
    expect(sources.elevationM).toBeUndefined()
  })

  it('returns no source when a field value is empty after parsing', () => {
    const { label, sources } = localLabelFieldsWithSources(
      'Country:\nVariety: Bourbon\nProcess: washed'
    )
    expect(label.origin).toBe('')
    expect(sources.origin).toBeUndefined()
    expect(sources.variety).toBe('Variety: Bourbon')
    expect(sources.process).toBe('Process: washed')
  })

  it('returns the bilingual process pair as source', () => {
    const { label, sources } = localLabelFieldsWithSources(
      'PROCESO/PROCESS:\n\n  LAVADO/WASHED  \nCountry: Colombia'
    )
    expect(label.process).toBe('washed')
    expect(sources.process).toBe('LAVADO/WASHED')
    expect(sources.origin).toBe('Country: Colombia')
  })

  it('does not return a source for a process that was manually overridden by conflict', () => {
    const { label, sources } = localLabelFieldsWithSources(
      'Process: washed\nОбработка: супер сухая'
    )
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
  })
})

describe('fragmented foil label: actual OCR text, not an inferred identity', () => {
  const fragmented = 'ть.\n\nНО\n\nИЖЕ!\n\nal\n\nSon\n\n0\n\nbe\n\n5\n\nT\n\nC\n\nКОЛУМБ\n\nГЕЙ\n\nМОНТЕВЕРДЕ\n\n= НАТУРАЛЬНЫЙ\n\nОБЖАРЕН ПОД ФИЛЬТР\n\n= МАНГО, ЧЕРНИКА, МАЛИНА, ГИБИСКУС, БЕЛЫЕ =.\n\nЦВЕТЫ\n\nКОФЕ НАТУРАЛЬН\n\n,ГОСТ 32775-2014, ДАТА ИЗГОТО\n\nМИЯ/ОБЖАРКИ: 27.10.2026.'
  it('recovers the explicit processing marker and valid roast date without inventing a name or country', () => {
    const {label,sources}=localLabelFieldsWithSources(fragmented)
    expect(label).toEqual({name:'',origin:'',notes:'',process:'natural',roastDate:'2026-10-27'})
    expect(sources.process).toBe('= НАТУРАЛЬНЫЙ')
    expect(sources.roastDate).toBe('МИЯ/ОБЖАРКИ: 27.10.2026.')
  })
  it('does not infer light roast from the word filter, dates from expiry, or processing from generic packaging text', () => {
    const {label}=localLabelFieldsWithSources('КОФЕ НАТУРАЛЬНЫЙ\nОБЖАРЕН ПОД ФИЛЬТР\nГОДЕН ДО: 27.10.2026\nДата обжарки: 31.02.2026')
    expect(label.roastLevel).toBeUndefined()
    expect(label.roastDate).toBeUndefined()
    expect(label.process).toBeUndefined()
  })
  it('leaves conflicting dates or processing claims unknown', () => {
    const {label,sources}=localLabelFieldsWithSources('= НАТУРАЛЬНЫЙ\nProcess: washed\nДата обжарки: 20.10.2026\nДата обжарки: 27.10.2026')
    expect(label.process).toBeUndefined()
    expect(label.roastDate).toBeUndefined()
    expect(sources.process).toBeUndefined()
    expect(sources.roastDate).toBeUndefined()
  })
})

describe('explicitly negated processing claims',()=>{
  it.each([
    'Обработка: немытая',
    'Обработка: не мытая',
    'Process: not washed',
    'Process: not natural',
    'Process: non-washed',
    'Process: not fully washed',
    'Обработка: не натуральная',
    'Обработка: натуральная, не анаэробная',
    'Process: washed\nОбработка: немытая',
  ])('does not turn negation into a positive process or source: %s',text=>{
    const {label,sources}=localLabelFieldsWithSources(text)
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
  })
})

it.each(['немытая','не мытая','not washed','unwashed','not fully washed'])('a negated process row is not a bean heading: %s',row=>{
  expect(localLabelFields(row+'\nCountry: Rwanda').name).toBe('')
})

it.each([
  ['Process: washed','washed'], ['Process: natural','natural'],
  ['Process: semi-washed','washed'], ['Обработка: полумытая','washed'],
  ['Process: washed without added sugar','washed'],
  ['Обработка: натуральная анаэробная','natural-anaerobic'],
  ['Process: honey anaerobic','honey-anaerobic'],
])('keeps existing explicit process handling: %s',(text,process)=>{
  const {label,sources}=localLabelFieldsWithSources(text)
  expect(label.process).toBe(process);expect(sources.process).toBe(text)
})

describe('scope of explicit processing phrases',()=>{
  it.each([
    'Process: not at all washed\nProcess: washed',
    'Обработка: не вполне мытая\nОбработка: мытая',
    'Process: not partially washed',
    'Process: not sufficiently washed',
    'Process: not entirely and completely washed',
    'Process: washed not sufficiently',
    'Process: washed, not fully',
    'Process: not, washed',
    'Process: not at all, washed',
    'Обработка: не вполне, мытая',
    'Process: washed but not completely',
    'Обработка: мытая, не вполне',
    'Process: washed not fully',
    'Обработка: не частично мытая',
    'Обработка: не полностью или совсем мытая',
    'Process: not experimental',
    'Process: not wet-hull',
    'Process: no infused',
    'Обработка: не экспериментальная',
  ])('does not publish a positive process or source from negated or conflicting text: %s',text=>{
    const {label,sources}=localLabelFieldsWithSources(text)
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
  })

  it.each([
    'not experimental','not infused','not wet-hull','not other',
    'не экспериментальная','не вет-халл','не инфьюз','не другая',
    'экспериментальная','вет-халл','инфьюз','другая','wet hull',
    'not at all washed','washed not fully','не вполне мытая','natural flavors','натуральные ароматизаторы',
  ])('does not promote a processing or accessory claim to a bean heading: %s',row=>{
    const {label}=localLabelFieldsWithSources(row+'\nCountry: Rwanda')
    expect(label.name).toBe('')
    expect(label.origin).toBe('Rwanda')
  })

  it.each([
    ['Process: natural without natural flavors','natural'],
    ['Process: washed without natural flavors','washed'],
    ['Обработка: мытая без натуральных ароматизаторов','washed'],
    ['Process: natural without artificial flavourings','natural'],
    ['Process: washed without added sugar','washed'],
    ['Process: no added sugar, washed','washed'],
    ['Process: without natural flavors, washed','washed'],
    ['Process: not natural flavors but washed','washed'],
    ['Обработка: без сахара, мытая','washed'],
    ['Process: washed, without natural flavors','washed'],
    ['Process: washed, no additives','washed'],
    ['Process: semi-washed','washed'],
    ['Process: natural anaerobic','natural-anaerobic'],
    ['Process: experimental','experimental'],
    ['Process: wet-hull','wet-hull'],
    ['Process: infused','infused'],
    ['Process: other','other'],
  ])('keeps a separate positive process claim and its exact source: %s',(text,expected)=>{
    const {label,sources}=localLabelFieldsWithSources(text)
    expect(label.process).toBe(expected)
    expect(sources.process).toBe(text)
  })

  it.each(['Process: natural flavors','Обработка: натуральные ароматизаторы'])('ordinary flavour noun phrase alone is not a process: %s',text=>{
    const {label,sources}=localLabelFieldsWithSources(text)
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
  })
})

describe('bounded incomplete processing fragments',()=>{
  it.each([
    'Process: washed and not fully','Process: washed or not fully',
    'Обработка: мытая и не вполне','Обработка: мытая или не вполне',
    'Process: natural, flavors','Process: natural; flavors',
    'Обработка: натуральная, ароматизаторы',
  ])('leaves incomplete process claims unknown without attribution: %s',text=>{
    const {label,sources}=localLabelFieldsWithSources(text)
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
  })

  it.each([
    'experimental and not','experimental and not fully','infused or not',
    'экспериментальная и не','инфьюз или не вполне','wet-hull and not',
    'natural, flavors','натуральная, ароматизаторы',
  ])('does not use an incomplete processing row as a name: %s',row=>{
    const {label}=localLabelFieldsWithSources(row+'\nCountry: Rwanda')
    expect(label.name).toBe('')
    expect(label.origin).toBe('Rwanda')
  })

  it.each([
    ['Process: natural; Flavors: chocolate','natural'],
    ['Обработка: натуральная; Ароматы: шоколад','natural'],
    ['Process: natural without natural flavors','natural'],
    ['Process: washed and honey flavors','washed'],
    ['Process: washed and not added sugar','washed'],
  ])('retains a separate process assertion and exact source: %s',(text,expected)=>{
    const {label,sources}=localLabelFieldsWithSources(text)
    expect(label.process).toBe(expected)
    expect(sources.process).toBe(text)
  })
})


describe('literal origin choices from camera labels', () => {
  it('surfaces actual adjacent OCR rows and standalone country without asserting a fact', () => {
    expect(localLabelOriginChoices('Variety: GESHA:\nFarm: LA GOLONORINA.\nRegion?\n\nNARINO, COLOMBIA.\nPlace: BUESACO.')).toEqual([{value:'NARINO, COLOMBIA',source:'Region?\nNARINO, COLOMBIA.'}])
    expect(localLabelOriginChoices('ORIGEN / ORIG!\n\nCOLOMBIA\nPROCESO/PROCESS:')).toEqual([{value:'COLOMBIA',source:'ORIGEN / ORIG!\nCOLOMBIA'}])
    expect(localLabelOriginChoices('Си}\nETHIOPIA\nTima\nWashed - Gibirinna & Serto')).toEqual([{value:'ETHIOPIA',source:'ETHIOPIA'}])
    expect(localLabelFields('ETHIOPIA\nTima\nWashed - Gibirinna & Serto').origin).toBe('')
  })
  it('does not infer from marketing, roast labels, typos, region alone or nonadjacent lines', () => {
    expect(localLabelOriginChoices('Roasted in Germany\nMade in Italy\nEthiopia floral notes\nKivu\nColomB!a\nRoasted in:\nEthiopia\nOrigin:\nVariety: Bourbon\nNARINO, COLOMBIA')).toEqual([])
  })
  it('returns distinct literal alternatives rather than choosing an origin', () => {
    expect(localLabelOriginChoices('ETHIOPIA\nRwanda\nETHIOPIA')).toEqual([{value:'ETHIOPIA',source:'ETHIOPIA'},{value:'Rwanda',source:'Rwanda'}])
    expect(localLabelOriginChoices('Origin:\nCOLOMBIA')).toEqual([{value:'COLOMBIA',source:'Origin:\nCOLOMBIA'}])
  })
})

describe('real Cyrillic packaging: incomplete and unsupported compound claims', () => {
  it('does not silently fill a truncated variety list from sparse text', () => {
    const {label,sources}=localLabelFieldsWithSources('разновидность: Катурра,\nкислотность\nКастильо, Колумбия\nвысота: 1500 м')
    expect(label.variety).toBeUndefined()
    expect(sources.variety).toBeUndefined()
    expect(label.elevationM).toEqual({min:1500,max:1500})
  })
  it('retains a complete multi-variety field', () => {
    expect(localLabelFields('разновидность: Катурра, Кастильо, Колумбия').variety).toBe('Катурра, Кастильо, Колумбия')
  })
  it('does not silently strip an unsupported explicit additive process qualifier', () => {
    const {label,sources}=localLabelFieldsWithSources('обработка: натуральная+лактик')
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
  })
  it('keeps a fully recognised compound processing claim', () => {
    expect(localLabelFields('обработка: натуральная+анаэробная').process).toBe('natural-anaerobic')
  })
  it('does not treat a sparse orphan anaerobic modifier as proof of plain natural process', () => {
    const {label,sources}=localLabelFieldsWithSources('обработка: натуральная\nкислотность\nанаэробная\nгоречь\nразновидность: Розовый Бурбон')
    expect(label.process).toBeUndefined()
    expect(sources.process).toBeUndefined()
    expect(label.variety).toBe('Розовый Бурбон')
  })
})

it('does not promote unsupported compound process text to a coffee heading', () => {
  expect(localLabelFields('натуральная+лактик\nCountry: Rwanda').name).toBe('')
})

it.each(['Process: natural+anaerobic lactic','обработка: натуральная+анаэробная лактик','Process: natural+','Process: natural+washed'])('does not drop an unknown or conflicting additive: %s',text=>{
  expect(localLabelFields(text).process).toBeUndefined()
})

it('rejects a truncated list even with an OCR-added terminal period', () => {
  expect(localLabelFields('Разновидность: Катурра,.').variety).toBeUndefined()
})
it('keeps reversed recognised additive but not an unrecognised base qualifier', () => {
  expect(localLabelFields('Обработка: анаэробная+натуральная').process).toBe('natural-anaerobic')
  expect(localLabelFields('Обработка: натуральная лактик+анаэробная').process).toBeUndefined()
})

describe('manual country text picker: literal standalone row, no provenance assertion',()=>{
 it.each(['КОЛУМБИЯ\nCOLOMBIA GUAVA BANANA\nКастильо,Колумбия','SOYUZ - 22\nCOLOMBIA\nPINK BOURBON','SOYUZ - 22\nINDONESIA\nSUMATRA GAYO'])('returns only the literal unique country row: %s',raw=>{expect(manualCountryTextFromScan(raw)).toBe(raw.split('\n').find(x=>['КОЛУМБИЯ','COLOMBIA','INDONESIA'].includes(x)))})
 it.each(['Кастильо,Колумбия','Variety: Bourbon,\nColombia','Катурра,\nКолумбия','Made in\nColombia','Обжарено в\nКолумбия','COLOMBIA\nETHIOPIA','COLOMBIA\nRegion: Oromia, Ethiopia','PYAHAA','COLOMBIA PINK BOURBON','MOCHA ITALIA','COLOMBIA.','Region: Colombia\nCOLOMBIA','Process: natural\nColombia'])('refuses context, conflicts, variants and guessed partials: %s',raw=>expect(manualCountryTextFromScan(raw)).toBeUndefined())
 it('does not trust a truncated final row',()=>{const raw='x'.repeat(7991)+'\nCOLOMBIA';expect(raw.length).toBe(8000);expect(manualCountryTextFromScan(raw)).toBeUndefined()})
})


describe('bilingual OCR heading country confirmation',()=>{
 it('preserves the literal country immediately after the recorded partial bilingual heading',()=>{
  expect(manualCountryTextFromScan('ORIGEN / ORIG!\nCOLOMBIA\nTima\nWashed - Gibirinna & Serto')).toBe('COLOMBIA')
  expect(manualCountryTextFromScan('ORIGEN / ORIGIN:\nCOLOMBIA')).toBe('COLOMBIA')
 })
 it.each(['ORIGEN / ORIG!\nTima\nCOLOMBIA','ORIGEN / ORIG!\nCOLOMBIA\nETHIOPIA','ORIGEN / ORIG!\nCOLOMBIA\nCountry: Rwanda','ORIGEN: COLOMBIA\nCOLOMBIA','ORIGEN / ORIG!\nVariety: Bourbon\nCOLOMBIA'])('does not borrow a country across conflicting or incomplete context: %s',raw=>{
  expect(manualCountryTextFromScan(raw)).toBeUndefined()
 })
})

it('withholds any unique-country fallback when later evidence may be truncated',()=>{
 const raw='COLOMBIA\n'+'x'.repeat(7991); expect(raw.length).toBe(8000); expect(manualCountryTextFromScan(raw)).toBeUndefined()
})
