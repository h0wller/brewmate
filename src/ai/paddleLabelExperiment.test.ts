import {describe,it,expect} from 'vitest'
import {collectExperimentalChoices, mergePaddleChoices} from './paddleLabelExperiment'
const line=(text:string,y:number,score=.99)=>({text,score,poly:[[30,y],[350,y],[350,y+24],[30,y+24]]})
const result=(...items:ReturnType<typeof line>[])=>({items,image:{width:500,height:500}})
describe('experimental geometry to editable fields',()=>{
 it('offers the literal labelled country with the original row for explicit selection',()=>{
  const text='Страна: Колумбия'
  expect(collectExperimentalChoices(result(line(text,100)))).toEqual([
   {field:'origin',literal:'Колумбия',evidence:text,patch:{origin:'Колумбия'}},
  ])
 })
 it.each(['Колумбия','Регион: Колумбия','Region: Colombia','Country of manufacture: Colombia','Страна производства: Колумбия','Страна: Гуджи','Страна: Кoлумбия',
  'Страна: Колумбия / Кения','Страна: Колумбия…','Страна:\nКолумбия','Обжарено в Колумбии'])('does not infer a country from %s',text=>{
  expect(collectExperimentalChoices(result(line(text,100))).filter(x=>x.field==='origin')).toEqual([])
 })
 it.each([
  ['Country: Colombia','Colombia'],['COUNTRY OF ORIGIN: ETHIOPIA','ETHIOPIA'],
  ['Origin: Colombia','Colombia'],['Страна происхождения: Эфиопия','Эфиопия'],
  ['Происхождение: Колумбия','Колумбия'],
 ])('offers only explicitly labelled literal countries: %s',(row,literal)=>{
  expect(collectExperimentalChoices(result(line(row,100))).filter(x=>x.field==='origin')).toEqual([
   {field:'origin',literal,evidence:row,patch:{origin:literal}},
  ])
 })
 it.each(['Origin: Guji','Origin: Guji, Ethiopia','Country: Colоmbia','Origin: 1014 France Street, New Orleans','Made in Colombia','Roasted in Ethiopia','Rwanda’s Finest','Country: Colombia…'])('refuses nonliteral or non-origin values: %s',row=>{
  expect(collectExperimentalChoices(result(line(row,100))).filter(x=>x.field==='origin')).toEqual([])
 })
 it('refuses competing explicit claims across languages without guessing equivalence',()=>{
  for(const other of ['Country: Ethiopia','Country: Colombia','COUNTRY OF ORIGIN: KENYA','Страна происхождения: Кения']){
   const choices=collectExperimentalChoices(result(line('Страна: Колумбия',100),line(other,150))).filter(x=>x.field==='origin')
   expect(choices).toHaveLength(2); expect(choices.every(x=>!x.patch)).toBe(true)
  }
 })
 it('withholds uncertain, cropped and conflicting country choices',()=>{
  const text='Страна: Колумбия'
  for(const items of [[line(text,100,.5)],[line(text,2)],[line(text,100),line('Страна: Кения',150)],
    [line(text,100),line('Страна: Кен…',150)],[line(text,100),line('Origin: Kenya',150)],
    [line(text,100),line('Кения',150)],[line(text,100),{...line('Страна: Кения',150),poly:[]}]]){
   const choices=collectExperimentalChoices(result(...items)).filter(x=>x.field==='origin')
   expect(choices.length).toBeGreaterThan(0)
   expect(choices.every(x=>!x.patch)).toBe(true)
  }
 })
 it('offers an explicit valid date but never a year alone',()=>{
  const choices=collectExperimentalChoices(result(line('ДАТА ИЗГОТОВЛЕНИЯ/ОБЖАРКИ: 27.10.2026',100),line('2025',140)))
  expect(choices.filter(x=>x.field==='roastDate')).toEqual([{field:'roastDate',literal:'2026-10-27',evidence:'ДАТА ИЗГОТОВЛЕНИЯ/ОБЖАРКИ: 27.10.2026',patch:{roastDate:'2026-10-27'}}])
 })
 it('never narrows an unsupported compound to natural',()=>{
  const choice=collectExperimentalChoices(result(line('обработка: натуральная+лактик',100)))[0]
  expect(choice.literal).toBe('натуральная+лактик')
  expect(choice.patch).toBeUndefined()
 })
 it('refuses conflicting date values and low score',()=>{
  expect(collectExperimentalChoices(result(line('дата обжарки: 27.10.2026',100),line('дата обжарки: 02.10.2026',150))).every(x=>!x.patch)).toBe(true)
  expect(collectExperimentalChoices(result(line('дата обжарки: 27.10.2026',100,.5)))[0].patch).toBeUndefined()
 })
 it('refuses an incomplete variety list and accepts a unique completed list',()=>{
  const a=line('разновидность: Катурра,',100)
  expect(collectExperimentalChoices(result(a))[0].patch).toBeUndefined()
  expect(collectExperimentalChoices(result(a,line('Кастильо, Колумбия',128)))[0].patch).toEqual({variety:'Катурра, Кастильо, Колумбия'})
 })
})

