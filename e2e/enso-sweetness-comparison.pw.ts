import {readFile,writeFile} from 'node:fs/promises'
import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const otherWater={name:'Профиль B',gh:120,alkalinity:70,tds:200}
const lot={id:'sweetness-qa-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'sweetness-qa-plan',title:'V60 · сладость',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const verdict=(page:Page)=>panel(page).getByRole('group',{name:/сладост.*исходной чашк/i})
const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)])))
const flowLabel='Слив: равномерно · изменить'
type Scenario='matched'|'changed water'|'unrelated'|'changed goal'|'ambiguous setting'|'missing water tds'
async function chooseGoal(page:Page,goal:string){
  if(await button(page,'Да').isVisible())await button(page,'Да').click()
  else if(!await button(page,goal).isVisible()&&await button(page,'Доработать').isVisible())await button(page,'Доработать').click()
  if(!await button(page,goal).isVisible())await panel(page).locator('.guided-goal-choice > summary').click()
  await button(page,goal).click()
  if(await button(page,'Равномерно').isVisible())await button(page,'Равномерно').click()
  await expect(button(page,flowLabel)).toBeVisible()
}
async function brew(page:Page,waterId:'profile:a'|'profile:b'){
  await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption(waterId)
  await page.clock.fastForward(1000)
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.clock.fastForward(180000);await expect(page.getByRole('timer')).toHaveText('3:00')
  await page.getByRole('button',{name:/Записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
}
async function pair(page:Page,scenario:Scenario,width:number){
  const activeWater=scenario==='missing water tds'?{name:water.name,gh:water.gh,alkalinity:water.alkalinity}:water
  const activePlan=scenario==='ambiguous setting'?{...plan,grind:{...plan.grind!,setting:'примерно 24 клика'}}:{...plan,waterPlan:activeWater}
  const unrelated={...activePlan,id:'sweetness-unrelated',title:'V60 · отдельная чашка',tempC:94}
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water,otherWater,unrelated,scenario})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...otherWater,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify(scenario==='unrelated'?[plan,unrelated]:[plan]))
  },{plan:activePlan,lot,water:activeWater,otherWater,unrelated,scenario})
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  await brew(page,'profile:a');await chooseGoal(page,'Больше сладости')
  const sBefore=await snapshot(page),[s]=JSON.parse(sBefore['brewmate.logs.v1']!) as BrewLog[]
  if(scenario==='unrelated'){
    await page.goto('/#/recipes');await page.getByText(unrelated.title,{exact:true}).click()
  }else{
    await panel(page).locator('details.taste-manual > summary').click()
    await panel(page).getByLabel('Что изменить').selectOption('tempC')
    await panel(page).getByLabel('Новая температура воды, °C').fill('94')
    await button(page,'Создать пробу с новой температурой').click()
  }
  await brew(page,scenario==='changed water'?'profile:b':'profile:a')
  let before=await snapshot(page);const [c,oldS]=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
  const recipes=JSON.parse(before['brewmate.recipes.v1']!) as Recipe[]
  expect(recipes).toHaveLength(2);expect(JSON.stringify(oldS)).toBe(JSON.stringify(s))
  expect(recipes.find(r=>r.id===s.recipeId)).toEqual(JSON.parse(sBefore['brewmate.recipes.v1']!).find((r:Recipe)=>r.id===s.recipeId))
  expect(c.id).not.toBe(s.id);expect(c.recipeId).not.toBe(s.recipeId)
  expect(c.startedAt-s.createdAt).toBe(1000);expect(c.createdAt).toBeGreaterThan(s.createdAt)
  expect([s.tempC,c.tempC,s.durationS,c.durationS]).toEqual([93,94,180,180])
  for(const row of [s,c])expect(row).toMatchObject({beanId:lot.id,beanRoastDate:lot.roastDate,doseG:15,waterG:250,grind:activePlan.grind,steps:plan.steps,waterPlan:activeWater,provenance:{fields:{durationS:{kind:'timer',clock:'app_wall_clock'}}}})
  expect(s.waterSnapshot).toEqual(activeWater);expect(c.waterSnapshot).toEqual(scenario==='changed water'?otherWater:activeWater)
  const link='brewmate.trial-source.v1.'+c.recipeId
  expect(before[link]).toBe(scenario==='unrelated'?undefined:JSON.stringify([s.id,s.createdAt]))
  expect(before['brewmate.extraction-records.v1']).toBeUndefined()
  expect(Object.keys(before).filter(k=>k.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  // Current child's liked aroma is chosen while its real disclosure is
  // available, BEFORE selecting the improvement goal opens linked review.
  // This is a transient preference, not a report of preserved aroma.
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  if(!study){
    await button(page,'Доработать').click()
    const selected=await snapshot(page);expect(selected).toEqual({...before,['brewmate.decision.v1.'+JSON.stringify([c.id,c.createdAt])]:'Доработать'});before=selected
  }
  if(scenario==='matched'){
    if(study)await button(page,'Да').click()
    const likedSummary=panel(page).locator('details.taste-liked > summary')
    await expect(likedSummary).toBeVisible()
    const aroma=panel(page).getByRole('group',{name:'Что понравилось'}).getByRole('button',{name:'Аромат',exact:true})
    if(!await aroma.isVisible())await likedSummary.click()
    await expect(aroma).toBeVisible()
    await aroma.click()
    await expect(aroma).toHaveAttribute('aria-pressed','true')
  }
  await chooseGoal(page,scenario==='changed goal'?'Меньше крепости':'Больше сладости')
  expect(await snapshot(page)).toEqual(before)
  return {s,c,before,study,sourceFlow:'explicit user choice in current UI; not persisted',currentFlow:flowLabel,currentLiked:scenario==='matched'?'Aroma (transient current preference)':null}
}
async function noNewPlan(page:Page){
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  await expect(button(page,'Попробовать этот вариант')).toHaveCount(0)
  await expect(panel(page).getByRole('button',{name:/^Продолжить пробу ·|Попробовать.*°C|вернуться к исходному плану.*°C|повторить удачный план.*°C/i})).toHaveCount(0)
  await expect(panel(page).locator('details.taste-manual > summary')).toBeVisible()
}
// Proposed test-only contract, not implementation: fresh explicit goal and
// conditions attestation. Source's intent is not claimed to be durable.
for(const width of [320,390])test('sweetness distinct linked review, decline/skip/unknown and reopen · '+width,async({page},info)=>{
  test.setTimeout(60_000)
  const evidence=await pair(page,'matched',width),{before}=evidence
  await noNewPlan(page);await expect(verdict(page)).toHaveCount(0)
  await writeFile(info.outputPath('sweetness-before-answer.json'),JSON.stringify({...evidence,decisionText:await panel(page).innerText()},null,2))
  await page.screenshot({path:info.outputPath('sweetness-before-answer.png'),fullPage:true})
  await expect(button(page,'Подтверждаю условия')).toBeVisible({timeout:3000})
  await expect(button(page,'Не могу подтвердить условия')).toBeVisible()
  await button(page,'Не могу подтвердить условия').click();await expect(verdict(page)).toHaveCount(0)
  await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
  await button(page,'Подтверждаю условия').click()
  await expect(verdict(page)).toBeVisible();await expect(panel(page).getByRole('group',{name:/горечь|сухость.*исходной чашк/i})).toHaveCount(0)
  for(const answer of ['Больше','Так же','Меньше','Не знаю']){
    const b=verdict(page).getByRole('button',{name:answer,exact:true});await b.click()
    await expect(b).toHaveAttribute('aria-pressed','true');await expect(verdict(page).getByRole('button',{pressed:true})).toHaveCount(1)
    // The linked review may unmount the initial preference disclosure.
    // If still mounted, verify the explicitly selected current-session preference in either mode; this is not durable aroma history.
    const aroma=panel(page).getByRole('button',{name:'Аромат',exact:true,includeHidden:true})
    if(await aroma.count())await expect(aroma).toHaveAttribute('aria-pressed','true')
    // A sweetness comparison cannot report aroma as preserved, unchanged,
    // or a saved liked attribute of the source; we recorded no such result.
    await expect(panel(page)).not.toContainText(/аромат[^.\n]{0,40}(сохранил|сохран[её]н|остал(?!ьн)|не изменил|на месте)(?![а-я]*\s+ли)|(сохранил|остался)(?![а-я]*\s+ли)[^.\n]{0,40}аромат/i,{useInnerText:true})
    await expect(panel(page)).not.toContainText(/(?:исходн|перв)[а-я]* чашк[а-я]*[^.\n]{0,60}(?:понравил|выбран|отметил)[^.\n]{0,50}аромат/i,{useInnerText:true})
    await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
  }
  await button(page,'Не сравнивать сейчас').click();await expect(verdict(page)).toHaveCount(0)
  await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
  await button(page,'Сравнить снова').click();await expect(verdict(page)).toHaveCount(0)
  await button(page,'Подтверждаю условия').click();await expect(verdict(page)).toBeVisible()
  await expect(verdict(page).getByRole('button',{pressed:true})).toHaveCount(0)
  const aromaAfterSkip=panel(page).getByRole('button',{name:'Аромат',exact:true,includeHidden:true})
  if(await aromaAfterSkip.count())await expect(aromaAfterSkip).toHaveAttribute('aria-pressed','true') // same screen/session only
  await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
})
for(const scenario of ['changed water','unrelated','changed goal'] as const)test('no sweetness comparison for '+scenario,async({page})=>{
  const {before}=await pair(page,scenario,390)
  await expect(verdict(page)).toHaveCount(0)
  // These controls do not have a supported independent temperature outcome
  // review (other goal is strength); even a bare comparison attestation is wrong.
  await expect(button(page,'Подтверждаю условия')).toHaveCount(0)
  await expect(button(page,'Не могу подтвердить условия')).toHaveCount(0)
  expect(await snapshot(page)).toEqual(before)
})

// Unique #538 coverage: a full reload, not just the in-panel reset, must
// discard both a refusal and a transient answer. Preserve keyboard focus on
// the existing verdict heading as the confirmation replaces its own button.
test('sweetness full reload requires fresh attestation and result · 390',async({page},info)=>{
  const {before}=await pair(page,'matched',390)
  const reopen=async()=>{
    await page.reload();await expect(panel(page)).toBeVisible()
    await chooseGoal(page,'Больше сладости')
    await expect(button(page,'Подтверждаю условия')).toBeVisible()
    await expect(button(page,'Не могу подтвердить условия')).toHaveAttribute('aria-pressed','false')
    await expect(verdict(page)).toHaveCount(0)
    await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
  }
  await button(page,'Не могу подтвердить условия').click()
  await expect(button(page,'Не могу подтвердить условия')).toHaveAttribute('aria-pressed','true')
  await reopen()
  await button(page,'Подтверждаю условия').click()
  await expect(panel(page).getByRole('heading',{name:'Сладость по сравнению с исходной чашкой'})).toBeFocused()
  await verdict(page).getByRole('button',{name:'Больше',exact:true}).click()
  await expect(verdict(page).getByRole('button',{name:'Больше',exact:true})).toHaveAttribute('aria-pressed','true')
  expect(await snapshot(page)).toEqual(before)
  await reopen()
  await button(page,'Подтверждаю условия').click()
  await expect(verdict(page).getByRole('button',{pressed:true})).toHaveCount(0)
  await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
  await page.screenshot({path:info.outputPath('sweetness-reloaded-fresh-verdict.png'),fullPage:true})
})

// A revised firsthand observation invalidates a previously confirmed review.
test('sweetness changed flow withdraws comparative verdict · 390',async({page},info)=>{
  const {before}=await pair(page,'matched',390)
  await button(page,'Подтверждаю условия').click()
  await verdict(page).getByRole('button',{name:'Больше',exact:true}).click()
  await expect(verdict(page).getByRole('button',{pressed:true})).toHaveCount(1)
  await button(page,flowLabel).click()
  await button(page,'Быстрее').click()
  await expect(button(page,'Слив: быстрее · изменить')).toBeVisible()
  await expect(button(page,'Подтверждаю условия')).toHaveCount(0)
  await expect(verdict(page)).toHaveCount(0)
  await noNewPlan(page);expect(await snapshot(page)).toEqual(before)
  await page.screenshot({path:info.outputPath('sweetness-flow-changed.png'),fullPage:true})
})

// Durable V60 sweetness must be explicitly saved, never inferred from a liked aroma.
test('sweetness V6 explicit durable outcome survives reload',async({page},info)=>{
  const {before,c,s}=await pair(page,'matched',390)
  for(const row of [s,c])expect(row.provenance?.fields?.waterSnapshot).toEqual({kind:'user_selected',context:'brew_context',capturedAtMs:row.createdAt})
  await button(page,'Подтверждаю условия').click()
  await verdict(page).getByRole('button',{name:'Больше',exact:true}).click()
  expect(await snapshot(page)).toEqual(before)
  await page.screenshot({path:info.outputPath('sweetness-durable-before-save.png'),fullPage:true})
  await button(page,'Сохранить результат').click({timeout:3000})
  await expect(panel(page)).toContainText('Результат сохранён')
  const after=await snapshot(page),keys=Object.keys(after).filter(k=>k.startsWith('brewmate.temperature-outcome.v6.'))
  expect(keys).toHaveLength(1)
  expect(JSON.parse(JSON.parse(after[keys[0]]!).recordRaw)).toMatchObject({version:6,result:'better',pair:{method:'v60',axis:'tempC',goal:'low-sweetness'},answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true,flow:'normal'}})
  expect(after).toEqual({...before,[keys[0]]:after[keys[0]]})
  await page.reload();await expect(page).toHaveURL(new RegExp('#/journal/'+c.id+'$'))
  await expect(panel(page)).toContainText('Сладость стала больше')
  expect(await snapshot(page)).toEqual(after)
})

