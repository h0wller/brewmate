import { expect,test,type Page } from '@playwright/test'
import {readFile,writeFile} from 'node:fs/promises'
import type {BrewLog,Recipe} from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Плановая вода QA',gh:60,alkalinity:30,tds:100}
const fixed=['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1']
const prefixes=['brewmate.trial-source.v1.','brewmate.observation.','brewmate.temperature-outcome.','brewmate.decision.v1.']
const raw=(page:Page)=>page.evaluate(({fixed,prefixes})=>Object.fromEntries([...new Set([...fixed,...Object.keys(localStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))])].sort().map(key=>[key,localStorage.getItem(key)])),{fixed,prefixes})
const planFor=(method:Recipe['method']):Recipe=>({id:'repeat-lineage-plan',title:'Кофе · повтор QA',method,doseG:method==='moccamaster'?30:15,waterG:method==='moccamaster'?500:250,tempC:93,waterPlan:water,grind:{size:'medium',grinder,setting:'20 кликов'},createdAt:1,steps:method==='moccamaster'?[{duration:300,pourTo:500}]:method==='hario-switch'?[{duration:120,pourTo:250,valve:'closed'},{duration:60,pourTo:250,valve:'open'}]:[{duration:180,pourTo:250}]})
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const create=(page:Page)=>panel(page).getByRole('button',{name:'Создать рецепт',exact:true})
const key=(r:Recipe)=>'brewmate.trial-source.v1.'+r.id
const link=(s:BrewLog)=>JSON.stringify([s.id,s.createdAt,'repeat'])
const brewing=({method,doseG,waterG,tempC,grind,steps,waterPlan}:Recipe|BrewLog)=>({method,doseG,waterG,tempC,grind,steps,waterPlan})
const noLinks=(snapshot:Record<string,string|null>,recipe:Recipe)=>Object.fromEntries(Object.entries(snapshot).filter(([k])=>k!==key(recipe)))
const backup=(page:Page)=>page.getByRole('region',{name:'Резервная копия'})
const settings=async(page:Page)=>{await page.goto('/#/settings');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()}
async function sourceCup(page:Page,method:Recipe['method'],width:number,title?:string,patch?:Partial<Recipe>){
  const plan={...planFor(method),...patch}
  if(title)plan.title=title
  await page.setViewportSize({width,height:844});await page.addInitScript(p=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([p]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:p.grind?.grinder,calibration:{}}))
  },plan)
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  await brew(page,method)
  const [s]=JSON.parse((await raw(page))['brewmate.logs.v1']!) as BrewLog[]
  expect(s).toMatchObject({recipeId:plan.id,method,provenance:{fields:{durationS:{kind:'timer',clock:'app_wall_clock'}}}})
  expect(brewing(s)).toEqual(brewing(plan));expect(s.durationS).toBe(method==='moccamaster'?300:180)
  return {s,plan}
}
async function brew(page:Page,method:Recipe['method']){
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  if(method==='hario-switch'){
    const step=page.locator('.steps [aria-current="step"]');await expect(step).toContainText('Клапан: закрой вручную')
    await page.clock.fastForward(121_000);await expect(step).toContainText('Клапан: открой вручную');await page.clock.fastForward(59_000)
  }else await page.clock.fastForward((method==='moccamaster'?300:180)*1000)
  await expect(page.getByRole('timer')).toHaveText(method==='moccamaster'?'5:00':'3:00')
  const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
  await page.getByRole('button',{name:/Записать в журнал/i}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
}
async function addMeasurement(page:Page){
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,3');await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
}
async function repeatCopy(page:Page,before:Awaited<ReturnType<typeof raw>>,s:BrewLog,expectedNew:boolean){
  await expect(create(page)).toBeVisible();expect(await raw(page)).toEqual(before)
  await create(page).click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/);await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
  const after=await raw(page),[r,...old]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  if(expectedNew){
    expect(JSON.stringify(old)).toBe(before['brewmate.recipes.v1']);expect(r.id).not.toBe(s.recipeId);expect(brewing(r)).toEqual(brewing(s))
    // Independently verify all other protected bytes both on the current
    // missing-link baseline and on the eventual linked implementation.
    expect(noLinks(after,r)).toEqual({...before,'brewmate.recipes.v1':after['brewmate.recipes.v1']})
  }else expect(after).toEqual(before)
  return {r,after}
}