describe('separately printed roast dates',()=>{
 const box=(text:string,x:number,y:number,w:number,h:number,score=.99)=>({text,score,poly:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]})
 const scan=(...items:ReturnType<typeof box>[])=>collectExperimentalChoices({items,image:{width:800,height:800}}).filter(x=>x.field==='roastDate')
 it('reads named-month stamp under explicit roast-date heading, not nearby net weight',()=>{
  const header=box('ROAST DATE',430,250,130,30)
  const date=box('AUG 2 8 2025',410,295,170,42)
  expect(scan(header,box('NET WEIGHT',125,250,130,30),box('1LB',150,295,80,40),date)).toEqual([
   {field:'roastDate',literal:'2025-08-28',evidence:'ROAST DATE\nAUG 2 8 2025',patch:{roastDate:'2025-08-28'}}
  ])
 })
 it('accepts named-month dates with normal digits, including leap day',()=>{
  expect(scan(box('ROAST DATE',100,100,150,30),box('FEB 29 2024',90,140,165,33))[0]?.patch).toEqual({roastDate:'2024-02-29'})
 })
 it.each(['MFD','B.B.','DATE','ROAST LEVEL','BEST BEFORE','NET WEIGHT'])('never turns a %s header into roast date',header=>{
  expect(scan(box(header,100,100,150,30),box('AUG 28 2025',90,140,165,33))).toEqual([])
 })
 it('does not construct ambiguous numeric or letter-confused date',()=>{
  for(const date of ['10/11/2025','AUG 2 o 2025','AUG 28 20Z5','2025']){
   expect(scan(box('ROAST DATE',100,100,150,30),box(date,90,140,165,33))).toEqual([])
  }
 })
 it('withholds invalid calendar or low-score values and separate columns',()=>{
  const h=box('ROAST DATE',100,100,150,30)
  expect(scan(h,box('FEB 29 2025',90,140,165,33))[0]?.patch).toBeUndefined()
  expect(scan(h,box('AUG 28 2025',90,140,165,33,.6))[0]?.patch).toBeUndefined()
  expect(scan(h,box('AUG 28 2025',500,140,165,33))).toEqual([])
 })
 it('withholds competing same-column claims',()=>{
  const h=box('ROAST DATE',100,100,150,30)
  const proposed=scan(h,box('AUG 28 2025',90,140,165,33),box('SEP 28 2025',90,141,165,33))
  expect(proposed.length).toBeGreaterThan(0)
  expect(proposed.every(x=>!x.patch)).toBe(true)
  expect(scan(h,box('AUG 28 2025',90,140,165,33),box('ROAST DATE',100,400,150,30))[0]?.patch).toBeUndefined()
  const inline=box('ROAST DATE: 2025-08-28',100,400,250,30)
  const unknown=scan(h,inline)
  expect(unknown.length).toBeGreaterThan(0)
  expect(unknown.every(x=>!x.patch)).toBe(true)
  const matching=scan(h,box('AUG 28 2025',90,140,165,33),inline)
  expect(matching.length).toBeGreaterThan(1)
  expect(matching.every(x=>!x.patch)).toBe(true)
 })
})

