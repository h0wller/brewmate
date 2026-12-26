import { expect, test, type Page } from '@playwright/test'
import { decisionKey, sourceKey } from '../src/brewlog/cupDecision'
import type { BrewLog, Recipe } from '../src/types'
const v60: BrewLog = {id:'in-cup-v60',title:'Исходная V60',method:'v60',doseG:20,waterG:300,tempC:93,
  steps:[{duration:30,pourTo:60},{duration:130,pourTo:300}],startedAt:1700000000000,createdAt:1700000000200,durationS:160}
const sw: BrewLog = {...v60,id:'in-cup-switch',title:'Исходная Switch',method:'hario-switch',doseG:23,waterG:383,
  steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}]}
const section = (page: Page) => page.getByRole('region',{name:'Быстрая оценка'})
const goals = (page: Page) => section(page).getByRole('group',{name:'Что хочется улучшить'})
async function openGoalChoice(page: Page) {
  if (!(await goals(page).isVisible())) {
    await section(page).locator('.guided-goal-choice > summary').click()
    await expect(goals(page)).toBeVisible()
  }
}
const now = (page:Page) => section(page).getByText('Проверить прямо сейчас · если чашка ещё есть',{exact:true})
const intensity = (page:Page) => section(page).getByRole('button',{name:'Вся чашка слишком интенсивная',exact:true})
const instructions = (page:Page) => section(page).getByText(/100 г готового напитка.*5 г той же воды/)
const raw = (page:Page,log:BrewLog) => page.evaluate(key=>({
  log:localStorage.getItem('brewmate.logs.v1'),
  recipes:localStorage.getItem('brewmate.recipes.v1'),
  measurements:localStorage.getItem('brewmate.extraction-records.v1'),
  decision:localStorage.getItem(key),
  links:Object.keys(localStorage).filter(key=>key.startsWith('brewmate.trial-source.')).sort(),
}),decisionKey(log))
async function open(page:Page,context:import('@playwright/test').BrowserContext,baseURL:string,log:BrewLog,width:number) {
 const forbidden:string[]=[]
 await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==new URL(baseURL).origin||url.pathname.startsWith('/api/')){forbidden.push(url.href);return route.abort()}return route.continue()})
 await context.addInitScript(log=>{
   if(localStorage.getItem('brewmate.logs.v1'))return
   localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
   localStorage.setItem('brewmate.recipes.v1','[]')
   localStorage.setItem('brewmate.extraction-records.v1',JSON.stringify([{version:1,id:'preserve-tds-record',logId:log.id,cupAnchor:{createdAt:log.createdAt,startedAt:log.startedAt},measurement:{version:1,readings:[{source:'manual',instrument:'difluid-r2',tdsPercent:1.5,recordedAtMs:log.createdAt}],selectedReadingIndex:0}}]))
 },log)
 await page.setViewportSize({width,height:width===320?568:844})
 await page.goto('/#/journal/'+log.id)
 await expect(section(page)).toBeVisible()
 const notice=page.getByRole('button',{name:'Понятно',exact:true})
 if(await notice.isVisible()) await notice.click()
 await section(page).getByRole('button',{name:'Да',exact:true}).click()
 return forbidden
}
for (const width of [320,390]) for (const log of [v60,sw]) test(`in-cup explicit intensity ${log.method} ${width}`, async({page,context,baseURL},info)=>{
 const forbidden=await open(page,context,baseURL!,log,width)
 const before=await raw(page,log)
 await expect(now(page)).toHaveCount(0)
 await goals(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
 const next=section(page).getByRole('button',{name:'Попробовать этот вариант',exact:true})
 if(log.method==='v60') await expect(next).toBeVisible()
 else { await expect(next).toBeVisible();await expect(section(page)).toContainText('вода 383 г');await expect(section(page)).not.toContainText('402 г') }
 await expect(now(page)).toBeVisible()
 await expect(instructions(page)).toBeHidden()
 await now(page).press('Enter')
 await expect(instructions(page)).toBeVisible()
 await expect(instructions(page)).toContainText('похожей температуре')
 expect(await raw(page,log)).toEqual(before)
 expect(page.url()).toContain('/journal/'+log.id)
 await expect(page.getByRole('timer')).toHaveCount(0)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
 await now(page).scrollIntoViewIfNeeded()
 await page.screenshot({path:info.outputPath('in-cup-open.png')})
 await now(page).click()
 await expect(instructions(page)).toBeHidden()
 expect(await raw(page,log)).toEqual(before)
 await openGoalChoice(page)
 await section(page).getByRole('button',{name:'Нет',exact:true}).click()
 await expect(now(page)).toHaveCount(0)
 expect(await raw(page,log)).toEqual(before)
 await section(page).getByRole('button',{name:'Да',exact:true}).click()
 await goals(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
 await expect(instructions(page)).toBeHidden()
 if(log.method==='v60'){
   await next.click()
   await expect(page).toHaveURL(/#\/brew\//)
   const [recipe]=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
   expect(recipe).toMatchObject({method:'v60',doseG:19,waterG:300,tempC:93,steps:log.steps})
   expect(await page.evaluate(k=>localStorage.getItem(k),sourceKey(recipe.id))).toBe(JSON.stringify([log.id,log.createdAt]))
   const after=await raw(page,log)
   expect([after.log,after.measurements,after.decision]).toEqual([before.log,before.measurements,before.decision])
 }else expect(await raw(page,log)).toEqual(before)
 expect(forbidden).toEqual([])
})
for (const width of [320,390]) test(`in-cup clarification never infers intensity ${width}`,async({page,context,baseURL})=>{
 const forbidden=await open(page,context,baseURL!,v60,width)
 const before=await raw(page,v60)
 const choose=async(name:string)=>{await openGoalChoice(page);await goals(page).getByRole('button',{name,exact:true}).click()}
 await choose('Мягче кислотность')
 await expect(now(page)).toHaveCount(0)
 await expect(intensity(page)).toHaveCount(0)
 await section(page).getByRole('button',{name:'Мягкая',exact:true}).click()
 await expect(now(page)).toHaveCount(0)
 await expect(intensity(page)).toHaveCount(0)
 await choose('Мягче кислотность')
 await choose('Мягче кислотность')
 await section(page).getByRole('button',{name:'Резкая',exact:true}).click()
 await expect(intensity(page)).toBeVisible()
 await expect(now(page)).toHaveCount(0)
 await intensity(page).click()
 await now(page).click()
 await expect(instructions(page)).toBeVisible()
 await expect(instructions(page)).toContainText('кислотность')
 await intensity(page).click()
 await expect(now(page)).toHaveCount(0)
 expect(await raw(page,v60)).toEqual(before)
 for(const goal of ['Больше сладости','Меньше горечи']){
   await choose(goal)
   await expect(intensity(page)).toHaveAttribute('aria-pressed','false')
   await expect(now(page)).toHaveCount(0)
   await intensity(page).click()
   await now(page).click()
   await expect(instructions(page)).toBeVisible()
   expect(await raw(page,v60)).toEqual(before)
 }
 for(const goal of ['Меньше сухости','Плотнее тело']){
   await choose(goal)
   await expect(now(page)).toHaveCount(0)
   await expect(intensity(page)).toHaveCount(0)
 }
 expect(await raw(page,v60)).toEqual(before)
 expect(forbidden).toEqual([])
})