test('Moccamaster ordinary explicit repeat retains a local source anchor, but no dedup or inferred actual water',async({page,browser},info)=>{
  test.setTimeout(60_000)
  const {s}=await sourceCup(page,'moccamaster',320);expect(s.waterPlan).toEqual(water);expect(s.waterSnapshot).toBeUndefined()
  await addMeasurement(page)
  const before=await raw(page);expect(before['brewmate.extraction-records.v1']).not.toBeNull();expect(Object.keys(before).filter(k=>k.startsWith('brewmate.trial-source.'))).toEqual([])
  const first=await repeatCopy(page,before,s,true)
  await page.screenshot({path:info.outputPath('first-repeat-320.png'),fullPage:true})
  await page.goto('/#/journal/'+s.id);await page.clock.fastForward(1000)
  const second=await repeatCopy(page,first.after,s,true);expect(second.r.id).not.toBe(first.r.id)
  await writeFile(info.outputPath('actual-first-and-second-copy.json'),JSON.stringify({s,before,first,second},null,2))
  await page.screenshot({path:info.outputPath('second-repeat-320.png'),fullPage:true})
  expect.soft(first.after[key(first.r)],'first repeat has canonical source anchor').toBe(link(s))
  expect(second.after[key(second.r)],'second independent repeat has canonical source anchor').toBe(link(s))
  expect(test.info().errors).toHaveLength(0)
  // After linking exists, record a genuinely distinct repeated cup and
  // confirm no inherited measurement, observation, memory or actual water.
  await page.reload();expect(await raw(page)).toEqual(second.after);await page.clock.fastForward(1000);await brew(page,'moccamaster')
  const final=await raw(page),[n,old]=JSON.parse(final['brewmate.logs.v1']!) as BrewLog[]
  expect(old).toEqual(s);expect(n.id).not.toBe(s.id);expect(n.recipeId).toBe(second.r.id);expect(n.startedAt).toBeGreaterThan(s.createdAt)
  expect(n.waterPlan).toEqual(water);expect(n.waterSnapshot).toBeUndefined();expect(brewing(n)).toEqual(brewing(s))
  expect(final).toEqual({...second.after,'brewmate.logs.v1':final['brewmate.logs.v1']})
  const compare=page.locator('.journal-comparison').filter({hasText:'исходной чашк'});await expect(compare).toHaveCount(1)
  if(await compare.evaluate(el=>el instanceof HTMLDetailsElement&&!el.open))await compare.locator(':scope > summary').click()
  const waterContext=compare.getByText(/Фактическая вода.{0,100}(не записывается|не указана|неизвестна|не подтверждена)/i)
  await expect(waterContext).toBeVisible()
  await expect(waterContext).toContainText(/сопоставимость.{0,70}не подтверждена/i)
  await expect(page.getByRole('region',{name:'Предыдущая сопоставимая проба'})).toHaveCount(0)
  await expect(page.getByRole('region',{name:'Сохранённый результат сравнения сухости'})).toHaveCount(0)
  await expect(page.getByRole('region',{name:'Сохранённый результат сравнения',exact:true})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('linked-child-descriptive.png'),fullPage:true})
  // Existing backup format, not a new schema. Restore exact links, then
  // verify a deliberately conflicting local link is retained.
  await settings(page);const pending=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const path=info.outputPath('repeat-lineage-backup.json');await(await pending).saveAs(path)
  const file=JSON.parse(await readFile(path,'utf8')),data=file.data??file
  for(const copy of [first.r,second.r])expect(data.personal.trialSources).toContainEqual({recipeId:copy.id,logId:s.id,logCreatedAt:s.createdAt,repeat:true})
  expect(await raw(page)).toEqual(final)
  const context=await browser.newContext({viewport:{width:390,height:844}})
  try{
    const dest=await context.newPage();await settings(dest);await backup(dest).locator('input[type=file]').setInputFiles(path)
    await expect.poll(async()=> (await raw(dest))[key(second.r)]).toBe(link(s))
    const restored=await raw(dest);expect(restored[key(first.r)]).toBe(link(s));expect(restored['brewmate.extraction-records.v1']).toBe(final['brewmate.extraction-records.v1'])
    const conflict=JSON.stringify([n.id,n.createdAt,'repeat'])
    await dest.evaluate(({k,v})=>localStorage.setItem(k,v),{k:key(first.r),v:conflict})
    const orphan={recipeId:'missing-recipe-lineage-qa',logId:s.id,logCreatedAt:s.createdAt,repeat:true}
    data.personal.trialSources.push(orphan)
    const orphanPath=info.outputPath('repeat-lineage-backup-orphan-fixture.json')
    await writeFile(orphanPath,JSON.stringify(file))
    await backup(dest).locator('input[type=file]').setInputFiles(orphanPath)
    await expect(backup(dest).getByRole('status')).toContainText('локальная связь другая')
    await expect(backup(dest).getByRole('status')).toContainText('рецепта нет')
    expect((await raw(dest))[key(first.r)]).toBe(conflict);expect((await raw(dest))[key(second.r)]).toBe(link(s))
    expect((await raw(dest))['brewmate.trial-source.v1.'+orphan.recipeId]).toBeUndefined()
  }finally{await context.close()}
})