describe('title directly below an explicit single-origin heading',()=>{
 const box=(text:string,x:number,y:number,w:number,h:number,score=.99)=>({text,score,poly:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]})
 const scan=(...items:ReturnType<typeof box>[])=>collectExperimentalChoices({items,image:{width:1000,height:1000}}).filter(x=>x.field==='name')
 const heading=box('SINGLE ORIGIN',280,250,300,100)
 const title=box('ETHIOPIAN FOREST LOT NUMBER SEVEN',270,390,320,48)
 it('offers the full literal heading, even when the value is much smaller and more than three words',()=>{
  expect(scan(heading,title,box('MEDIUM ROAST',310,440,260,50))).toEqual([
   {field:'name',literal:title.text,evidence:heading.text+'\n'+title.text,patch:{name:title.text}}
  ])
 })
 it('requires a geometrically adjacent origin category, not a row anywhere or another column',()=>{
  expect(scan(title)).toEqual([])
  expect(scan(heading,box(title.text,700,390,250,48))).toEqual([])
  expect(scan(heading,box(title.text,270,560,320,48))).toEqual([])
  expect(scan(box('MEDIUM ROAST',280,250,300,100),title)).toEqual([])
 })
 it.each(['MEDIUM ROAST','100% ARABICA','ETHIOPIAN COFFEE','ETHIOPIAN ROASTERS','ETHIOPIAN WASHED','ETHIOPIAN COFFEE ROASTERS','ETHIOPIAN TEA','ETHIOPIAN SPECIALTY COFFEE'])('does not present a service/category row as an established title: %s',text=>{
  expect(scan(heading,box(text,270,390,320,48)).every(x=>!x.patch)).toBe(true)
 })
 it('keeps possible conflict, mixed script and low-confidence rows review-only',()=>{
  const low=scan(heading,{...title,score:.6});expect(low.length).toBeGreaterThan(0);expect(low.every(x=>!x.patch)).toBe(true)
  const mixed=scan(heading,box('ETHIOPIAN FОРЕST',270,390,320,48));expect(mixed.length).toBeGreaterThan(0);expect(mixed.every(x=>!x.patch)).toBe(true)
  const competing=scan(heading,title,box('KENYAN MOUNTAIN LOT',270,391,320,48));expect(competing.length).toBeGreaterThan(0);expect(competing.every(x=>!x.patch)).toBe(true)
 })
})

describe('country heading is not a packaging title',()=>{
 const box=(text:string,x:number,y:number,w=240,h=30)=>({text,score:.99,poly:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]})
 const scan=(...items:ReturnType<typeof box>[])=>collectExperimentalChoices({items,image:{width:800,height:800}})
 const country=box('ETHIOPIA',160,100)
 it.each(['ROAST LEVEL','MEDIUM ROAST','100% ARABICA'])('does not turn a separate packaging line into a lot: %s',text=>{
  const choices=scan(country,box(text,160,140))
  expect(choices.filter(x=>x.field==='name'&&x.patch)).toEqual([])
  expect(choices.filter(x=>x.field==='origin')).toEqual([])
 })
 it('retains a literal adjacent named lot, but not a different column or inferred origin',()=>{
  const lot='FOREST LOT NUMBER SEVEN'
  expect(scan(country,box(lot,160,140)).filter(x=>x.field==='name')).toEqual([{field:'name',literal:'ETHIOPIA '+lot,evidence:'ETHIOPIA\n'+lot,patch:{name:'ETHIOPIA '+lot}}])
  expect(scan(country,box(lot,520,140)).filter(x=>x.field==='name')).toEqual([])
  expect(scan(country,box(lot,160,140)).filter(x=>x.field==='origin')).toEqual([])
  const mixed=scan(country,box('FОРЕST LOT',160,140)).filter(x=>x.field==='name')
  expect(mixed.length).toBeGreaterThan(0);expect(mixed.every(x=>!x.patch)).toBe(true)
 })
 it('does not bind an unlabelled date as a conflicting roast-date claim',()=>{
  const date=scan(box('ROAST DATE',160,100),box('AUG 2 8 2025',160,140),box('AUG 29 2025',160,300)).filter(x=>x.field==='roastDate')
  expect(date).toEqual([{field:'roastDate',literal:'2025-08-28',evidence:'ROAST DATE\nAUG 2 8 2025',patch:{roastDate:'2025-08-28'}}])
 })
})

