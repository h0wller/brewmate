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
async function linkedPair(page:Page,mode:string){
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
  return {before,c,s,yes,verdict,brew}
}

for(const mode of ['same','water','goal','context','stale','source-goal'])test('Switch sweetness · '+mode,async({page})=>{
  const {before,yes,verdict}=await linkedPair(page,mode)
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
        await expect(button(page,'Сохранить результат')).toHaveCount(0)
  await aroma.getByRole('button',{name:'Не знаю',exact:true}).click()
  await expect(panel(page)).toContainText('Сохранение аромата не подтверждено')
  await verdict.getByRole('button',{name:'Не знаю',exact:true}).click()
  await expect(panel(page)).toContainText('Сравнение сладости неясно')
  await expect(button(page,'Сохранить результат')).toBeVisible()
  await button(page,'Не сравнивать сейчас').click()
  await expect(verdict).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})

for(const mode of ['unknown','skip','lost','water','goal','profile','positive']){
  test('Switch sweetness memory · '+mode,async({page})=>{
    const {before,c,s,yes,verdict,brew}=await linkedPair(page,mode)
    const save=button(page,'Сохранить результат')
    if(mode==='water'||mode==='goal'){
      await expect(yes).toHaveCount(0)
      await expect(verdict).toHaveCount(0)
    }else{
      await yes.click()
      await button(page,'Подтверждаю условия').click()
      if(mode==='skip')await button(page,'Не сравнивать сейчас').click()
      else if(mode==='unknown'){
        await verdict.getByRole('button',{name:'Не знаю',exact:true}).click()
        await panel(page).getByRole('group',{name:'Аромат по сравнению с исходной чашкой'}).getByRole('button',{name:'Не знаю',exact:true}).click()
      }
      else{
        await verdict.getByRole('button',{name:'Больше',exact:true}).click()
        const aroma=panel(page).getByRole('group',{name:'Аромат по сравнению с исходной чашкой'})
        await expect(button(page,'Сохранить результат')).toHaveCount(0)
        await aroma.getByRole('button',{name:mode==='lost'?'Стал слабее':'Сохранился',exact:true}).click()
        await expect(panel(page)).toContainText(mode==='lost'?'Аромат стал слабее':'аромат сохранился')
        if(mode==='profile'){
          const k='brewmate.grinder.v1'
          const changed=JSON.stringify({grinder:{...grinder,profileId:'22222222-2222-4222-8222-222222222222'},calibration:{}})
          const tab=await page.context().newPage()
          await tab.goto('/#/recipes')
          await tab.evaluate(([key,value])=>localStorage.setItem(key,value),[k,changed])
          await expect(verdict).toHaveCount(0)
          await expect(save).toHaveCount(0)
          expect(await raw(page)).toEqual({...before,[k]:changed})
          await tab.close()
          return
        }
      }
    }
    expect(await raw(page)).toEqual(before)
    if(mode==='skip'||mode==='water'||mode==='goal'){
      await expect(save).toHaveCount(0)
      return
    }

    // First missing user action. Do not assume a storage version or seed a verdict.
    await expect(save).toBeVisible()
    await save.click()
    await expect(panel(page)).toContainText('Результат сохранён')
    await page.reload()
    await checkHistory(page,mode==='unknown'?'Не знаю':'Больше',mode==='unknown'?'Не знаю':mode==='lost'?'Стал слабее':'Сохранился')
    const saved=await raw(page)
    for(const [key,value] of Object.entries(before))expect(saved[key]).toBe(value)
    expect(saved).not.toEqual(before)
    await page.clock.fastForward(86400000)
    if(await page.locator('html').getAttribute('data-recipe-study')==='recipe32'){
      await page.goto('/#/journal/'+s.id)
      await page.clock.fastForward(1000)
      await button(page,'Создать рецепт').click()
    }else{
      await page.goto('/#/journal')
      await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
      const comparison=page.getByRole('region',{name:'Сравнение чашек'})
      await comparison.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(c.id)
      await comparison.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(s.id)
      await comparison.getByRole('button',{name:'Повторить план Б'}).click()
    }
    const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
    if(await dialog.isVisible())await dialog.getByRole('button',{name:/^План:/}).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    await brew(false)
    const baseline=await raw(page)
    const [n,...older]=JSON.parse(baseline['brewmate.logs.v1']) as BrewLog[]
    expect(older).toEqual([c,s])
    expect(n).toMatchObject({beanId:lot.id,waterSnapshot:water,grind:s.grind,doseG:23,waterG:383,tempC:93,steps:plan.steps})
    expect(baseline['brewmate.trial-source.v1.'+n.recipeId]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
    const memory=panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба Switch'})
    if(mode!=='positive'){
      await expect(panel(page)).toContainText('Нет однозначного подтверждения')
      await expect(memory.getByRole('button',{name:/Попробовать .*клик/})).toHaveCount(0)
      await expect(memory.getByRole('button',{name:'Да, сопоставимы'})).toHaveCount(0)
      expect(await raw(page)).toEqual(baseline)
      return
    }
    await expect(memory).toContainText(/сладост/i)
    await expect(memory).toContainText(/аромат/i)
    const apply=memory.getByRole('button',{name:/^Попробовать .*клик/})
    await expect(apply).toHaveCount(0)
    await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
    await expect(apply).toHaveText('Попробовать 25 кликов')
    expect(await raw(page)).toEqual(baseline)
    await apply.click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    const after=await raw(page)
    const [next,...prior]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
    expect(next).toMatchObject({method:plan.method,beanId:lot.id,waterPlan:water,grind:c.grind,doseG:23,waterG:383,tempC:93,steps:plan.steps})
    expect(prior).toEqual(JSON.parse(baseline['brewmate.recipes.v1']))
    expect(after['brewmate.logs.v1']).toBe(baseline['brewmate.logs.v1'])
  })
}

test('Switch sweetness · negative V7 survives Settings transfer and retry',async({page,browser,baseURL},info)=>{
  const {before,c,yes,verdict}=await linkedPair(page,'same')
  await yes.click()
  await button(page,'Подтверждаю условия').click()
  await verdict.getByRole('button',{name:'Меньше',exact:true}).click()
  await panel(page).getByRole('group',{name:'Аромат по сравнению с исходной чашкой'}).getByRole('button',{name:'Сохранился',exact:true}).click()
  await button(page,'Сохранить результат').click()
  await expect(panel(page)).toContainText('Результат сохранён')
  const saved=await raw(page)
  const key=Object.keys(saved).find(k=>k.startsWith('brewmate.temperature-outcome.v7.'))!
  expect(JSON.parse(JSON.parse(saved[key]).recordRaw)).toMatchObject({result:'worse',aroma:'preserved'})
  expect(saved).toEqual({...before,[key]:saved[key]})
  await page.reload()
  await checkHistory(page,'Меньше','Сохранился')
  expect(await raw(page)).toEqual(saved)
  await page.goto('/#/settings')
  const task=page.waitForEvent('download')
  await page.getByRole('region',{name:'Резервная копия'}).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const path=info.outputPath('switch-v7.json')
  await(await task).saveAs(path)
  const clean=await browser.newContext({baseURL,viewport:{width:320,height:740}})
  try{
    const dest=await clean.newPage()
    await dest.goto('/#/settings')
    for(let i=0;i<2;i++){
      const notice=dest.getByRole('button',{name:'Понятно',exact:true})
      if(await notice.isVisible())await notice.click()
      await dest.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles(path)
      await expect(dest.getByText(/Импорт завершён/).first()).toBeVisible()
      await expect.poll(async()=> (await raw(dest))[key]).toBe(saved[key])
      await dest.reload()
      expect((await raw(dest))[key]).toBe(saved[key])
    }
    await dest.goto('/#/journal/'+c.id)
    await checkHistory(dest,'Меньше','Сохранился')
    expect((await raw(dest))[key]).toBe(saved[key])
  }finally{await clean.close()}
})

async function checkHistory(page:Page,result:string,aroma:string){
  const history=panel(page).getByRole('region',{name:'Сохранённый результат сравнения сладости Switch'})
  await expect(history).toContainText('Сладость: '+result)
  await expect(history).toContainText('Аромат: '+aroma)
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(button(page,'Сохранить результат')).toHaveCount(0)
}

test('Switch sweetness · same history, failed save and cross-tab damage',async({page})=>{
  const {before,yes,verdict}=await linkedPair(page,'same')
  await yes.click()
  await button(page,'Подтверждаю условия').click()
  await verdict.getByRole('button',{name:'Так же',exact:true}).click()
  await panel(page).getByRole('group',{name:'Аромат по сравнению с исходной чашкой'}).getByRole('button',{name:'Не знаю',exact:true}).click()
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value){
      if(key.startsWith('brewmate.temperature-outcome.v7.')){
        Storage.prototype.setItem=original
        throw new DOMException('quota','QuotaExceededError')
      }
      original.call(this,key,value)
    }
  })
  await button(page,'Сохранить результат').click()
  await expect(panel(page)).toContainText('Сохранение этого ответа не подтверждено')
  expect(await raw(page)).toEqual(before)
  await button(page,'Сохранить результат').click()
  await checkHistory(page,'Так же','Не знаю')
  const saved=await raw(page)
  await page.reload()
  await checkHistory(page,'Так же','Не знаю')
  await button(page,'Да').click()
  const goal=button(page,'Больше сладости')
  if(!await goal.isVisible())await panel(page).locator('.guided-goal-choice > summary').click()
  await goal.click()
  await checkHistory(page,'Так же','Не знаю')
  const key=Object.keys(saved).find(k=>k.startsWith('brewmate.temperature-outcome.v7.'))!
  const tab=await page.context().newPage()
  await tab.goto('/#/recipes')
  const damaged=saved[key].replace('same','better')
  await tab.evaluate(([k,v])=>localStorage.setItem(k,v),[key,damaged])
  await expect(panel(page)).toContainText('Сравнение сладости Switch недоступно')
  await expect(yes).toHaveCount(0)
  await expect(verdict).toHaveCount(0)
  expect(await raw(page)).toEqual({...saved,[key]:damaged})
  await tab.close()
})