const sweetnessHistory=(page:Page)=>panel(page).getByRole('region',{name:'Сохранённый результат сравнения сладости V60'})
async function confirmSweetness(page:Page,answer='Больше'){
 await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:answer,exact:true}).click()
}
test('sweetness V6 skip intact and explicitly chosen unknown stored',async({page})=>{
 const {before}=await pair(page,'matched',390);await confirmSweetness(page,'Не знаю')
 await button(page,'Не сравнивать сейчас').click();expect(await snapshot(page)).toEqual(before)
 await button(page,'Сравнить снова').click();await confirmSweetness(page,'Не знаю');expect(await snapshot(page)).toEqual(before)
 await button(page,'Сохранить результат').click();await expect(sweetnessHistory(page)).toContainText('Сладость не удалось сравнить')
 const after=await snapshot(page),[key]=Object.keys(after).filter(k=>k.startsWith('brewmate.temperature-outcome.v6.'))
 expect(JSON.parse(JSON.parse(after[key]!).recordRaw).result).toBe('unknown');expect(after).toEqual({...before,[key]:after[key]})
})
test('sweetness V6 ambiguous grinder stays transient',async({page})=>{
 const {before}=await pair(page,'ambiguous setting',390);await confirmSweetness(page)
 await expect(panel(page)).toContainText('Оценка временная, не записана.');await expect(button(page,'Сохранить результат')).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
})
test('sweetness V6 real other-tab link removal withdraws save',async({page,context})=>{
 const {before,c}=await pair(page,'matched',390);await confirmSweetness(page);await expect(button(page,'Сохранить результат')).toBeVisible()
 const other=await context.newPage();try{
  await other.goto('/#/recipes');await expect(other.getByText(plan.title,{exact:true})).toBeVisible()
  await other.evaluate(key=>localStorage.removeItem(key),'brewmate.trial-source.v1.'+c.recipeId)
  await expect(verdict(page)).toHaveCount(0);await expect(button(page,'Сохранить результат')).toHaveCount(0)
  const expected={...before};delete expected['brewmate.trial-source.v1.'+c.recipeId];expect(await snapshot(page)).toEqual(expected)
 }finally{await other.close()}
})
test('sweetness V6 genuine Journal repeat reaffirms before helpful 94 degree plan',async({page})=>{
 const {s,c,study}=await pair(page,'matched',390);await confirmSweetness(page);await button(page,'Сохранить результат').click();await expect(sweetnessHistory(page)).toContainText('Сладость стала больше')
 const prior=await snapshot(page),[key]=Object.keys(prior).filter(k=>k.startsWith('brewmate.temperature-outcome.v6.'))
 await page.goto('/#/journal');await page.clock.fastForward(1000)
 await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
 const comparison=page.getByRole('region',{name:'Сравнение чашек'})
 await comparison.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(c.id)
 await comparison.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(s.id)
 const compared=await snapshot(page)
 expect(JSON.parse(compared['brewmate.comparison.v1']!)).toEqual({version:1,firstId:c.id,secondId:s.id,firstRecordId:'',secondRecordId:''})
 expect(compared).toEqual({...prior,'brewmate.comparison.v1':compared['brewmate.comparison.v1']})
 await comparison.getByRole('button',{name:'Повторить план Б',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
 if(await dialog.isVisible())await dialog.getByRole('button',{name:/^План:/}).click()
 await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
 const copied=await snapshot(page),r=(JSON.parse(copied['brewmate.recipes.v1']!) as Recipe[])[0]
 expect(copied['brewmate.trial-source.v1.'+r.id]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
 expect([r.method,r.beanId,r.beanRoastDate,r.doseG,r.waterG,r.tempC]).toEqual([s.method,s.beanId,s.beanRoastDate,s.doseG,s.waterG,s.tempC]);expect(r.steps).toEqual(s.steps);expect(r.grind).toEqual(s.grind);expect(r.waterPlan).toEqual(s.waterPlan)
 expect(copied).toEqual({...compared,'brewmate.recipes.v1':copied['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+r.id]:copied['brewmate.trial-source.v1.'+r.id]})
 await brew(page,'profile:a')
 const before=await snapshot(page),n=(JSON.parse(before['brewmate.logs.v1']!) as BrewLog[])[0];expect(before[key]).toBe(prior[key])
 if(!study)await button(page,'Доработать').click()
 const baseline=study?before:{...before,['brewmate.decision.v1.'+JSON.stringify([n.id,n.createdAt])]:'Доработать'}
 expect(await snapshot(page)).toEqual(baseline)
 await chooseGoal(page,'Больше сладости')
 const memory=panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба сладости V60'})
 await expect(memory).toContainText('Сладость стала больше');expect(await snapshot(page)).toEqual(baseline)
 await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click();expect(await snapshot(page)).toEqual(baseline)
 await memory.getByRole('button',{name:'Попробовать 94 °C',exact:true}).click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
 const after=await snapshot(page),next=(JSON.parse(after['brewmate.recipes.v1']!) as Recipe[])[0]
 expect([next.doseG,next.waterG,next.tempC]).toEqual([15,250,94]);expect(next.steps).toEqual(plan.steps);expect(next.grind).toEqual(plan.grind)
 expect(after).toEqual({...baseline,'brewmate.recipes.v1':after['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+next.id]:JSON.stringify([n.id,n.createdAt])})
 await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveValue('')
})

test('sweetness V6 actual backup restore preserves exact verified bytes',async({page,browser,baseURL},info)=>{
 const {before,c}=await pair(page,'matched',390);await confirmSweetness(page,'Меньше');await button(page,'Сохранить результат').click();await expect(sweetnessHistory(page)).toContainText('Сладость стала меньше')
 const after=await snapshot(page),[key]=Object.keys(after).filter(k=>k.startsWith('brewmate.temperature-outcome.v6.')),stored=after[key]
 expect(JSON.parse(JSON.parse(stored!).recordRaw).result).toBe('worse');expect(after).toEqual({...before,[key]:stored})
 await page.goto('/#/settings');const task=page.waitForEvent('download');await page.getByRole('region',{name:'Резервная копия'}).getByRole('button',{name:'Скачать копию',exact:true}).click()
 const path=info.outputPath('sweetness-v6-backup.json');await(await task).saveAs(path);expect(JSON.parse(await readFile(path,'utf8')).data.temperatureOutcomes.active).toContainEqual({key,raw:stored})
 const clean=await browser.newContext({baseURL,viewport:{width:390,height:844}})
 try{
  const dest=await clean.newPage();await dest.goto('/#/settings');const notice=dest.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await dest.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles(path)
  await expect.poll(async()=> (await snapshot(dest))[key]).toBe(stored)
  await dest.goto('/#/journal/'+c.id);await expect(sweetnessHistory(dest)).toContainText('Сладость стала меньше');expect((await snapshot(dest))[key]).toBe(stored)
 }finally{await clean.close()}
})

test('sweetness V6 water selection at timer start distinct from plan and later profile edit',async({page,context})=>{
 await page.setViewportSize({width:390,height:844})
 await page.addInitScript(({plan,lot,water,otherWater})=>{
  if(localStorage.getItem('brewmate.recipes.v1'))return
  localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]));localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...otherWater,id:'b'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}));localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
 },{plan,lot,water,otherWater})
 await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click();await page.getByText(plan.title,{exact:true}).click()
 await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
 await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:b');await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click()
 const other=await context.newPage();try{
  await other.goto('/#/recipes');await expect(other.getByText(plan.title,{exact:true})).toBeVisible()
  await other.evaluate(({water,otherWater})=>localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...otherWater,gh:150,id:'b'}])),{water,otherWater})
  await page.clock.fastForward(180000);await expect(page.getByRole('timer')).toHaveText('3:00');await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const raw=await snapshot(page),[row]=JSON.parse(raw['brewmate.logs.v1']!) as BrewLog[]
  expect(row.waterPlan).toEqual(water);expect(row.waterSnapshot).toEqual(otherWater);expect(row.provenance?.fields?.waterSnapshot).toEqual({kind:'user_selected',context:'brew_context',capturedAtMs:row.createdAt})
  expect(JSON.parse(raw['brewmate.water-profiles.v1']!)[1].gh).toBe(150)
 }finally{await other.close()}
})