describe('dominant known place above a smaller centred country',()=>{
 const box=(text:string,x:number,y:number,w:number,h:number,score=.99)=>({text,score,poly:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]})
 const scan=(...items:ReturnType<typeof box>[])=>collectExperimentalChoices({items,image:{width:800,height:800}})
 const title=box('SIDAMO',120,100,200,40),country=box('ETHIOPIA',190,146,60,19)
 it('offers the exact visible heading, without appending or inferring the country',()=>{
  expect(scan(title,country)).toEqual([{field:'name',literal:'SIDAMO',evidence:'SIDAMO\nETHIOPIA',patch:{name:'SIDAMO'}}])
 })
 it('does not establish brand, unanchored place, another column or multiple country claims',()=>{
  expect(scan(box('COFFEE HOUSE',120,100,200,40),country).filter(x=>x.field==='name')).toEqual([])
  expect(scan(title).filter(x=>x.field==='name')).toEqual([])
  expect(scan(title,box('ETHIOPIA',500,146,60,19)).filter(x=>x.field==='name')).toEqual([])
  expect(scan(title,country,box('KENYA',190,147,60,19)).filter(x=>x.field==='name'&&x.patch)).toEqual([])
 })
 it('withholds uncertain recognition and same-sized country text',()=>{
  const uncertain=scan(title,{...country,score:.6}).filter(x=>x.field==='name')
  expect(uncertain.length).toBeGreaterThan(0);expect(uncertain.every(x=>!x.patch)).toBe(true)
  expect(scan(title,box('ETHIOPIA',120,146,200,40)).filter(x=>x.field==='name')).toEqual([])
 })
})

describe('explicit altitude units and literal thousands',()=>{
 const scan=(...items:ReturnType<typeof line>[])=>collectExperimentalChoices(result(...items)).filter(x=>x.field==='elevationM')
 it.each([
  ['Altitude: 1,900 masl',1900,1900],['Высота выращивания: 1 750 м',1750,1750],
  ['Elevation: 1,700–2,100 meters',1700,2100],['Altitude: 1700 to 2100 metres',1700,2100],
  ['Высота: 950 м',950,950],
 ])('offers only a literal labelled metric elevation: %s',(row,min,max)=>{
  expect(scan(line(row,100))).toEqual([{field:'elevationM',literal:row,evidence:row,patch:{elevationM:{min,max}}}])
 })
 it.each(['Elevation: 1800','Altitude: 1700/2100 m','Altitude: 1.700 m','Высота: 1,700 м','Altitude: 1,700\nmeters','Altitude: 1700 2100 m','Altitude: 2,100–1,700 m','Altitude: 1,700–2,10o meters','Altitude: 6000 meters','Altitude: 0 m'])('does not silently repair malformed or ambiguous values: %s',row=>{
  const choices=scan(line(row,100));expect(choices.length).toBeGreaterThan(0);expect(choices.every(x=>!x.patch)).toBe(true)
 })
 it('refuses conflicting labelled claims including unreadable second claim',()=>{
  for(const other of ['Elevation: 1900 m','Elevation: 2,10o meters']){
   const choices=scan(line('Altitude: 1,700–2,100 m',100),line(other,150));expect(choices.length).toBeGreaterThan(0);expect(choices.every(x=>!x.patch)).toBe(true)
  }
 })
 it('invalid raw explicit claims cannot be bypassed by an unlabelled metric row',()=>{
  const choices=scan({...line('Altitude: 1,900 m',100),poly:[]},line('1800 m',150))
  expect(choices.length).toBeGreaterThan(0);expect(choices.every(x=>!x.patch)).toBe(true)
  expect(scan(line('1800 m',150))[0]?.patch).toEqual({elevationM:{min:1800,max:1800}})
 })
 it('does not derive elevation from year, weight, lot or a package height',()=>{
  expect(scan(line('ROAST DATE: 2025',100),line('NET WEIGHT: 455 g',150),line('Lot: OB-56614',200),line('Height: 1800 m',250))).toEqual([])
 })
})

