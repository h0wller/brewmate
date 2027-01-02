import {describe,expect,it} from 'vitest'
import {buildContext} from './context'
import {createBrewLogProvenance} from '../brewlog/provenance'
import type {BeanProfile,BrewLog,Recipe} from '../types'
import type {BeanRecipeSelection} from './types'
const recipe=(p:Partial<Recipe>={}):Recipe=>({id:'r1',title:'V60',method:'v60',doseG:15,waterG:250,tempC:92,steps:[],createdAt:1,...p} as Recipe)
const bean=(p:Partial<BeanProfile>={}):BeanProfile=>({id:'b1',name:'Эфиопия',createdAt:1,...p} as BeanProfile)
const log=(p:Partial<BrewLog>={}):BrewLog=>({id:'l1',rating:4,method:'V60',doseG:15,waterG:250,tempC:92,steps:[],durationS:180,createdAt:1,...p} as BrewLog)
describe('buildContext',()=>{
 it('returns empty context outside companion screens',()=>{expect(buildContext({name:'brew'},[],[],[])).toBe('');expect(buildContext({name:'settings'},[],[],[])).toBe('')})
 it('includes the selected TDS category in timer and edit context without calling it a measurement',()=>{
  const bands=[['low','Низкий TDS'],['medium','Средний TDS'],['high','Высокий TDS']] as const
  for(const routeName of ['timer','edit'] as const) for(const [band,label] of bands){
   const context=buildContext({name:routeName,id:'r1'},[recipe({waterTdsBand:band})],[],[])
   expect(context).toContain(label)
   expect(context).toContain('не измерение')
   expect(context).toContain('GH')
   expect(context).toContain('KH')
  }
  const legacy=buildContext({name:'timer',id:'r1'},[recipe()],[],[])
  expect(legacy).toContain('Категория TDS не сохранена')
 })

 it('uses a transient original plan only for a new recipe editor, without inventing a saved id',()=>{
  const seed=recipe({id:'seed',waterTdsBand:'low'})
  const draft=buildContext({name:'edit'},[],[],[],undefined,seed)
  expect(draft).toContain('Исходный несохранённый план')
  expect(draft).toContain('Выбранная категория TDS: Низкий TDS')
  expect(draft).toContain('не измерение')
  for(const route of [{name:'edit',id:'missing'},{name:'edit',preset:'v60-starter'},{name:'timer',id:'seed'},{name:'recipes'}] as const)
   expect(buildContext(route,[],[],[],undefined,seed)).toBe('')
  expect(buildContext({name:'edit',id:'r1'},[recipe({waterTdsBand:'high'})],[],[],undefined,seed)).toContain('Высокий TDS')
 })
 it('includes the saved TDS category in journal context and leaves legacy entries unclassified',()=>{
  const bands=[['low','Низкий TDS'],['medium','Средний TDS'],['high','Высокий TDS']] as const
  for(const [band,label] of bands){
   const context=buildContext({name:'entry',id:'l1'},[],[],[log({waterTdsBand:band})])
   expect(context).toContain(label)
   expect(context).toContain('не измерение')
   expect(context).toContain('GH')
   expect(context).toContain('KH')
  }
  const legacy=buildContext({name:'entry',id:'l1'},[],[],[log()])
  expect(legacy).toContain('Категория TDS не сохранена')
 })
 it('keeps legacy BrewLog TDS category source unknown without v1 provenance',()=>{
  const context=buildContext({name:'entry',id:'l1'},[],[],[log({waterTdsBand:'low'})])

  expect(context).toContain('Низкий TDS')
  expect(context).toContain('источник не указан')
  expect(context).not.toContain('пользовательская отметка')
  expect(context).toContain('не измерение')
  expect(context).toContain('GH')
  expect(context).toContain('KH')
 })

 it('attributes BrewLog TDS category to user only with user_selected provenance',()=>{
  const context=buildContext({name:'entry',id:'l1'},[],[],[log({
   waterTdsBand:'low',
   provenance:{version:1,fields:{
    waterTdsBand:{kind:'user_selected',capturedAtMs:1_700_000_000_000,context:'brew_context'},
   }},
  })])

  expect(context).toContain('выбрано пользователем')
  expect(context).toContain('не измерение')
  expect(context).toContain('GH')
  expect(context).toContain('KH')
 })

 it('keeps saved TDS context before oversized recipe and journal titles within the context limit',()=>{
  const recipeContext=buildContext({name:'timer',id:'r1'},[recipe({title:'x'.repeat(5000),waterTdsBand:'low'})],[],[])
  expect(recipeContext.length).toBeLessThanOrEqual(4_000)
  expect(recipeContext).toContain('Низкий TDS')

  const journalContext=buildContext({name:'entry',id:'l1'},[],[],[log({title:'x'.repeat(5000),waterTdsBand:'high'})])
  expect(journalContext.length).toBeLessThanOrEqual(4_000)
  expect(journalContext).toContain('Высокий TDS')
 })
 it('formats recipe grind by id',()=>{
  const r=recipe({grind:{grinder:{id:'comandante-c40',label:'Comandante C40'},setting:'22 клика',size:'medium_fine'}})
  expect(buildContext({name:'timer',id:'r1'},[r],[],[])).toContain('22 клика');expect(buildContext({name:'timer',id:'r1'},[r],[],[])).not.toContain('[object Object]');expect(buildContext({name:'timer',id:'none'},[r],[],[])).toBe('')
 })
 it('includes selected bean method dose and water',()=>{
  const selected:BeanRecipeSelection={beanId:'b1',method:'v60',dose:30,water:'soft'},c=buildContext({name:'bean',id:'b1'},[],[bean()],[],selected)
  expect(c).toContain('метод V60');expect(c).toContain('доза 30 г');expect(c).toContain('профиль воды: Низкий TDS')
 })
 it('does not describe unselected water as chosen',()=>{
  const selected:BeanRecipeSelection={beanId:'b1',method:'v60',dose:30,water:null},c=buildContext({name:'bean',id:'b1'},[],[bean()],[],selected)
  expect(c).toContain('профиль воды не выбран');expect(c).not.toContain('профиль воды: Баланс')
 })
 it('includes planned actual and sensory BrewLog facts separately',()=>{
  const l=log({title:'Эфиопия V60',method:'V60',doseG:18,waterG:288,tempC:93,grind:{grinder:{id:'comandante-c40',label:'Comandante C40'},setting:'22 клика',size:'medium_fine'},steps:[{duration:45,pourTo:54},{duration:30,pourTo:288}],durationS:192,finalG:245,curve:[{t:10,g:40},{t:185,g:245}],taste:'weak',notes:'Слишком водянистый вкус',beanName:'Эфиопия Иргачефф',beanRoastDate:'2026-11-20',provenance:{version:1,fields:{rating:{kind:'user_reported',capturedAtMs:1},taste:{kind:'user_reported',capturedAtMs:1},notes:{kind:'user_reported',capturedAtMs:1}}}})
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])
  for(const x of ['метод V60','18 г кофе','288 г воды','93 °C','Comandante C40','192 с','245 г','записано точек 2','водянистый','Слишком водянистый вкус','Эфиопия Иргачефф'])expect(c).toContain(x)
 })
 it('uses field provenance and point evidence without claiming an independent beverage yield',()=>{
  const capturedAtMs=1_700_000_000_000
  const evidence={
   version:1 as const,
   kind:'instrument_reading' as const,
   instrument:{type:'scale' as const,transport:'web_bluetooth' as const,driverId:'futula',driverLabel:'FUTULA / LFSmart'},
   sourceUnit:'г' as const,deviceValueG:246.5,siteTareOffsetG:1.5,deviceStable:true,receivedAtMs:capturedAtMs+180,
  }
  const recipeSnapshot={kind:'recipe_snapshot' as const,capturedAtMs,recipeId:'recipe-1'}
  const l=log({
   title:'Ethiopia V60',method:'V60',doseG:18,waterG:288,tempC:93,
   durationS:192,finalG:245,
   curve:[{t:10,g:40},{t:185,g:245,evidence}],
   beanName:'Ethiopia Yirgacheffe',
   rating:4,taste:'balanced',notes:'Clean cup',
   provenance:{
    version:1,
    fields:{
     title:recipeSnapshot,method:recipeSnapshot,doseG:recipeSnapshot,waterG:recipeSnapshot,
     tempC:recipeSnapshot,steps:recipeSnapshot,grind:recipeSnapshot,
     durationS:{kind:'timer',capturedAtMs,clock:'app_wall_clock'},
     finalG:{kind:'calculated',calculatedAtMs:capturedAtMs,operation:'last_curve_sample',version:1,inputs:['curve']},
     beanName:{kind:'user_selected',capturedAtMs,context:'bean_association'},
     rating:{kind:'user_reported',capturedAtMs},taste:{kind:'user_reported',capturedAtMs},notes:{kind:'user_reported',capturedAtMs},
    },
   },
  })
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])

  expect(c).toContain('снимок рецепта')
  expect(c).toContain('таймер')
  expect(c).toContain('выбрано пользователем')
  expect(c).toContain('BLE-весы')
  expect(c).toContain('246.5 г')
  expect(c).toContain('tare offset 1.5 г')
  expect(c).toContain('device stable')
  expect(c).toContain('receivedAtMs')
  expect(c).toContain('последняя сохранённая точка')
  expect(c).not.toContain('Фактический выход напитка')
 })

 it('does not upgrade legacy finalG or curves to measured scale output',()=>{
  const legacy=log({finalG:245,curve:[{t:180,g:245}]})
  const c=buildContext({name:'entry',id:'l1'},[],[],[legacy])

  expect(c).toContain('источник не указан')
  expect(c).toContain('245 г')
  expect(c).not.toContain('Фактический выход напитка')
  expect(c).not.toContain('по показанию весов')
 })

 it('keeps critical measurement provenance ahead of long notes when context is truncated',()=>{
  const capturedAtMs=1_700_000_000_000
  const evidence={
   version:1 as const,kind:'instrument_reading' as const,
   instrument:{type:'scale' as const,transport:'web_bluetooth' as const,driverId:'futula'},
   sourceUnit:'г' as const,deviceValueG:246.5,siteTareOffsetG:1.5,deviceStable:false,receivedAtMs:capturedAtMs,
  }
  const l=log({
   finalG:245,curve:[{t:180,g:245,evidence}],
   notes:'note '.repeat(2_000),
   provenance:{version:1,fields:{
    finalG:{kind:'calculated',calculatedAtMs:capturedAtMs,operation:'last_curve_sample',version:1,inputs:['curve']},
    notes:{kind:'user_reported',capturedAtMs},
   }},
  })
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])

  expect(c.length).toBeLessThanOrEqual(4_000)
  expect(c).toContain('246.5 г')
  expect(c).toContain('device stable: false')
 })
 it('does not fabricate missing values for legacy log',()=>{
  const legacy={id:'legacy',title:'Старая запись',createdAt:1} as unknown as BrewLog,c=buildContext({name:'entry',id:'legacy'},[],[],[legacy])
  expect(c).toContain('метод не указан');expect(c).toContain('доза не указана');expect(c).toContain('длительность таймера не сохранена');expect(c).not.toContain('undefined')
 })
 it('returns empty context for missing ids',()=>{expect(buildContext({name:'edit'},[recipe()],[],[])).toBe('');expect(buildContext({name:'entry',id:'none'},[],[],[])).toBe('')})

 it('does not throw on malformed instrument evidence and keeps the log renderable',()=>{
  const malformed=[
   {version:1,kind:'instrument_reading'},
   {version:1,kind:'instrument_reading',instrument:null},
   {version:1,kind:'instrument_reading',instrument:'scale'},
   {version:1,kind:'instrument_reading',instrument:{}},
   null,
   'evidence',
  ]
  for(const evidence of malformed){
   const l=log({curve:[{t:10,g:24,evidence} as never]})
   const c=buildContext({name:'entry',id:'l1'},[],[],[l])

   expect(c).toContain('точки с валидным BLE evidence: 0')
   expect(c).toContain('происхождение показания не указано')
  }
 })

 it('does not throw on malformed curve points themselves',()=>{
  const curves=[[null],[5],['x'],[{t:10,g:24},null]]
  for(const curve of curves){
   const l=log({curve:curve as never})

   expect(()=>buildContext({name:'entry',id:'l1'},[],[],[l])).not.toThrow()
   expect(buildContext({name:'entry',id:'l1'},[],[],[l])).toContain('точки с валидным BLE evidence: 0')
  }
 })

 it('rejects evidence whose grams contradict the device-minus-tare value',()=>{
  const evidence={
   version:1 as const,kind:'instrument_reading' as const,
   instrument:{type:'scale' as const,transport:'web_bluetooth' as const,driverId:'futula'},
   sourceUnit:'г' as const,deviceValueG:246.5,siteTareOffsetG:1.5,deviceStable:true,receivedAtMs:1,
  }
  const l=log({curve:[{t:10,g:999,evidence}]})
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])

  expect(c).toContain('точки с валидным BLE evidence: 0')
  expect(c).toContain('происхождение показания не указано')
 })

 it('keeps valid evidence counted alongside malformed neighbours',()=>{
  const good={
   version:1 as const,kind:'instrument_reading' as const,
   instrument:{type:'scale' as const,transport:'web_bluetooth' as const,driverId:'futula'},
   sourceUnit:'г' as const,deviceValueG:246.5,siteTareOffsetG:1.5,deviceStable:true,receivedAtMs:1,
  }
  const l=log({curve:[
   {t:5,g:10,evidence:{version:1,kind:'instrument_reading'}},
   {t:10,g:245,evidence:good},
  ] as never})
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])

  expect(c).toContain('точки с валидным BLE evidence: 1')
  expect(c).toContain('BLE-весы')
 })

 it('treats invalid saved TDS bands as unclassified context',()=>{
  const invalidBands: unknown[]=['hard','unknown',42,null]
  for(const band of invalidBands){
   const recipeContext=buildContext({name:'timer',id:'r1'},[recipe({waterTdsBand:band as never})],[],[])
   const journalContext=buildContext({name:'entry',id:'l1'},[],[],[log({waterTdsBand:band as never})])

   for(const context of [recipeContext,journalContext]){
    expect(context).toContain('Категория TDS не распознана')
    expect(context).not.toContain('Выбранная категория TDS:')
    expect(context).not.toContain('undefined')
   }
  }
 })

 it('rejects BLE evidence when the sample timer coordinate is invalid',()=>{
  const evidence={
   version:1 as const,kind:'instrument_reading' as const,
   instrument:{type:'scale' as const,transport:'web_bluetooth' as const,driverId:'futula'},
   sourceUnit:'г' as const,deviceValueG:246.5,siteTareOffsetG:1.5,deviceStable:true,receivedAtMs:1,
  }
  const invalidTimes: unknown[]=[undefined,NaN,Infinity,-1,'10']
  for(const t of invalidTimes){
   const l=log({curve:[{t,g:245,evidence} as never]})
   const c=buildContext({name:'entry',id:'l1'},[],[],[l])

   expect(c).toContain('точки с валидным BLE evidence: 0')
   expect(c).not.toContain('timer t=')
   expect(c).not.toContain('undefined')
   expect(c).not.toContain('NaN')
  }
 })

 it('does not render malformed last-point coordinates as prompt data',()=>{
  const malformedCurves=[
   [5],
   ['x'],
   [{t:10,g:Number.NaN}],
   [{t:Number.NaN,g:24}],
   [{t:10,g:24},null],
  ]
  for(const curve of malformedCurves){
   const c=buildContext({name:'entry',id:'l1'},[],[],[log({curve:curve as never})])

   expect(c).toContain('повреждено 1')
   expect(c).not.toContain('undefined')
   expect(c).not.toContain('NaN')
  }
 })

 it('bounds oversized BrewLog titles so measurement provenance survives the context limit',()=>{
  const capturedAtMs=1_700_000_000_000
  const evidence={
   version:1 as const,kind:'instrument_reading' as const,
   instrument:{type:'scale' as const,transport:'web_bluetooth' as const,driverId:'futula'},
   sourceUnit:'г' as const,deviceValueG:246.5,siteTareOffsetG:1.5,deviceStable:true,receivedAtMs:capturedAtMs,
  }
  const l=log({
   title:'Очень длинное название записи. '.repeat(500),
   finalG:245,
   curve:[{t:180,g:245,evidence}] as never,
   provenance:{version:1,fields:{
    finalG:{kind:'calculated',calculatedAtMs:capturedAtMs,operation:'last_curve_sample',version:1,inputs:['curve']},
   }} as never,
  })
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])

  expect(c.length).toBeLessThanOrEqual(4_000)
  expect(c).toContain('название сокращено')
  expect(c).toContain('точки с валидным BLE evidence: 1')
  expect(c).toContain('BLE-весы')
  expect(c).toContain('finalG — расчётное значение')
 })

 it('labels unsupported future BrewLog provenance separately from absent sources',()=>{
  const future={version:2,fields:{rating:{kind:'verified_review',reviewer:'new-client'}},verification:{algorithm:'v2',proof:'opaque'}}
  const c=buildContext({name:'entry',id:'l1'},[],[],[log({provenance:future as never})])

  expect(c).toContain('provenance неизвестной версии')
  expect(c).toContain('не интерпретируется этой версией BrewMate')
  expect(c).not.toContain('источник не указан')
 })

 it('reports unsupported future point evidence separately from missing evidence',()=>{
  const futureEvidence={version:2,kind:'scale_measurement_v2',payload:{opaque:true}}
  const c=buildContext({name:'entry',id:'l1'},[],[],[log({
   curve:[{t:10,g:24,evidence:futureEvidence}] as never,
  })])

  expect(c).toContain('точки с неподдерживаемым evidence: 1')
  expect(c).toContain('точки с валидным BLE evidence: 0')
  expect(c).toContain('evidence неизвестной версии')
  expect(c).toContain('не интерпретируется этой версией BrewMate')
  expect(c).not.toContain('BLE-весы')
 })

 it('does not forward legacy rating or taste values into Companion context',()=>{
  const legacy=log({rating:4,taste:'balanced',provenance:undefined})
  const c=buildContext({name:'entry',id:'l1'},[],[],[legacy])

  expect(c).not.toContain('4/5')
  expect(c).not.toContain('Сенсорная оценка пользователя')
  expect(c).not.toContain('сбалансированный')
  expect(c).not.toContain('Вкусовая отметка пользователя')
 })

 it('does not trust malformed user_reported markers for rating or taste',()=>{
  const malformed=log({
   rating:4,
   taste:'balanced',
   provenance:{version:1,fields:{
    rating:{kind:'user_reported',capturedAtMs:-1},
    taste:{kind:'user_reported',capturedAtMs:'1'},
   }} as never,
  })
  const c=buildContext({name:'entry',id:'l1'},[],[],[malformed])

  expect(c).not.toContain('4/5')
  expect(c).not.toContain('Сенсорная оценка пользователя')
  expect(c).not.toContain('сбалансированный')
  expect(c).not.toContain('Вкусовая отметка пользователя')
 })


})
it('keeps named planned water in the bean, timer and journal without substituting a TDS category', () => {
  const planned = { name: '60/30', gh: 60, alkalinity: 30 }
  const actual = { name: '60/25', gh: 60, alkalinity: 25 }
  const selection: BeanRecipeSelection = { beanId: 'b1', method: 'hario-switch', dose: 12, water: null, waterPlan: planned }
  const fromBean = buildContext({ name: 'bean', id: 'b1' }, [], [bean()], [], selection)
  expect(fromBean).toContain('Плановая вода (выбранный профиль): 60/30')
  expect(fromBean).not.toContain('профиль воды не выбран')
  expect(buildContext({ name: 'timer', id: 'r1' }, [recipe({ waterPlan: planned })], [], [])).toContain('60/30')
  const fromCup = buildContext({ name: 'entry', id: 'l1' }, [], [], [log({ waterPlan: planned, waterSnapshot: actual })])
  expect(fromCup).toContain('Плановая вода: 60/30')
  expect(fromCup).toContain('Записанная вода чашки (не независимое измерение): 60/25')
})

it('machine context does not promote an unmarked actual snapshot to user selection',()=>{
 const raw=log({method:'moccamaster',waterPlan:{name:'Plan'},waterSnapshot:{name:'Unverified',tds:20}})
 const entry={name:'entry',id:'l1'} as const
 expect(buildContext(entry,[],[],[raw])).not.toContain('Unverified')
 const selected={...raw,provenance:createBrewLogProvenance(raw,raw.createdAt)}
 expect(buildContext(entry,[],[],[selected])).toContain('Записанная вода чашки (не независимое измерение): Unverified · TDS 20')
})
