import {expect,test} from '@playwright/test'
import { decisionKey, sourceKey } from '../src/brewlog/cupDecision'
import type {BrewLog,Recipe} from '../src/types'

// CI builds both variants. Check the actual bundle's mode rather than
// assuming that the build process inherited the intended environment.
test('guided PWA build mode matches requested variant', async ({ page }) => {
  await page.goto('/')
  const expected = process.env.VITE_BM_RECIPE_STUDY === '1' ? 'recipe32' : ''
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.recipeStudy ?? '')).toBe(expected)
  const masthead = page.locator('.study-masthead')
  if (expected) {
    // Route context is useful; fake progress and build badges are not.
    await expect(masthead.getByText('БЕТА', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    await expect(masthead.getByText('Рецепты', { exact: true })).toBeVisible()
    await expect(masthead.getByText('БЕТА', { exact: true })).toHaveCount(0)
    await expect(masthead.getByText('BrewMate', { exact: true })).toHaveCount(0)
    await expect(masthead.locator('.study-stage-track')).toHaveCount(0)
    await expect(masthead.getByText('ДЕМО', { exact: true })).toHaveCount(0)
  } else await expect(masthead).toHaveCount(0)
})

const v60 = {id:'origin-v60',title:'Исходная V60',method:'v60',doseG:20,waterG:300,tempC:93,steps:[{duration:30,pourTo:60},{duration:130,pourTo:300}],startedAt:1700000000000,createdAt:1700000000200,durationS:160} as BrewLog
const sw = {...v60,id:'origin-switch',title:'Исходная Switch',method:'hario-switch',steps:[{duration:45,pourTo:60,valve:'closed'},{duration:75,pourTo:240,valve:'closed'},{duration:60,pourTo:300,valve:'open'}]} as BrewLog
const other = {...v60,id:'other-v60',title:'Вторая V60',doseG:18,startedAt:v60.startedAt+10000,createdAt:v60.createdAt+10000}
const guide = (page:import('@playwright/test').Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const recipes=(page:import('@playwright/test').Page)=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]') as Recipe[])
const read=(page:import('@playwright/test').Page,log:BrewLog)=>page.evaluate(({key})=>[localStorage.getItem('brewmate.logs.v1'),localStorage.getItem('brewmate.recipes.v1'),localStorage.getItem(key)],{key:decisionKey(log)})
for(const width of [320,390]) for(const log of [v60,sw]) test('guided '+log.method+' '+width,async({page,context,baseURL})=>{
 await context.route('**/*',r=>new URL(r.request().url()).origin===new URL(baseURL!).origin?r.continue():r.abort())
 await context.addInitScript(({log,other})=>{if(!localStorage.getItem('brewmate.logs.v1'))localStorage.setItem('brewmate.logs.v1',JSON.stringify([log,...(log.method==='v60'?[other]:[])]))},{log,other})
 await page.setViewportSize({width,height:844})
 await page.goto('/#/journal/'+log.id)
 const g=guide(page),raw=await read(page,log)
 await expect(g.getByRole('heading',{name:'Хочешь улучшить?'})).toBeVisible()
 await expect(g.getByRole('combobox',{name:'Что изменить'})).toBeHidden()
 await g.getByRole('button',{name:'Нет',exact:true}).click()
 expect(await read(page,log)).toEqual(raw)
 await g.getByRole('button',{name:'Да',exact:true}).click()
 await g.getByRole('button',{name:log.method==='v60'?'Меньше крепости':'Плотнее тело',exact:true}).click()
 if (await page.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')) {
   await expect(g.getByText('Enso предлагает', {exact:true})).toHaveCount(0)
   await expect(g.getByRole('heading',{name:log.method==='v60'?'Уменьши дозу':'Уменьши воду'})).toBeVisible()
 } else await expect(g.getByText('Enso предлагает', {exact:true})).toBeVisible()
 await expect(g.getByRole('button',{name:'Попробовать этот вариант'})).toBeVisible()
 await g.getByRole('button',{name:'Не сейчас',exact:true}).click()
 expect(await read(page,log)).toEqual(raw)
 await expect(g.getByRole('button',{name:'Попробовать этот вариант'})).toBeHidden()
 await g.getByRole('button',{name:'Да',exact:true}).click()
 await g.getByRole('button',{name:log.method==='v60'?'Меньше крепости':'Плотнее тело',exact:true}).click()
 await g.getByRole('button',{name:'Попробовать этот вариант'}).click()
 await expect(page).toHaveURL(/#\/brew\//)
 const [r]=await recipes(page)
 expect(r).toBeTruthy()
 expect(r.method).toBe(log.method)
 if(log.method==='v60'){expect(r.doseG).toBe(19);expect(r.waterG).toBe(log.waterG);expect(r.steps).toEqual(log.steps)}
 else {expect(r.doseG).toBe(log.doseG);expect(r.waterG).toBe(285);expect(r.steps.map(step=>[step.duration,step.valve])).toEqual(log.steps.map(step=>[step.duration,step.valve]))}
 expect(r.tempC).toBe(log.tempC)
 expect(await page.evaluate(k=>localStorage.getItem(k),sourceKey(r.id))).toBe(JSON.stringify([log.id,log.createdAt]))
 expect(await page.evaluate(k=>localStorage.getItem(k),decisionKey(log))).toBe(raw[2])
 expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(raw[0])
 await page.goto('/#/journal/'+log.id)
 await g.getByRole('button',{name:'Да',exact:true}).click()
 await g.getByRole('button',{name:log.method==='v60'?'Меньше крепости':'Плотнее тело',exact:true}).click()
 await expect(g.getByRole('button',{name:/Продолжить этот вариант/})).toBeVisible()
 await g.getByRole('button',{name:/Продолжить этот вариант/}).click()
 await expect(page).toHaveURL(new RegExp('#/brew/'+r.id+'$'))
 expect((await recipes(page)).length).toBe(1)
})

for(const width of [320,390]) test('pair guidance exact duplicate and veto '+width,async({page,context,baseURL})=>{
 await page.setViewportSize({width,height:844})
 await context.route('**/*',r=>new URL(r.request().url()).origin===new URL(baseURL!).origin?r.continue():r.abort())
 await context.addInitScript(({v60,other})=>{if(!localStorage.getItem('brewmate.logs.v1'))localStorage.setItem('brewmate.logs.v1',JSON.stringify([v60,other]))},{v60,other})
 await page.goto('/#/journal')
 await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
 const pair=page.getByRole('region',{name:'Сравнение чашек'})
 await pair.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(v60.id)
 await pair.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(other.id)
 const pairLink=pair.getByRole('link',{name:'Изменить один параметр · вторая чашка'})
 await pairLink.click()
 const g=guide(page),raw=await read(page,other)
 await expect(g.getByRole('heading',{name:'Что хочется улучшить'})).toBeVisible()
 await expect(g.getByRole('combobox',{name:'Что изменить'})).toBeHidden()
 await g.getByRole('button',{name:'Меньше крепости',exact:true}).click()
 await g.getByRole('button',{name:'Не сейчас',exact:true}).click()
 expect(await read(page,other)).toEqual(raw)
 await g.getByRole('button',{name:'Выбрать другую цель'}).click()
 await g.getByRole('button',{name:'Меньше крепости',exact:true}).click()
 await g.getByRole('button',{name:'Попробовать этот вариант'}).click()
 await expect(page).toHaveURL(/#\/brew\//)
 const [guided]=await recipes(page)
 expect(guided.doseG).toBe(17.1)
 expect(await page.evaluate(k=>localStorage.getItem(k),sourceKey(guided.id))).toBe(JSON.stringify([other.id,other.createdAt]))
 await page.goto('/#/journal/'+other.id+'/dose-trial')
 await g.getByText('Настроить вручную',{exact:true}).click()
 await g.getByRole('combobox',{name:'Что изменить'}).selectOption('doseG')
 await g.getByLabel('Новая доза кофе, г').fill('17')
 await g.getByRole('button',{name:'Создать пробу с новой дозой'}).click()
 await expect(page).toHaveURL(/#\/brew\//)
 const [manual,first]=await recipes(page)
 expect(first.id).toBe(guided.id)
 expect(manual.doseG).toBe(17)
 await page.goto('/#/journal/'+other.id+'/dose-trial')
 await g.getByRole('button',{name:'Меньше крепости',exact:true}).click()
 await expect(g.getByRole('button',{name:/Продолжить этот вариант · 17.1 г/})).toBeVisible()
 await g.getByRole('combobox',{name:'Незавершённая проба'}).selectOption(manual.id)
 await g.getByRole('button',{name:/Продолжить этот вариант · 17.1 г/}).click()
 await expect(page).toHaveURL(new RegExp('#/brew/'+guided.id+'$'))
 expect((await recipes(page)).length).toBe(2)
 await page.goto('/#/journal/'+other.id+'/dose-trial')
 await g.getByRole('button',{name:'Плотнее тело',exact:true}).click()
 // A different tab can veto even after the hypothesis was displayed.
 const tab=await context.newPage()
 await tab.goto('/#/journal/'+other.id)
 const veto=guide(tab).getByRole('button',{name:'Не повторять',exact:true})
 if (!(await veto.isVisible())) await guide(tab).locator('.guided-stored-decision > summary').click()
 await veto.click()
 await tab.close()
 await g.getByRole('button',{name:'Попробовать этот вариант'}).click()
 await expect(g.getByRole('alert')).toContainText('Проба не создана')
 expect((await recipes(page)).length).toBe(2)
 expect(await page.evaluate(k=>localStorage.getItem(k),decisionKey(other))).toBe('Не повторять')
 expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(raw[0])
})

for (const width of [320,390]) test('saved weak taste is not explicit trial goal '+width,async({page,context,baseURL})=>{
 const log:BrewLog={...v60,taste:'weak',provenance:{version:1,fields:{taste:{kind:'user_reported',capturedAtMs:v60.createdAt}}}}
 await context.route('**/*',r=>new URL(r.request().url()).origin===new URL(baseURL!).origin?r.continue():r.abort())
 await context.addInitScript(({log,key})=>{if(!localStorage.getItem('brewmate.logs.v1')){localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]));localStorage.setItem(key,'Доработать')}},{log,key:decisionKey(log)})
 await page.setViewportSize({width,height:width===320?568:844})
 await page.goto('/#/journal/'+log.id)
 const g=guide(page),raw=await read(page,log)
 const goals=g.getByRole('group',{name:'Что хочется улучшить'})
 await expect(g.getByText('Уже отмечено:',{exact:false})).toBeVisible()
 await expect(goals.getByRole('button')).toHaveText(['Меньше крепости','Плотнее тело','Мягче кислотность','Меньше горечи','Меньше сухости','Больше сладости'])
 await expect(g.getByRole('button',{name:'Попробовать этот вариант'})).toHaveCount(0)
 await expect(goals.locator('[aria-pressed="true"]')).toHaveCount(0)
 expect(await read(page,log)).toEqual(raw)
 await goals.getByRole('button',{name:'Плотнее тело',exact:true}).click()
 await expect(g.getByRole('button',{name:'Попробовать этот вариант'})).toBeVisible()
 expect(await read(page,log)).toEqual(raw)
 await g.getByRole('button',{name:'Не сейчас',exact:true}).click()
 expect(await read(page,log)).toEqual(raw)
})

