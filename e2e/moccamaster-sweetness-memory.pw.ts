import {readFile} from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'
import { createBrewLogProvenance } from '../src/brewlog/provenance'

const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const water = { name: 'Профиль A', gh: 60, alkalinity: 30, tds: 100 }
const changedWater = { name: 'Профиль B', gh: 70, alkalinity: 35, tds: 130 }
const lot = { id: 'mocca-strength-lot', name: 'Кения', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
const plan: Recipe = {
  id: 'mocca-strength-plan', title: 'Moccamaster · сравнение', method: 'moccamaster', doseG: 30, waterG: 500, tempC: 93,
  beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water, grind: { size: 'medium', grinder, setting: '24 клика' },
  steps: [{ duration: 300, pourTo: 500 }], createdAt: 1,
}
// A manual single-dose sweetness trial is a separate goal, not strength review.
for(const scenario of ['positive','negative','unknown','same','lost','skip','changed water','changed goal'] as const)test('Moccamaster durable sweetness · '+scenario,async({page,browser,baseURL},info)=>{
  const activePlan={...plan,tempC:0}
  const matched=scenario!=='changed water'&&scenario!=='changed goal'
  await page.setViewportSize({width:390,height:844})
  await page.addInitScript(({plan,lot,water,changedWater})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...changedWater,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan:activePlan,lot,water,changedWater})
  const panel=page.getByRole('region',{name:'Быстрая оценка'}),button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const snapshot=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  const freshGoal=async(goal:string,aroma=false)=>{
    if(await button('Да').isVisible())await button('Да').click()
    else if(await button('Доработать').isVisible())await button('Доработать').click()
    if(aroma){const summary=panel.locator('details.taste-liked > summary'),choice=panel.getByRole('button',{name:'Аромат',exact:true});if(!await choice.isVisible())await summary.click();await choice.click();await expect(choice).toHaveAttribute('aria-pressed','true')}
    if(!await button(goal).isVisible())await panel.locator('.guided-goal-choice > summary').click()
    await button(goal).click()
  }
  const brew=async(id:string)=>{
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption(id)
    await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(300000)
    await expect(page.getByRole('timer')).toHaveText('5:00')
    const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
    await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  }
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  await brew('profile:a');await freshGoal(scenario==='changed goal'?'Меньше крепости':'Больше сладости')
  const first=(JSON.parse((await snapshot())['brewmate.logs.v1']) as BrewLog[])[0]
  await panel.locator('details.taste-manual > summary').click();await panel.getByLabel('Новая доза кофе, г').fill('31');await button('Создать пробу с новой дозой').click()
  await brew(scenario==='changed water'?'profile:b':'profile:a');await freshGoal('Больше сладости',matched)
  const before=await snapshot(),[child,source]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect(source).toEqual(first);expect(child).toMatchObject({doseG:31,waterG:500,tempC:activePlan.tempC,grind:plan.grind,steps:plan.steps});expect(before['brewmate.trial-source.v1.'+child.recipeId]).toBe(JSON.stringify([source.id,source.createdAt]))
  expect(child.waterSnapshot).toEqual(scenario==='changed water'?changedWater:water)
  const verdict=panel.getByRole('group',{name:'Сладость по сравнению с исходной чашкой'}),aroma=panel.getByRole('group',{name:'Аромат по сравнению с исходной чашкой'})
  await expect(panel.locator('.guided-values')).toHaveCount(0)
  if(!matched){
    if(scenario==='changed goal'&&await button('Нет или не помню').isVisible()){await button('Нет или не помню').click();await expect(button('Сравнить снова')).toBeVisible()}
    await expect(button('Подтверждаю условия')).toHaveCount(0);await expect(verdict).toHaveCount(0);expect(await snapshot()).toEqual(before);return
  }
  await expect(button('Да, цель была той же')).toBeVisible();await expect(verdict).toHaveCount(0)
  await button('Да, цель была той же').click();await expect(panel).toContainText('30 → 31 г')
  await button('Подтверждаю условия').click();await expect(verdict).toBeVisible()

  const answer=scenario==='unknown'?'Не знаю':scenario==='negative'?'Меньше':scenario==='same'?'Так же':'Больше'
  const aromaAnswer=scenario==='negative'||scenario==='lost'?'Стал слабее':scenario==='unknown'?'Не знаю':'Сохранился'
  await verdict.getByRole('button',{name:answer,exact:true}).click()
  await expect(aroma).toBeVisible()
  await expect(button('Сохранить результат')).toHaveCount(0)
  await aroma.getByRole('button',{name:aromaAnswer,exact:true}).click()
  expect(await snapshot()).toEqual(before)
  await panel.screenshot({path:info.outputPath('before-save.png')})
  if(scenario==='skip'){
    await button('Не сравнивать сейчас').click()
    await expect(verdict).toHaveCount(0);await expect(aroma).toHaveCount(0)
    expect(await snapshot()).toEqual(before)
    await page.reload();expect(await snapshot()).toEqual(before)
    return
  }
  // Existing temporary comparison is insufficient for personal learning.
  // RED is specifically the absence of an explicit save after both answers.
  await expect(button('Сохранить результат')).toBeVisible()
  await button('Сохранить результат').click()
  const historical=panel.getByRole('region',{name:'Сохранённый результат сравнения сладости Moccamaster'})
  await expect(historical).toContainText('Сладость: '+answer)
  await expect(historical).toContainText('Аромат: '+aromaAnswer)
  const saved=await snapshot()
  for(const [key,value] of Object.entries(before))expect(saved[key]).toBe(value)
  const key=Object.keys(saved).find(k=>k.startsWith('brewmate.temperature-outcome.v8.'))!
  expect(saved).toEqual({...before,[key]:saved[key]})
  expect(JSON.parse(JSON.parse(saved[key]).recordRaw)).toMatchObject({version:8,result:scenario==='unknown'?'unknown':scenario==='negative'?'worse':scenario==='same'?'same':'better',aroma:scenario==='unknown'?'unknown':scenario==='negative'||scenario==='lost'?'lost':'preserved'})
  await page.reload()
  await expect(historical).toContainText('Сладость: '+answer)
  await expect(historical).toContainText('Аромат: '+aromaAnswer)
  expect(await snapshot()).toEqual(saved)
  await expect(button('Сохранить результат')).toHaveCount(0)
  if(scenario==='negative'){
    await page.goto('/#/settings')
    const region=page.getByRole('region',{name:'Резервная копия'})
    const download=page.waitForEvent('download')
    await region.getByRole('button',{name:'Скачать копию',exact:true}).click()
    const path=info.outputPath('moccamaster-v8.json');await(await download).saveAs(path)
    expect(JSON.parse(await readFile(path,'utf8')).data.temperatureOutcomes.active).toContainEqual({key,raw:saved[key]})
    const dest=await browser.newContext({baseURL,viewport:{width:320,height:740}})
    try{
      const p=await dest.newPage();await p.goto('/#/settings')
      const notice=p.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
      await p.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles(path)
      await expect.poll(()=>p.evaluate(k=>localStorage.getItem(k),key)).toBe(saved[key])
      await p.goto('/#/journal/'+child.id)
      await expect(p.getByRole('region',{name:'Сохранённый результат сравнения сладости Moccamaster'})).toContainText('Сладость: Меньше')
      await expect(p.getByRole('region',{name:'Сохранённый результат сравнения сладости Moccamaster'})).toContainText('Аромат: Стал слабее')
    }finally{await dest.close()}
    await page.goto('/#/journal/'+child.id)
  }
  await page.clock.fastForward(86400000)
  if(await page.locator('html').getAttribute('data-recipe-study')==='recipe32'){
    await page.goto('/#/journal/'+source.id)
    await page.clock.fastForward(1000)
    await button('Создать рецепт').click()
  }else{
    await page.goto('/#/journal')
    await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
    const comparison=page.getByRole('region',{name:'Сравнение чашек'})
    await comparison.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(child.id)
    await comparison.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(source.id)
    await comparison.getByRole('button',{name:'Повторить план Б'}).click()
  }
  const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
  if(await dialog.isVisible())await dialog.getByRole('button',{name:/^План:/}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  await brew('profile:a');await freshGoal('Больше сладости')
  const baseline=await snapshot(),[n,...older]=JSON.parse(baseline['brewmate.logs.v1']) as BrewLog[]
  expect(older).toEqual([child,source])
  expect(n).toMatchObject({doseG:30,tempC:0,waterG:500,grind:plan.grind})
  expect(baseline['brewmate.trial-source.v1.'+n.recipeId]).toBe(JSON.stringify([source.id,source.createdAt,'repeat']))
  const memory=panel.getByRole('region',{name:'Предыдущая сопоставимая проба Moccamaster'})
  if(scenario!=='positive'){
    await expect(panel).toContainText('Нет однозначного подтверждения')
    await expect(memory.getByRole('button',{name:'Да, сопоставимы'})).toHaveCount(0)
    expect(await snapshot()).toEqual(baseline);return
  }
  await expect(memory).toContainText(/сладост/i)
  await expect(memory.getByRole('button',{name:'Попробовать 31 г',exact:true})).toHaveCount(0)
  await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
  await expect(memory.getByRole('button',{name:'Попробовать 31 г',exact:true})).toBeVisible()
  expect(await snapshot()).toEqual(baseline)
  await memory.getByRole('button',{name:'Попробовать 31 г',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await snapshot(),[next,...prior]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
  expect(next).toMatchObject({doseG:31,tempC:0,waterG:500,grind:plan.grind,steps:plan.steps})
  expect(prior).toEqual(JSON.parse(baseline['brewmate.recipes.v1']))
  expect(after['brewmate.logs.v1']).toBe(baseline['brewmate.logs.v1'])
})

for(const width of [320,390])for(const scenario of ['two','one','none','other-anchor'] as const)
test(`H12 · Moccamaster sweetness and TDS ${scenario} · ${width}`,async({page})=>{
  const c40={id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const base={id:'H12',recipeId:'H12',title:'H12',method:'moccamaster' as const,
    createdAt:1760000000000,startedAt:1760000000000-330000,durationS:330,steps:[{duration:330,pourTo:600}],
    doseG:36,waterG:600,tempC:0,grind:{grinder:c40,setting:'23 клика'}}
  const cup={...base,provenance:createBrewLogProvenance(base,base.createdAt)}
  const reads=(scenario==='none'?[]:scenario==='one'?[1.18]:[1.18,1.48]).map((tdsPercent,n)=>({
    version:1,id:'reading-'+n,logId:cup.id,
    cupAnchor:{createdAt:cup.createdAt,startedAt:scenario==='other-anchor'&&n===1?cup.startedAt-1000:cup.startedAt},
    measurement:{version:1,selectedReadingIndex:0,readings:[{tdsPercent,recordedAtMs:cup.createdAt+1000+n,instrument:'other-refractometer',source:'manual'}]}
  }))
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({cup,c40,reads})=>{
    if(localStorage.getItem('brewmate.logs.v1'))return
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:c40,calibration:{}}))
    if(reads.length)localStorage.setItem('brewmate.extraction-records.v1',JSON.stringify(reads))
  },{cup,c40,reads})
  await page.goto('/#/journal/H12')
  const consent=page.getByRole('button',{name:'Понятно',exact:true});if(await consent.isVisible())await consent.click()
  const panel=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  if(study)await button('Да').click()
  else await button('Доработать').click()
  const before=await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  const liked=button('Крепость')
  if(!await liked.isVisible())await panel.locator('details.taste-liked > summary').click()
  await liked.click()
  const goal=button('Больше сладости')
  if(!await goal.isVisible())await panel.locator('.guided-goal-choice > summary').click()
  await goal.click()
  const conflict=panel.getByRole('group',{name:'Отдельные замеры TDS'})
  if(scenario==='two'){
    await expect(conflict).toBeVisible()
    await expect(conflict).toContainText('1,18%')
    await expect(conflict).toContainText('1,48%')
    await expect(conflict).toContainText('Не усредняю и не выбираю автоматически')
    await expect(conflict).toContainText('Повтори замер одного образца')
    await expect(conflict).not.toContainText('1,33%')
  }else await expect(conflict).toHaveCount(0)
  await expect(panel).toContainText('Проверить сладость при остывании')
  await expect(panel).toContainText('сохранилась ли крепость')
  await expect(panel.locator('.guided-values')).toHaveCount(0)
  await expect(button('Попробовать этот вариант')).toHaveCount(0)
  expect(await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))).toEqual(before)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0)
})