describe('literal process labels: exact supported equivalents only',()=>{
 const scan=(row:string)=>collectExperimentalChoices(result(line(row,100))).filter(x=>x.field==='process')
 it.each([
  ['Process: fully washed','fully washed','washed'],['Process: natural process','natural process','natural'],
  ['Process: honey process','honey process','honey'],['Process: anaerobic','anaerobic','anaerobic'],
  ['Обработка: анаэробная ферментация','анаэробная ферментация','anaerobic'],
  ['Process: honey anaerobic','honey anaerobic','honey-anaerobic'],
  ['Обработка: хани с анаэробной ферментацией','хани с анаэробной ферментацией','honey-anaerobic'],
  ['Process: wet-hulled','wet-hulled','wet-hull'],['Обработка: вет-халл','вет-халл','wet-hull'],
  ['Process: experimental','experimental','experimental'],['Обработка: Инфьюз','Инфьюз','infused'],
 ])('offers the supported whole method %s',(row,literal,process)=>{
  expect(scan(row)).toEqual([{field:'process',literal,evidence:row,patch:{process}}])
 })
 it.each(['Process: pulped natural','Process: washed / yeast inoculated','Обработка: натуральная + лактик','Process: not natural','Обработка: не мытая','Process: natural flavors','Process: medium roast','Process: carbonic maceration','Process: washed natural','Process: other','Process: anearobic'])('never simplifies unsupported or negated claims: %s',row=>{
  const choices=scan(row);expect(choices.length).toBeGreaterThan(0);expect(choices.every(x=>!x.patch)).toBe(true)
 })
})

describe('literal Russian elevation above sea level',()=>{
 it('replays the exact independently read Rwanda height polygon',()=>{
  const text='1700- 1900 мнум'
  const scan={image:{width:1080,height:1440},items:[{text,score:0.8688865423202514,poly:[[62,1021],[235,1024],[235,1050],[61,1047]]}]}
  expect(collectExperimentalChoices(scan).filter(x=>x.field==='elevationM')).toEqual([
   {field:'elevationM',literal:text,evidence:text,patch:{elevationM:{min:1700,max:1900}}},
  ])
 })
 it.each(['Высота: 1 700–1 900 мнум','1700–1900 м.н.у.м.'])('supports literal abbreviation %s',text=>{
  expect(collectExperimentalChoices(result(line(text,100))).filter(x=>x.field==='elevationM')).toEqual([
   {field:'elevationM',literal:text,evidence:text,patch:{elevationM:{min:1700,max:1900}}},
  ])
 })
 it.each(['1900–1700 мнум','1700- 190o мнум','1700–1900 мнуи','1700–1900 мнум кофе','6000 мнум','0 мнум','Высота: 1,700 мнум'])('rejects invalid or ambiguous row %s',text=>{
  expect(collectExperimentalChoices(result(line(text,100))).filter(x=>x.field==='elevationM'&&x.patch)).toEqual([])
 })
 it('does not bypass an invalid explicit competing height',()=>{
  expect(collectExperimentalChoices(result(line('Высота: 170o м',100),line('1700–1900 мнум',150))).filter(x=>x.field==='elevationM'&&x.patch)).toEqual([])
 })
})

describe('explicit region wording, separate from a country claim',()=>{
 const scan=(...items:ReturnType<typeof line>[])=>collectExperimentalChoices(result(...items)).filter(x=>x.field==='origin')
 it('replays the exact independently read Sibaristica region, preserving the literal and labelling its kind',()=>{
  const text='регион: Западная Ява'
  const im={image:{width:1080,height:1440},items:[{text,score:0.9774941504001617,poly:[[310,402],[639,417],[637,453],[308,438]]}]}
  expect(collectExperimentalChoices(im).filter(x=>x.field==='origin')).toEqual([
   {field:'origin',originKind:'region',literal:'Западная Ява',evidence:text,patch:{origin:'Западная Ява'}},
  ])
 })
 it('keeps already supported literal country path intact when both explicitly labelled',()=>{
  const choices=scan(line('Country: Indonesia',100),line('Region: West Java',150))
  expect(choices).toEqual([{field:'origin',literal:'Indonesia',evidence:'Country: Indonesia',patch:{origin:'Indonesia'}}])
 })
 it.each(['Регион: Колумбия','Region: Colombia','Region: West Europe','Region: Java and Sumatra','Region of manufacture: Java','Region: Java / Sumatra','Region: Jаva','регион Руханго','Java','Region: Java…'])('does not make a geographic guess from ambiguous or non-canonical text %s',text=>{
  expect(scan(line(text,100)).filter(x=>x.patch)).toEqual([])
 })
 it('requires unique, nonconflicting and clearly readable explicit claims',()=>{
  for(const rows of [[line('Region: Java',100),line('Region: Guji',150)],[line('Region: Java',100),{...line('Region: Guji',150),poly:[]}],[line('Region: Java',100),line('ETHIOPIA',150)],[line('Region: Java',100,.6)],[line('Region: Java',100),{...line('Country: ???',150),poly:[]}]]){
   expect(scan(...rows).filter(x=>x.originKind==='region'&&x.patch)).toEqual([])
  }
 })
})