for(const width of [320,390])test('sweetness names missing actual water TDS without weakening comparison · '+width,async({page})=>{
 const {before,s,c}=await pair(page,'missing water tds',width)
 expect(s.waterSnapshot?.tds).toBeUndefined();expect(c.waterSnapshot?.tds).toBeUndefined()
 await expect(panel(page).getByText(/В фактическом профиле воды обеих чашек не указан TDS/)).toBeVisible()
 await expect(button(page,'Подтверждаю условия')).toHaveCount(0)
 await expect(verdict(page)).toHaveCount(0)
 await expect(panel(page).locator('.guided-values')).toHaveCount(0)
 expect(await snapshot(page)).toEqual(before)
})

test('legacy water snapshot is not named as an actual missing TDS measurement',async({page})=>{
 await pair(page,'missing water tds',390)
 await page.evaluate(()=>{
  const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!) as BrewLog[]
  for(const row of rows)delete row.provenance
  localStorage.setItem(key,JSON.stringify(rows))
 })
 await page.reload();await chooseGoal(page,'Больше сладости')
 await expect(panel(page).getByText(/В фактическом профиле воды .* не указан TDS/)).toHaveCount(0)
 await expect(button(page,'Подтверждаю условия')).toHaveCount(0)
 await expect(verdict(page)).toHaveCount(0)
})