for(const method of ['v60','hario-switch'] as const)test(`existing ${method} explicit repeat preserves reuse and canonical lineage`,async({page})=>{
  const {s}=await sourceCup(page,method,390),before=await raw(page)
  const first=await repeatCopy(page,before,s,true);expect(first.after[key(first.r)]).toBe(link(s))
  await page.goto('/#/journal/'+s.id);await page.clock.fastForward(1000)
  const repeat=await repeatCopy(page,first.after,s,false);expect(repeat.r.id).toBe(first.r.id)
})

for(const hazard of ['replaced','deleted'] as const)test(`Moccamaster explicit repeat refuses stale ${hazard} source without writes`,async({page})=>{
  const {s}=await sourceCup(page,'moccamaster',390),before=await raw(page)
  await expect(create(page)).toBeVisible()
  await page.evaluate(({hazard,s})=>{
    if(hazard==='replaced'){const k='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(k)!);rows[0].createdAt+=1;localStorage.setItem(k,JSON.stringify(rows))}
    else{const k='brewmate.deleted.v1',markers=JSON.parse(localStorage.getItem(k)??'{}');markers[s.id]=Date.now()+1000;localStorage.setItem(k,JSON.stringify(markers))}
  },{hazard,s})
  const changed=await raw(page);expect(changed).toEqual({...before,[hazard==='replaced'?'brewmate.logs.v1':'brewmate.deleted.v1']:changed[hazard==='replaced'?'brewmate.logs.v1':'brewmate.deleted.v1']})
  await create(page).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  await expect(page.getByRole('status').filter({hasText:/Не удалось подтвердить|Исходная чашка изменилась/})).toBeVisible()
  expect(await raw(page)).toEqual(changed)
})

for(const failure of ['link','recipe'] as const)test(`Moccamaster ${failure} write refusal leaves no lasting link and permits explicit retry`,async({page})=>{
  const {s}=await sourceCup(page,'moccamaster',390),before=await raw(page)
  await page.evaluate(failure=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value){
      if(failure==='link'?key.startsWith('brewmate.trial-source.v1.'):key==='brewmate.recipes.v1')throw new Error('QA write refusal')
      return set.call(this,key,value)
    }
    Object.assign(window,{__restoreMoccaWrite:()=>{Storage.prototype.setItem=set}})
  },failure)
  await create(page).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  await expect(page.getByRole('status').filter({hasText:/Не удалось (связать план|сохранить рецепт)/})).toBeVisible()
  expect(await raw(page)).toEqual(before)
  await page.evaluate(()=>(window as unknown as {__restoreMoccaWrite:()=>void}).__restoreMoccaWrite())
  const after=await repeatCopy(page,before,s,true);expect(after.after[key(after.r)]).toBe(link(s))
})