describe('Paddle variety confirmation',()=>{
 const variety=(...rows:string[])=>collectExperimentalChoices(result(...rows.map((s,i)=>line(s,100+i*28)))).find(c=>c.field==='variety')
 it.each(['Катурра,.','Пакас, N/A','Пакас, 250 г','250g','Катурра и.','Бурбон + …','не указан','unknown','N/A','SL28 &','Катурра и','---'])('retains %s as evidence only',value=>{
  const row='Разновидность: '+value
  expect(variety(row)).toEqual({field:'variety',literal:value,evidence:row,patch:undefined})
 })
 it('checks the value after a standalone heading too',()=>{
  expect(variety('Variety:','Bourbon /')).toEqual({field:'variety',literal:'Bourbon /',evidence:'Variety:\nBourbon /',patch:undefined})
 })
 it.each(['74110, 74112','SL28 / SL34','Катурра, Кастильо','Catuai 144 + Bourbon','Розовый Бурбон'])('offers the literal complete list %s',value=>{
  expect(variety('Сорт: '+value)?.patch).toEqual({variety:value})
 })
})

describe('pilot output admission',()=>{
 it('refuses oversized row count, individual lines and aggregate text before geometry',()=>{
   const base=line('Страна: Руанда',100)
   for(const items of [Array.from({length:257},()=>base),[line('x'.repeat(513),100)],Array.from({length:32},(_,i)=>line('x'.repeat(512),100+i))]){
     expect(()=>collectExperimentalChoices({image:{width:500,height:500},items})).toThrow('OCR output exceeds pilot budget')
   }
   expect(collectExperimentalChoices(result(base)).find(x=>x.field==='origin')?.patch).toEqual({origin:'Руанда'})
 })
})

// An explicit title crop or a literal name label is not an inferred country/processing claim.
it('one-line title selection only accepts one intact literal row',()=>{
 const one=result(line('РУАНДА РУХАНГО',100))
 expect(collectExperimentalChoices(one,true)).toEqual([{field:'name',literal:'РУАНДА РУХАНГО',evidence:'РУАНДА РУХАНГО',patch:{name:'РУАНДА РУХАНГО'}}])
 for(const rows of [[line('РУАНДА РУХАНГО',100,.5)],[line('РУАНДА РУХАНГО…',100)],[line('РYАНДА',100)],[line('РУАНДА',100),line('РУХАНГО',140)]])expect(collectExperimentalChoices(result(...rows),true)).toEqual([])
})
it('literal name labels are selectable; competing labels are not',()=>{
 expect(collectExperimentalChoices(result(line('Название зерна: Kenya Kivu',100))).filter(x=>x.field==='name')).toEqual([{field:'name',literal:'Kenya Kivu',evidence:'Название зерна: Kenya Kivu',patch:{name:'Kenya Kivu'}}])
 expect(collectExperimentalChoices(result(line('Название: Kenya Kivu',100),line('Name: Brazil',150))).filter(x=>x.field==='name').every(x=>!x.patch)).toBe(true)
})

