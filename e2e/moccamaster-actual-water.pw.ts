import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'

const planned={name:'План B QA',gh:60,alkalinity:30,tds:100}
const actual={name:'Факт A QA',tds:20}
const profiles=[{id:'planned',...planned},{id:'actual',...actual}]
const choose=(page:Page)=>page.getByRole('combobox',{name:/Вода для этой чашки/})
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})
const raw=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>['brewmate.recipes.v1','brewmate.logs.v1','brewmate.extraction-records.v1','brewmate.water-profiles.v1','brewmate.deleted.v1','brewmate.beans.v1','brewmate.grinder.v1'].includes(k)||['brewmate.trial-source.','brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.'].some(p=>k.startsWith(p))).sort().map(k=>[k,localStorage.getItem(k)])))
const logs=async(page:Page)=>JSON.parse((await raw(page))['brewmate.logs.v1']??'[]') as BrewLog[]
function recipe(method:Recipe['method']):Recipe{
  const machine=method==='moccamaster'
  return {id:'actual-water-qa',title:'Фактическая вода QA',method,doseG:machine?30:15,waterG:machine?500:250,tempC:93,waterPlan:planned,grind:{size:'medium'},createdAt:1,steps:machine?[{duration:300,pourTo:500}]:method==='hario-switch'?[{duration:120,pourTo:250,valve:'closed'},{duration:60,pourTo:250,valve:'open'}]:[{duration:180,pourTo:250}]}
}
async function open(page:Page,method:Recipe['method']){
  const plan=recipe(method)
  await page.setViewportSize({width:390,height:844})
  await page.addInitScript(({plan,profiles})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify(profiles))
  },{plan,profiles})
  await page.goto('/#/recipes')
  const notice=button(page,'Понятно');if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await expect(button(page,'Старт')).toBeEnabled()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  return plan
}
async function finishPaused(page:Page){
  await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
}
async function startPause(page:Page){
  await button(page,'Старт').click();await page.clock.fastForward(10_000)
  await expect(page.getByRole('timer')).toHaveText('0:10')
  await button(page,'Пауза').click();await expect(button(page,'Продолжить')).toBeEnabled()
}