for (const width of [320, 390]) for (const next of ['Повторить', 'Доработать']) test(`stored mark stays usable: Не повторять → ${next} at ${width}px`, async ({ page, browserName }) => {
  await page.setViewportSize({ width, height: 844 })
  await page.addInitScript(log => { if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', JSON.stringify([log])) }, v60)
  await page.goto('/#/journal/' + v60.id)
  const g = guide(page), block = g.locator('.guided-stored-decision'), study = process.env.VITE_BM_RECIPE_STUDY === '1'
  const button = (name: string) => g.getByRole('button', { name, exact: true })
  const change = async () => {
    await button(next).click()
    await expect(button(next)).toHaveAttribute('aria-pressed', 'true')
    await expect(button(next)).toBeVisible()
    // WebKit does not focus a button on click.
    if (browserName !== 'webkit') await expect(button(next)).toBeFocused()
    if (study) await expect(block).toHaveAttribute('open', '')
    if (next === 'Повторить') await expect(button('Сохранить удачный план')).toBeVisible()
    else await expect(button('Да')).toBeEnabled()
  }
  if (study) await block.locator('> summary').click()
  await button('Не повторять').click()
  await change()
  // After a reload the block is forced open without the user touching it.
  await button('Не повторять').click()
  await page.reload()
  await expect(button('Не повторять')).toHaveAttribute('aria-pressed', 'true')
  await change()
  if (study) {
    await block.locator('> summary').click()
    await expect(button(next)).toBeHidden()
  }
})

for(const width of [320,390])for(const method of ['hario-switch','moccamaster'] as const)
test('trial clarity '+method+' '+width,async({page})=>{
 const isSwitch=method==='hario-switch'
 const log:BrewLog=isSwitch?{...sw,doseG:23,waterG:383,durationS:180,steps:[
  {duration:45,pourTo:69,valve:'open'},{duration:90,pourTo:383,valve:'closed'},{duration:45,pourTo:383,valve:'open'},
 ]}:{...v60,id:'m04',title:'Moccamaster',method,doseG:30,waterG:500,durationS:300,steps:[{duration:300,pourTo:500}]}
 await page.setViewportSize({width,height:800})
 await page.addInitScript(log=>localStorage.setItem('brewmate.logs.v1',JSON.stringify([log])),log)
 await page.goto('/#/journal/'+log.id)
 const notice=page.getByRole('button',{name:'Понятно',exact:true})
 if(await notice.isVisible())await notice.click()
 const g=guide(page),button=(name:string)=>g.getByRole('button',{name,exact:true})
 const before=await read(page,log),proposal=g.locator('.guided-proposal')
 await button('Да').click()
 await button(isSwitch?'Плотнее тело':'Меньше крепости').click()
 if(isSwitch){
  await expect(proposal).toContainText('Закрытый залив: 314 → 298 г')
  const text=await proposal.innerText()
  expect(await read(page,log)).toEqual(before)
  await button('Попробовать этот вариант').click()
  await expect(page.getByRole('timer')).toBeVisible()
  expect(await recipes(page)).toMatchObject([{method,doseG:23,waterG:364,tempC:93,
   steps:log.steps.map((step,i)=>({...step,pourTo:i===0?66:364}))}])
  expect((await read(page,log))[0]).toBe(before[0])
  expect(text).toContain('69 → 66 г')
  expect(text).toContain('383 → 364 г')
  expect(text).toContain('время шагов и клапан')
 }else{
  await expect(proposal.locator('.guided-values')).toContainText(/28[.,]5 г/)
  await expect(proposal).not.toContainText(/сохранился ли аромат/i)
  const aroma=button('Аромат')
  await g.locator('.guided-goal-choice > summary').click()
  if(!await aroma.isVisible())await g.locator('details.taste-liked > summary').click()
  await aroma.click()
  expect(await read(page,log)).toEqual(before)
  await expect(aroma).toHaveAttribute('aria-pressed','true')
  expect(await proposal.innerText()).toMatch(/сохранился ли аромат/i)
  await aroma.click()
  await expect(proposal).not.toContainText(/сохранился ли аромат/i)
 }
})