describe('explicit printed label details',()=>{
 it('keeps printed coffee title, roasting and tasting notes selectable, with literal evidence',()=>{
  const choices=collectExperimentalChoices(result(line('Coffee name: Руанда Киву',100),line('Roast: light',180),line('Notes: Мёд',260)))
  expect(choices.filter(x=>x.patch)).toEqual(expect.arrayContaining([
   {field:'name',literal:'Руанда Киву',evidence:'Coffee name: Руанда Киву',patch:{name:'Руанда Киву'}},
   {field:'roastLevel',literal:'light',evidence:'Roast: light',patch:{roastLevel:'light'}},
   {field:'notes',literal:'Мёд',evidence:'Notes: Мёд',patch:{notes:'Мёд'}},
  ]))
 })
 it('recognizes explicit Russian roast and notes without deciding flavor or recipe',()=>{
  const choices=collectExperimentalChoices(result(line('Степень обжарки: Светлая',100),line('Дескрипторы: Карамель, лимон',180)))
  expect(choices.filter(x=>x.patch)).toEqual(expect.arrayContaining([
   {field:'roastLevel',literal:'Светлая',evidence:'Степень обжарки: Светлая',patch:{roastLevel:'light'}},
   {field:'notes',literal:'Карамель, лимон',evidence:'Дескрипторы: Карамель, лимон',patch:{notes:'Карамель, лимон'}},
  ]))
 })
 it('does not imply a roast level from origin, brewing style, dates or contradictory labels',()=>{
  const choices=collectExperimentalChoices(result(line('Espresso',80),line('Roasted in Ethiopia',140),line('Roast: light',200),line('Roast: dark',280)))
  expect(choices.filter(x=>x.field==='roastLevel'&&x.patch)).toEqual([])
  expect(collectExperimentalChoices(result(line('Roast: light',100,.4))).filter(x=>x.field==='roastLevel'&&x.patch)).toEqual([])
  expect(collectExperimentalChoices(result(line('Notes: Chocolate…',100))).filter(x=>x.field==='notes'&&x.patch)).toEqual([])
 })
})


describe('same-scope enhanced scan review',()=>{
 it('retains the earlier complete choice if enhancement sees unrelated text',()=>{
  const prior=collectExperimentalChoices(result(line('Country: Colombia',100)))
  expect(mergePaddleChoices(prior,[])).toEqual(prior)
 })
 it('does not make competing readings selectable or invent a combined value',()=>{
  const prior=collectExperimentalChoices(result(line('Country: Colombia',100)))
  const next=collectExperimentalChoices(result(line('Country: Kenya',100)))
  expect(mergePaddleChoices(prior,next).map(c=>[c.literal,c.patch])).toEqual([['Colombia',undefined],['Kenya',undefined]])
 })
 it('combines duplicate evidence, but an ambiguous repeated choice remains review-only',()=>{
  const prior=collectExperimentalChoices(result(line('Country: Colombia',100)))
  const next=collectExperimentalChoices(result(line('Country: Colombia',100,.4)))
  expect(mergePaddleChoices(prior,prior)).toEqual(prior)
  expect(mergePaddleChoices(prior,next)).toHaveLength(1)
  expect(mergePaddleChoices(prior,next)[0].patch).toBeUndefined()
 })
})


describe('literal process scopes retained from the previous engine',()=>{
 it.each(['natural without natural flavors','natural without artificial flavourings','natural; Flavors: chocolate'])('allows only the explicit natural claim: %s',value=>{
  const choice=collectExperimentalChoices(result(line('Process: '+value,100))).find(x=>x.field==='process')
  expect(choice?.patch).toEqual({process:'natural'})
 })
 it.each(['natural; flavors','washed and not fully','not at all washed','натуральная+лактик'])('keeps incomplete or conflicting process review-only: %s',value=>{
  expect(collectExperimentalChoices(result(line('Process: '+value,100))).every(x=>!x.patch)).toBe(true)
 })
 it('keeps the explicit marker separate from generic natural product text',()=>{
  expect(collectExperimentalChoices(result(line('= НАТУРАЛЬНЫЙ',100),line('КОФЕ НАТУРАЛЬНЫЙ',140))).find(x=>x.field==='process')?.patch).toEqual({process:'natural'})
  expect(collectExperimentalChoices(result(line('Natural coffee',100))).filter(x=>x.field==='process')).toEqual([])
  expect(collectExperimentalChoices(result(line('= НАТУРАЛЬНЫЙ',100),line('Process: not washed',140))).filter(x=>x.field==='process').every(x=>!x.patch)).toBe(true)
 })
})