test('Moccamaster explicit actual water is a separate frozen snapshot; repeat requires fresh choice',async({page,browser,baseURL},info)=>{
  const plan=await open(page,'moccamaster'),before=await raw(page)
  await expect(page.getByText('Рекомендация производителя по воде',{exact:true})).toBeVisible()
  const selector=choose(page)
  console.log(JSON.stringify({method:plan.method,plan:plan.waterPlan,selectorCount:await selector.count(),rawBefore:before,canStart:await button(page,'Старт').isEnabled()}))
  await page.screenshot({path:info.outputPath('idle.png'),fullPage:true})
  // Intended RED: the optional selector does not exist on the published base.
  await expect(selector).toHaveCount(1)
  await expect(selector).toHaveValue('')
  await selector.selectOption('profile:actual')
  expect(await raw(page),'selection alone changes neither recipe nor journal').toEqual(before)
  await startPause(page)
  // Simulate profile editing after start, not a sensor or actual water change.
  await page.evaluate(({profiles})=>localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([profiles[0],{id:'actual',name:'После изменения',gh:90,tds:130}])),{profiles})
  await page.reload();await expect(button(page,'Продолжить')).toBeEnabled()
  await finishPaused(page)
  const cups=await logs(page);expect(cups).toHaveLength(1);const [cup]=cups
  expect(cup).toMatchObject({method:'moccamaster',recipeId:plan.id,waterPlan:planned,waterSnapshot:actual,durationS:10,provenance:{fields:{durationS:{kind:'timer'},waterSnapshot:{kind:'user_selected',context:'brew_context'}}}})
  expect(cup.waterSnapshot).toEqual(actual)
  expect(cup.waterSnapshot).not.toHaveProperty('gh');expect(cup.waterSnapshot).not.toHaveProperty('alkalinity')
  expect((await raw(page))['brewmate.recipes.v1']).toBe(before['brewmate.recipes.v1'])
  const recorded=await raw(page);expect(recorded).toEqual({...before,'brewmate.water-profiles.v1':recorded['brewmate.water-profiles.v1'],'brewmate.logs.v1':recorded['brewmate.logs.v1']});await page.reload();expect(await raw(page)).toEqual(recorded)
  const create=page.getByRole('region',{name:'Быстрая оценка'}).getByRole('button',{name:'Создать рецепт',exact:true})
  await create.click();const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
  await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:/^Отмена$/}).click();expect(await raw(page)).toEqual(recorded)
  await create.click();await dialog.getByRole('button',{name:/^План: План B QA/}).click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  await expect(choose(page)).toHaveValue('');await expect(button(page,'Старт')).toBeEnabled()
  const recipes=JSON.parse((await raw(page))['brewmate.recipes.v1']!) as Recipe[]
  expect(recipes[0].waterPlan).toEqual(planned);expect(recipes[0].id).not.toBe(plan.id)
  expect(recipes[0]).not.toHaveProperty('waterSnapshot');expect(await logs(page)).toEqual([cup])
  const copied=await raw(page),link='brewmate.trial-source.v1.'+recipes[0].id
  expect(copied).toEqual({...recorded,'brewmate.recipes.v1':copied['brewmate.recipes.v1'],[link]:JSON.stringify([cup.id,cup.createdAt,'repeat'])})
  await page.clock.fastForward(1000);await startPause(page);await finishPaused(page)
  const repeated=await logs(page);expect(repeated).toHaveLength(2);const [repeat,original]=repeated;expect(original).toEqual(cup);expect(repeat.waterPlan).toEqual(planned);expect(repeat).not.toHaveProperty('waterSnapshot')
  const after=await raw(page);expect(after).toEqual({...copied,'brewmate.logs.v1':after['brewmate.logs.v1']});expect(Object.keys(after).filter(k=>k.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  await page.screenshot({path:info.outputPath('fresh-repeat-unknown.png'),fullPage:true})
  await page.goto('/#/settings')
  const backup=page.getByRole('region',{name:'Резервная копия'}),pending=page.waitForEvent('download')
  await backup.getByRole('button',{name:'Скачать копию',exact:true}).click()
  const file=info.outputPath('actual-water-backup.json');await(await pending).saveAs(file)
  const clean=await browser.newContext({baseURL,viewport:{width:390,height:844}})
  try{
    const dest=await clean.newPage();await dest.goto('/#/settings')
    const backupDest=dest.getByRole('region',{name:'Резервная копия'})
    await backupDest.locator('input[type=file]').setInputFiles(file)
    await expect(backupDest.getByRole('status')).toContainText('Импорт завершён')
    expect(await logs(dest)).toEqual([repeat,cup])
    expect((await raw(dest))[link]).toBe(copied[link]);expect(Object.keys(await raw(dest)).filter(k=>k.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  }finally{await clean.close()}
})

for(const method of ['moccamaster','v60','hario-switch'] as const)test(`${method} control · optional water respects chosen or unknown actual`,async({page},info)=>{
  const plan=await open(page,method),before=await raw(page)
  if(method==='moccamaster'){
    // Legacy control accepts absence on the RED baseline only; main test
    // requires an empty selector on GREEN. No choice must remain unknown.
    if(await choose(page).count())await expect(choose(page)).toHaveValue('')
    const note=page.locator('details').filter({has:page.getByText('Рекомендация производителя по воде',{exact:true})})
    await note.locator('summary').click();await expect(note).toContainText('обратного осмоса');await note.locator('summary').click()
  }else{await expect(choose(page)).toHaveValue('');await choose(page).selectOption('profile:actual')}
  expect(await raw(page)).toEqual(before)
  await startPause(page);await finishPaused(page)
  const [cup]=await logs(page);expect(cup.waterPlan).toEqual(planned);expect(cup.recipeId).toBe(plan.id)
  if(method==='moccamaster')expect(cup).not.toHaveProperty('waterSnapshot');else expect(cup.waterSnapshot).toEqual(actual)
  expect((await raw(page))['brewmate.recipes.v1']).toBe(before['brewmate.recipes.v1'])
  expect(Object.keys(await raw(page)).filter(k=>k.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  console.log(JSON.stringify({method,planned:cup.waterPlan,actual:cup.waterSnapshot??'unknown',duration:cup.durationS}))
  await page.screenshot({path:info.outputPath('recorded.png'),fullPage:true})
})

// An already-open repeat dialog cannot adopt a water snapshot after its source
// provenance becomes unreadable, even when the profile and marker are unchanged.
test('Moccamaster repeat refuses changed provenance while water choice is open',async({page})=>{
  await open(page,'moccamaster');await choose(page).selectOption('profile:actual');await startPause(page);await finishPaused(page)
  const create=page.getByRole('region',{name:'Быстрая оценка'}).getByRole('button',{name:'Создать рецепт',exact:true})
  await create.click();const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
  await expect(dialog).toBeVisible();const before=await raw(page)
  await page.evaluate(()=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows[0].provenance.fields.durationS.capturedAtMs=-1;localStorage.setItem(key,JSON.stringify(rows))})
  const changed=await raw(page);expect(changed).toEqual({...before,'brewmate.logs.v1':changed['brewmate.logs.v1']})
  await dialog.getByRole('button',{name:/^Вода чашки: Факт A QA/}).click()
  await expect(dialog.getByRole('alert')).toContainText(/Не удалось подтвердить|Исходная чашка изменилась/)
  expect(await raw(page)).toEqual(changed);await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
})

test('repeat with different water and recorded dry dose rechecks measurements before any write',async({page})=>{
  const plan=await open(page,'moccamaster');await choose(page).selectOption('profile:actual');await startPause(page);await finishPaused(page)
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,3')
  const ey=page.getByText(/^Рассчитать EY/);if(await ey.isVisible())await ey.click()
  await page.getByLabel('Фактическая доза, г (необязательно)',{exact:true}).fill(String(plan.doseG-2))
  await page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('440')
  await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  const create=page.getByRole('region',{name:'Быстрая оценка'}).getByRole('button',{name:'Создать рецепт',exact:true})
  const dose=page.getByRole('dialog',{name:'Какую дозу взять для повтора?'})
  const water=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
  const before=await raw(page)
  await create.click();await dose.getByRole('button',{name:/^Фактическая доза:/}).click();await expect(water).toBeVisible()
  expect(await raw(page)).toEqual(before)
  const savedRecords=await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))
  await page.evaluate(()=>{
    const key='brewmate.extraction-records.v1',records=JSON.parse(localStorage.getItem(key)!)
    const duplicate=structuredClone(records[0]);duplicate.id+='/other';duplicate.measurement.actualDryDose.grams+=1
    localStorage.setItem(key,JSON.stringify([...records,duplicate]))
  })
  const changed=await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))
  await water.getByRole('button',{name:/^Вода чашки:/}).click()
  await expect(water.getByRole('alert')).toContainText('Замеры дозы изменились')
  expect(await raw(page)).toEqual({...before,'brewmate.extraction-records.v1':changed})
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(changed)
  await water.getByRole('button',{name:'Отмена',exact:true}).click()
  await create.click();await expect(dose).toContainText('разные фактические дозы')
  await expect(dose.getByRole('button',{name:/^Фактическая доза:/})).toHaveCount(0)
  await dose.getByRole('button',{name:/^Доза по плану:/}).click()
  await water.getByRole('button',{name:/^Вода чашки:/}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await raw(page);const recipes=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(recipes[0].doseG).toBe(plan.doseG);expect(recipes[0].waterPlan).toEqual(actual)
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(changed)
  expect(savedRecords).not.toBe(changed)
})
