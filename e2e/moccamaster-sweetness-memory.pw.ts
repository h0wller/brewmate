import { expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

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
for(const scenario of ['positive','negative','unknown','skip','changed water','changed goal'] as const)test('Moccamaster durable sweetness · '+scenario,async({page},info)=>{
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

  const answer=scenario==='unknown'?'Не знаю':scenario==='negative'?'Меньше':'Больше'
  const aromaAnswer=scenario==='negative'?'Стал слабее':scenario==='unknown'?'Не знаю':'Сохранился'
  await verdict.getByRole('button',{name:answer,exact:true}).click()
  await expect(aroma).toBeVisible()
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
  expect(saved).not.toEqual(before)
  await page.reload()
  await expect(historical).toContainText('Сладость: '+answer)
  await expect(historical).toContainText('Аромат: '+aromaAnswer)
  expect(await snapshot()).toEqual(saved)
})