test('repeat actual dry dose differs from saved plan: deliberate choice before writing',async({page})=>{
  const {s}=await sourceCup(page,'moccamaster',390)
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  const manual=page.getByLabel('TDS напитка, %',{exact:true})
  await manual.fill('1,3')
  const ey=page.getByText(/^Рассчитать EY/);if(await ey.isVisible())await ey.click()
  await page.getByLabel('Фактическая доза, г (необязательно)',{exact:true}).fill('28')
  await page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('440')
  await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  const before=await raw(page)
  await create(page).click()
  const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button',{name:'Фактическая доза: 28 г',exact:true})).toBeVisible()
  await expect(dialog.getByRole('button',{name:'Доза по плану: 30 г',exact:true})).toBeVisible()
  expect(await raw(page)).toEqual(before)
  await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(await raw(page)).toEqual(before)
  await create(page).click()
  await dialog.getByRole('button',{name:'Фактическая доза: 28 г',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await raw(page),[r,...old]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(r.doseG).toBe(28);expect(r.waterG).toBe(s.waterG)
  expect(r.steps).toEqual(s.steps);expect(r.tempC).toBe(s.tempC);expect(r.grind).toEqual(s.grind)
  expect(JSON.stringify(old)).toBe(before['brewmate.recipes.v1'])
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
  expect(after[key(r)]).toBe(link(s))
  await expect(page.getByRole('timer')).toHaveText('0:00')
})

test('repeat actual dry dose V60 starter title and exact start anchor',async({page})=>{
  const {s}=await sourceCup(page,'v60',320,'Стартовый V60 · 15 г')
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,3')
  const doseInput=page.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  if(!(await doseInput.isVisible()))await page.getByText(/^Рассчитать EY/).click()
  await doseInput.fill('14')
  await page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('225')
  await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  const before=await raw(page)
  const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  await create(page).click();await expect(dialog).toBeVisible()
  await page.evaluate(()=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows[0].startedAt+=1;localStorage.setItem(key,JSON.stringify(rows))})
  const changed=await raw(page)
  await dialog.getByRole('button',{name:'Фактическая доза: 14 г',exact:true}).click()
  await expect(dialog.getByRole('alert')).toContainText('Исходная чашка или замеры дозы изменились')
  expect(await raw(page)).toEqual(changed)
  await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
  await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw!),before['brewmate.logs.v1'])
  await page.reload();await create(page).click()
  await dialog.getByRole('button',{name:'Фактическая доза: 14 г',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await raw(page),[r]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(r.title).toBe('Повтор · Стартовый V60')
  expect(r.doseG).toBe(14)
  expect(r.waterG).toBe(s.waterG)
  expect(r.steps).toEqual(s.steps)
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
})

async function saveDryDose(page:Page,actual:number){
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,73')
  const dose=page.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  if(!(await dose.isVisible()))await page.getByText(/^Рассчитать EY/).click()
  await dose.fill(String(actual))
  await page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('440')
  await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
}

for (const width of [320,390]) test(`actual dose advice: use a truthful control cup before reducing strength ${width}`,async({page})=>{
  const {s}=await sourceCup(page,'moccamaster',width)
  await saveDryDose(page,28)
  const before=await raw(page)
  await panel(page).getByRole('button',{name:'Да',exact:true}).click()
  await panel(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  const control=panel(page).getByRole('group',{name:'Фактическая доза отличается от плана'})
  await expect(control).toContainText('30 г');await expect(control).toContainText('28 г')
  const repeat=control.getByRole('button',{name:'Выбрать дозу для контрольной чашки',exact:true})
  await expect(repeat).toBeVisible()
  expect(await raw(page)).toEqual(before)
  await repeat.click()
  const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button',{name:'Фактическая доза: 28 г',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await raw(page),[r]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(r.doseG).toBe(28);expect(r.waterG).toBe(s.waterG);expect(r.steps).toEqual(s.steps)
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1']);expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
})

test('actual dose advice: matching dose leaves the usual trial, a stale click cannot write',async({page})=>{
  await sourceCup(page,'moccamaster',390)
  await saveDryDose(page,30)
  await panel(page).getByRole('button',{name:'Да',exact:true}).click()
  await panel(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await expect(panel(page).locator('.guided-values strong')).toHaveText(['30 г','28.5 г'])
  const action=panel(page).getByRole('button',{name:'Попробовать этот вариант',exact:true})
  await expect(action).toBeVisible()
  // Same-tab change, intentionally without a storage event: click must re-read.
  await page.evaluate(()=>{const key='brewmate.extraction-records.v1',records=JSON.parse(localStorage.getItem(key)!);records[0].measurement.actualDryDose.grams=28;localStorage.setItem(key,JSON.stringify(records))})
  const changed=await raw(page)
  await action.click()
  await expect(panel(page).getByRole('group',{name:'Фактическая доза отличается от плана'})).toBeVisible()
  expect(await raw(page)).toEqual(changed)
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
})

test('actual dose advice: conflicting reports never choose one automatically; stale control cannot write',async({page})=>{
  await sourceCup(page,'moccamaster',390)
  await saveDryDose(page,28)
  await page.evaluate(()=>{const key='brewmate.extraction-records.v1',records=JSON.parse(localStorage.getItem(key)!);const duplicate=structuredClone(records[0]);duplicate.id+='/another-dose';duplicate.measurement.actualDryDose.grams=29;localStorage.setItem(key,JSON.stringify([...records,duplicate]))})
  await page.reload()
  await panel(page).getByRole('button',{name:'Да',exact:true}).click()
  await panel(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
  const conflict=panel(page).getByRole('group',{name:'Фактическая доза неоднозначна'})
  await expect(conflict).toContainText('28 / 29 г')
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  const before=await raw(page)
  const choose=conflict.getByRole('button',{name:'Выбрать дозу для контрольной чашки',exact:true})
  await choose.click()
  const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  await expect(dialog.getByRole('button',{name:/^Фактическая доза:/})).toHaveCount(0)
  await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(await raw(page)).toEqual(before)
  await page.evaluate(()=>localStorage.removeItem('brewmate.extraction-records.v1'))
  const changed=await raw(page)
  await choose.click()
  await expect(panel(page).getByRole('alert')).toContainText('Замеры дозы изменились')
  expect(await raw(page)).toEqual(changed)
  await expect(dialog).toHaveCount(0)
})

for(const method of ['v60','hario-switch'] as const)test(`actual dose advice: ${method} does not alter other brew factors from a false baseline`,async({page})=>{
  await sourceCup(page,method,320)
  await saveDryDose(page,14)
  await panel(page).getByRole('button',{name:'Да',exact:true}).click()
  await panel(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await expect(panel(page).getByRole('group',{name:'Фактическая доза отличается от плана'})).toContainText('14 г')
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  await expect(panel(page).getByText('Настроить вручную',{exact:true})).toHaveCount(0)
})

for (const method of ['moccamaster','v60'] as const) test(`mass-only reader · ${method}`, async ({page})=>{
 const {s}=await sourceCup(page,method,390)
 const grams=method==='moccamaster'?28:14
 // Simulated imported record, not a save operation. Writer explicitly absent.
 await page.evaluate(({s,grams})=>localStorage.setItem('brewmate.extraction-records.v1',JSON.stringify([{version:1,id:'mass-1',logId:s.id,cupAnchor:{createdAt:s.createdAt,startedAt:s.startedAt},measurement:{version:2,actualDryDose:{grams,source:'user_reported',recordedAtMs:s.createdAt+100},beverageMass:{grams:s.method==='moccamaster'?440:220,source:'user_reported',recordedAtMs:s.createdAt+100}}}])) ,{s,grams})
 const before=await raw(page)
 await page.reload()
 const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
 const list=page.getByRole('list',{name:'Сохранённые замеры'})
 await expect(list).toContainText('фактическая доза '+grams+' г')
 await expect(list).toContainText('TDS не записан, EY не рассчитано.')
 expect(await raw(page)).toEqual(before)
 await create(page).click()
 const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
 await expect(dialog.getByRole('button',{name:'Фактическая доза: '+grams+' г',exact:true})).toBeVisible()
 expect(await raw(page)).toEqual(before)
 await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
 expect(await raw(page)).toEqual(before)
})

for(const method of ['moccamaster','v60'] as const) for(const width of [320,390]) test(`save actual mass without TDS · ${method} · ${width}px`,async({page},info)=>{
  test.setTimeout(30_000)
  const {s}=await sourceCup(page,method,width,undefined,method==='moccamaster'?{doseG:57,waterG:1000,steps:[{duration:300,pourTo:1000}]}:undefined)
  const grams=method==='moccamaster'?55:14
  const beverage=method==='moccamaster'?900:220
  const before=await raw(page)
  const bagBefore=await page.evaluate(()=>localStorage.getItem('brewmate.bag-ledger.v1'))
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  const ey=page.getByText(/^Рассчитать EY/);if(await ey.isVisible())await ey.click()
  const dose=page.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  const mass=page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true})
  const tds=page.getByLabel('TDS напитка, %',{exact:true})
  const save=page.getByRole('button',{name:'Сохранить замер',exact:true})
  await expect(dose).toHaveAccessibleDescription(/сухого молотого кофе.*после подготовки.*не расход из пачки/i)
  await dose.fill(String(grams))
  await expect(dose).toHaveAccessibleDescription(/сухого молотого кофе.*после подготовки.*не расход из пачки/i)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0)
  await dose.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('dose-form.png')})
  await mass.fill(String(beverage))
  // Invalid nonempty TDS must not silently become a mass-only observation.
  await tds.fill('0');await save.click()
  await expect(page.getByRole('alert').filter({hasText:/Проверьте TDS/})).toBeVisible()
  expect(await raw(page)).toEqual(before)
  await tds.fill('')
  await save.click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible({timeout:4000})
  const saved=await raw(page)
  expect(saved['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  const [rec]=JSON.parse(saved['brewmate.extraction-records.v1']!)
  expect(rec).toMatchObject({logId:s.id,cupAnchor:{createdAt:s.createdAt,startedAt:s.startedAt},measurement:{version:2,actualDryDose:{grams,source:'user_reported'},beverageMass:{grams:beverage,source:'user_reported'}}})
  expect(Object.keys(rec.measurement).sort()).toEqual(['actualDryDose','beverageMass','version'])
  await page.reload()
  const disclosure2=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure2.isVisible())await disclosure2.click()
  const list=page.getByRole('list',{name:'Сохранённые замеры'})
  await expect(list).toContainText('фактическая доза '+grams+' г')
  await expect(list).toContainText('TDS не записан, EY не рассчитано.')
  await create(page).click()
  const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  await expect(dialog.getByRole('button',{name:'Фактическая доза: '+grams+' г',exact:true})).toBeVisible()
  expect(await raw(page)).toEqual(saved)
  await expect(dialog).toContainText('не расход из пачки')
  const rect=await dialog.boundingBox();expect(rect).not.toBeNull();expect(rect!.x).toBeGreaterThanOrEqual(0);expect(rect!.x+rect!.width).toBeLessThanOrEqual(width)
  await dialog.screenshot({path:info.outputPath('dose-dialog.png')})
  await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(await raw(page)).toEqual(saved)
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.bag-ledger.v1'))).toBe(bagBefore)
  await create(page).click()
  await dialog.getByRole('button',{name:'Фактическая доза: '+grams+' г',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await raw(page)
  const [r]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(r.doseG).toBe(grams);expect(r.waterG).toBe(s.waterG)
  expect(after['brewmate.logs.v1']).toBe(saved['brewmate.logs.v1'])
  expect(after['brewmate.extraction-records.v1']).toBe(saved['brewmate.extraction-records.v1'])
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.bag-ledger.v1'))).toBe(bagBefore)
})

test('mass-only actual dose is not treated as plan when Enso suggests less strength',async({page})=>{
  const {s}=await sourceCup(page,'moccamaster',390,undefined,{doseG:57,waterG:1000,steps:[{duration:300,pourTo:1000}]})
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  await page.getByText(/^Рассчитать EY/).click()
  await page.getByLabel('Фактическая доза, г (необязательно)',{exact:true}).fill('55')
  await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  const before=await raw(page)
  await panel(page).getByRole('button',{name:'Да',exact:true}).click()
  await panel(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  const control=panel(page).getByRole('group',{name:'Фактическая доза отличается от плана'})
  await expect(control).toContainText('57 г');await expect(control).toContainText('55 г')
  const repeat=control.getByRole('button',{name:'Выбрать дозу для контрольной чашки',exact:true})
  expect(await raw(page)).toEqual(before)
  await repeat.click()
  const dialog=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  await dialog.getByRole('button',{name:'Фактическая доза: 55 г',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await raw(page),[r]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(r.doseG).toBe(55);expect(r.waterG).toBe(s.waterG);expect(r.steps).toEqual(s.steps)
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
})
