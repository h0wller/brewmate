import {writeFile} from 'node:fs/promises'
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
type Scenario='matched'|'changed water'|'unrelated'|'changed goal'
async function chooseGoal(page:Page,goal:string){
  if(await button(page,'Да').isVisible())await button(page,'Да').click()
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
  const unrelated={...plan,id:'sweetness-unrelated',title:'V60 · отдельная чашка',tempC:94}
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water,otherWater,unrelated,scenario})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...otherWater,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify(scenario==='unrelated'?[plan,unrelated]:[plan]))
  },{plan,lot,water,otherWater,unrelated,scenario})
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
  const before=await snapshot(page),[c,oldS]=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
  const recipes=JSON.parse(before['brewmate.recipes.v1']!) as Recipe[]
  expect(recipes).toHaveLength(2);expect(JSON.stringify(oldS)).toBe(JSON.stringify(s))
  expect(recipes.find(r=>r.id===s.recipeId)).toEqual(JSON.parse(sBefore['brewmate.recipes.v1']!).find((r:Recipe)=>r.id===s.recipeId))
  expect(c.id).not.toBe(s.id);expect(c.recipeId).not.toBe(s.recipeId)
  expect(c.startedAt-s.createdAt).toBe(1000);expect(c.createdAt).toBeGreaterThan(s.createdAt)
  expect([s.tempC,c.tempC,s.durationS,c.durationS]).toEqual([93,94,180,180])
  for(const row of [s,c])expect(row).toMatchObject({beanId:lot.id,beanRoastDate:lot.roastDate,doseG:15,waterG:250,grind:plan.grind,steps:plan.steps,waterPlan:water,provenance:{fields:{durationS:{kind:'timer',clock:'app_wall_clock'}}}})
  expect(s.waterSnapshot).toEqual(water);expect(c.waterSnapshot).toEqual(scenario==='changed water'?otherWater:water)
  const link='brewmate.trial-source.v1.'+c.recipeId
  expect(before[link]).toBe(scenario==='unrelated'?undefined:JSON.stringify([s.id,s.createdAt]))
  expect(before['brewmate.extraction-records.v1']).toBeUndefined()
  expect(Object.keys(before).filter(k=>k.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  // Current child's liked aroma is chosen while its real disclosure is
  // available, BEFORE selecting the improvement goal opens linked review.
  // This is a transient preference, not a report of preserved aroma.
  if(scenario==='matched'){
    await button(page,'Да').click()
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
  return {s,c,before,sourceFlow:'explicit user choice in current UI; not persisted',currentFlow:flowLabel,currentLiked:scenario==='matched'?'Aroma (transient current preference)':null}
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
    // If still mounted, verify the current preference; never fake a click.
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
