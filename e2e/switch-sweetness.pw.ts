import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
const other={name:'Другой профиль',gh:70,alkalinity:35,tds:130}
const lot={id:'switch-sweetness-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'switch-sweetness-plan',title:'Switch · сравнение сладости',method:'hario-switch',doseG:23,waterG:383,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],createdAt:1}
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const raw=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
for(const mode of ['same','water','goal','context','stale','source-goal'])test('Switch sweetness · '+mode,async({page})=>{
  await page.setViewportSize({width:390,height:844})
  await page.addInitScript(({plan,lot,water,other})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...other,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan,lot,water,other})
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  async function brew(second:boolean){
    const picker=page.getByRole('combobox',{name:/Вода для этой чашки/});await expect(picker).toHaveValue('')
    await picker.selectOption(second&&mode==='water'?'profile:b':'profile:a')
    await page.clock.fastForward(1000)
    await page.getByRole('button',{name:'Старт',exact:true}).click()
    await page.clock.fastForward(121000)
    await expect(page.locator('.steps [aria-current="step"]')).toContainText('Клапан: открой вручную')
    await page.clock.fastForward(59000)
    await expect(page.getByRole('timer')).toHaveText('3:00')
    const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true})
    if(await finish.isVisible())await finish.click()
    await page.getByRole('button',{name:/Записать в журнал/}).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    if(second&&mode==='context'){
      await page.evaluate(()=>localStorage.removeItem('brewmate.grinder.v1'))
      await page.reload()
      await expect(panel(page)).toBeVisible()
    }
    await button(page,await button(page,'Да').isVisible()?'Да':'Доработать').click()
    if(second){
      const aroma=button(page,'Аромат')
      if(!await aroma.isVisible())await panel(page).locator('details.taste-liked > summary').click()
      await aroma.click()
      await expect(aroma).toHaveAttribute('aria-pressed','true')
    }
    const goal=button(page,(second&&mode==='goal'||!second&&mode==='source-goal')?'Меньше крепости':'Больше сладости')
    if(!await goal.isVisible())await panel(page).locator('.guided-goal-choice > summary').click()
    await goal.click()
  }
  await brew(false)
  await panel(page).locator('details.taste-manual > summary').click()
  await panel(page).getByLabel('Что изменить').selectOption('grind')
  await page.getByLabel('Новая настройка помола').fill('25 кликов')
  await button(page,'Создать пробу с новым помолом').click()
  await brew(true)
  const before=await raw(page),[c,s]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  for(const row of [s,c])expect(row).toMatchObject({method:plan.method,doseG:23,waterG:383,tempC:93,steps:plan.steps,beanId:lot.id,grind:{grinder}})
  expect([s.grind?.setting,c.grind?.setting]).toEqual(['24 клика','25 кликов'])
  expect(s.waterSnapshot).toEqual(water)
  expect(c.waterSnapshot).toEqual(mode==='water'?other:water)
  expect(before['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
  const yes=button(page,'Да, цель была той же')
  const verdict=panel(page).getByRole('group',{name:'Сладость по сравнению с исходной чашкой'})
  if(mode!=='same'&&mode!=='stale'){
    await expect(yes).toHaveCount(0)
    await expect(verdict).toHaveCount(0)
    expect(await raw(page)).toEqual(before)
    return
  }
  await expect(yes).toBeVisible()
  await yes.click()
  await button(page,'Подтверждаю условия').click()
  if(mode==='stale'){
    await expect(verdict).toBeVisible()
    const tab=await page.context().newPage()
    await tab.goto('/#/recipes')
    await tab.evaluate(()=>localStorage.removeItem('brewmate.grinder.v1'))
    await expect(verdict).toHaveCount(0)
    await expect(panel(page)).toContainText('Не могу подтвердить сопоставимость чашек')
    const expected={...before}
    delete expected['brewmate.grinder.v1']
    expect(await raw(page)).toEqual(expected)
    await tab.close()
    return
  }
  await verdict.getByRole('button',{name:'Больше',exact:true}).click()
  const aroma=panel(page).getByRole('group',{name:'Аромат по сравнению с исходной чашкой'})
  await aroma.getByRole('button',{name:'Не знаю',exact:true}).click()
  await expect(panel(page)).toContainText('Сохранение аромата не подтверждено')
  await verdict.getByRole('button',{name:'Не знаю',exact:true}).click()
  await expect(panel(page)).toContainText('Сравнение сладости неясно')
  await expect(button(page,'Сохранить результат')).toHaveCount(0)
  await button(page,'Не сравнивать сейчас').click()
  await expect(verdict).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
