import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'
import { createBrewLogProvenance } from "../src/brewlog/provenance"

const grinder = {id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water = {name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot = {id:'lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan: Recipe = {id:'v',title:'V60 QA',method:'v60',doseG:15,waterG:250,tempC:93,createdAt:1,
  beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder},
  steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}]}
const snapshot = (page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(key=>
  ['brewmate.recipes.v1','brewmate.logs.v1','brewmate.extraction-records.v1','brewmate.deleted.v1','brewmate.grinder.v1','brewmate.water-profiles.v1','brewmate.beans.v1'].includes(key) ||
  ['brewmate.trial-source.v1.','brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.'].some(prefix=>key.startsWith(prefix)))
  .sort().map(key=>[key,localStorage.getItem(key)!])))

// Actual brew/save flow with synthetic context and clock; self-reported flow
// and sharpness are not measurements. Unknown and known grind settings are distinct.
async function brew(page:Page,flow:'Медленнее'|'Быстрее',width=320,setting?:string){
  const fixturePlan={...plan,grind:{...plan.grind!,...(setting?{setting}:{})}}
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
  },{plan:fixturePlan,lot,water})
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a')
  const before=await snapshot(page)
  expect(before['brewmate.logs.v1']).toBeUndefined()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.clock.fastForward(180_000)
  await expect(page.getByRole('timer')).toHaveText('3:00')
  await page.getByRole('button',{name:/Записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const saved=await snapshot(page)
  expect(saved).toEqual({...before,'brewmate.logs.v1':expect.any(String)})
  const [cup]=JSON.parse(saved['brewmate.logs.v1']) as BrewLog[]
  expect(cup).toMatchObject({recipeId:plan.id,durationS:180,waterSnapshot:water,doseG:15,waterG:250,tempC:93,steps:plan.steps,
    provenance:{version:1,fields:{durationS:{kind:'timer',clock:'app_wall_clock'},steps:{kind:'recipe_snapshot',recipeId:plan.id}}}})
  if(setting)expect(cup.grind?.setting).toBe(setting);else expect(cup.grind?.setting).toBeFalsy()
  expect(cup.createdAt-cup.startedAt!).toBe(180000)
  const panel=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const acidity=panel.getByText('Кислота резкая, как лимон, или мягкая, как ягоды?',{exact:true})
  await button('Да').click()
  await button('Мягче кислотность').click()
  await expect(acidity).toHaveCount(0)
  await panel.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:flow,exact:true}).click()
  await expect(acidity).toBeVisible()
  await button('Резкая').click()
  await expect(button('Слив: '+(flow==='Медленнее'?'медленнее':'быстрее')+' · изменить')).toBeVisible()
  // The answered question may disappear after selecting sharpness.
  if(await button('Резкая').count())await expect(button('Резкая')).toHaveAttribute('aria-pressed','true')
  return {panel,button,saved,cup,fixturePlan}
}

for(const flow of ['Медленнее','Быстрее'] as const)test(`V60 · резкая кислотность · фактический слив ${flow}`,async({page},info)=>{
  const {panel,saved,cup,fixturePlan}=await brew(page,flow)
  await expect(panel.locator('details.taste-manual > summary')).toBeVisible()
  await expect(panel.locator('.guided-values:visible')).toHaveCount(0)
  await expect(panel.getByRole('button',{name:'Попробовать этот вариант',exact:true})).toHaveCount(0)
  await expect(panel.getByLabel('Настройка для пробного помола',{exact:true})).toHaveCount(0)
  expect(await snapshot(page)).toEqual(saved)
  const visible=await panel.innerText()
  console.log(JSON.stringify({flow,visible}))
  await page.screenshot({path:info.outputPath('advice.png'),fullPage:true})
  if(flow==='Медленнее'){
    // The existing contradictory conditional is not useful after the brewer
    // explicitly reported slow drawdown. Do not prescribe coarser or finer here.
    expect.soft(visible).not.toMatch(/если вода прошла быстро|попробуй чуть мельче|помол чуть мельче/i)
    expect.soft(visible).toMatch(/(?:медленн|медленнее)[\s\S]{0,300}(?:повтори|контрольн|уточни|проверь|забив|сравни)/i)
    expect(test.info().errors).toHaveLength(0)
    const repeat=panel.getByRole('button',{name:'Повторить исходный план',exact:true})
    await expect(repeat).toHaveCount(1);await expect(repeat).toBeEnabled()
    await expect(panel.getByRole('button',{name:'Не сейчас',exact:true})).toHaveCount(1)
    await expect(panel.getByText('Другая проба V60: температура или вливания',{exact:true})).toHaveCount(0)
    await expect(panel.getByRole('button',{name:'Вся чашка слишком интенсивная',exact:true})).toHaveCount(0)
    expect(await snapshot(page)).toEqual(saved)
    await repeat.click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
    const after=await snapshot(page),[copy,...original]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
    expect(JSON.stringify(original)).toBe(saved['brewmate.recipes.v1'])
    expect(copy.id).not.toBe(fixturePlan.id)
    expect(copy).toMatchObject({method:fixturePlan.method,doseG:fixturePlan.doseG,waterG:fixturePlan.waterG,tempC:fixturePlan.tempC,steps:fixturePlan.steps,grind:fixturePlan.grind,beanId:fixturePlan.beanId,waterPlan:fixturePlan.waterPlan})
    expect(after).toEqual({...saved,'brewmate.recipes.v1':after['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+copy.id]:JSON.stringify([cup.id,cup.createdAt,'repeat'])})
    await page.screenshot({path:info.outputPath('explicit-repeat.png')})
    return
  }else{
    await expect(panel.getByText(/Сначала нужна исходная настройка помола/)).toBeVisible()
    await expect(panel.getByText(/Не переношу число на чужую шкалу/)).toBeVisible()
  }
  expect(await snapshot(page)).toEqual(saved)
})


test('V60 · slow sharp acidity with known grind can be declined or set manually without writes · 390',async({page},info)=>{
  const {panel,saved,button}=await brew(page,'Медленнее',390,'24 клика')
  await expect(panel.locator('.guided-values:visible')).toHaveCount(0)
  await expect(panel.getByLabel('Настройка для пробного помола',{exact:true})).toHaveCount(0)
  expect.soft(await panel.innerText()).not.toMatch(/если вода прошла быстро|помол чуть (?:мельче|крупнее)|попробуй чуть (?:мельче|крупнее)/i)
  await expect(button('Повторить исходный план')).toHaveCount(1)
  const manual=panel.locator('details.taste-manual > summary')
  await expect(manual).toBeVisible();await manual.click()
  await expect(panel.getByRole('combobox').filter({has:page.getByRole('option',{name:'Помол',exact:true})})).toBeVisible()
  expect(await snapshot(page)).toEqual(saved);await manual.click()
  await expect(button('Не сейчас')).toHaveCount(1)
  await page.screenshot({path:info.outputPath('control-before-decline.png'),fullPage:true})
  await button('Не сейчас').click()
  await expect(button('Повторить исходный план')).toHaveCount(0)
  await expect(panel.locator('.guided-values:visible')).toHaveCount(0)
  await expect(manual).toBeVisible()
  expect(await snapshot(page)).toEqual(saved)
})

for(const width of [320,390])for(const same of [true,false])test('V60 · grinder context '+(same?'V02':'V03')+' · '+width,async({page})=>{
  await page.setViewportSize({width,height:844})
  const device={...grinder,id:'eureka-drogheria'}
  const log:BrewLog={id:'context',recipeId:'v',title:'V60',method:'v60',doseG:15,waterG:250,tempC:93,
    steps:plan.steps,grind:{size:'medium',grinder:device,setting:'6.1'},createdAt:1760000000000,startedAt:1759999820000,durationS:180}
  log.provenance=createBrewLogProvenance(log,log.createdAt)
  const current=same?device:{...device,profileId:'11111111-2222-4333-8444-555555555555'}
  await page.addInitScript(({log,current})=>{
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:current,calibration:{}}))
  },{log,current})
  await page.goto('/#/journal/context')
  const panel=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  await expect(button('Да')).toBeVisible()
  const before=await snapshot(page)
  await button('Да').click()
  await button('Меньше горечи').click()
  await button('Медленнее').click()
  const answer=panel.locator('.taste-guided')
  await expect(answer).toContainText('Меньше горечи')
  if(same){
    await expect(answer).toContainText('Попробуй помол чуть крупнее')
    await expect(answer).toContainText('6.1')
  }else{
    await expect(answer).toContainText('Настройка записана, но совпадение кофемолок не подтверждено')
    expect(await answer.innerText()).not.toMatch(/Запиши исходную настройку|6\.1|Попробуй помол/)
    await expect(answer.locator('input:visible')).toHaveCount(0)
  }
  expect(await snapshot(page)).toEqual(before)
  if(!same){
    await answer.getByRole('button',{name:'Новая базовая чашка с текущей кофемолкой'}).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    const after=await snapshot(page)
    expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
    const [recipe]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
    expect(recipe.grind?.grinder).toEqual(current)
    expect(recipe.grind?.setting).not.toBe('6.1')
  }
})

test('V60 · equivalent number is not another grind trial',async({page})=>{
  const device={...grinder,id:'eureka-drogheria'}
  const log:BrewLog={id:'equiv',recipeId:'v',title:'V60',method:'v60',doseG:15,waterG:250,tempC:93,steps:plan.steps,grind:{size:'medium',grinder:device,setting:'6.1'},createdAt:1760000000000,startedAt:1759999820000,durationS:180}
  log.provenance=createBrewLogProvenance(log,log.createdAt)
  await page.addInitScript(({log,device})=>{localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:device,calibration:{}}))},{log,device})
  await page.goto('/#/journal/equiv')
  const panel=page.getByRole('region',{name:'Быстрая оценка'})
  for(const name of ['Да','Меньше горечи','Медленнее'])await panel.getByRole('button',{name,exact:true}).click()
  const before=await snapshot(page),input=panel.getByLabel('Настройка для пробного помола'),send=panel.locator('button.taste-grind-submit')
  for (const equivalent of ['6,10', '6.10', '6.1 деления']) {
    await input.fill(equivalent)
    expect(await snapshot(page)).toEqual(before)
    await expect(send).toBeDisabled({timeout:1500})
  }
  await input.fill('6.2')
  await expect(send).toBeEnabled()
  expect(await snapshot(page)).toEqual(before)
})

for(const width of [320,390])for(const same of [true,false])test('H04 · V60 fast flow and bitterness · '+(same?'same grinder':'different grinder')+' · '+width,async({page},info)=>{
  await page.setViewportSize({width,height:width===320?568:844})
  const device={id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const current=same?device:{...device,label:'Студия',profileId:'11234567-1234-4321-8123-456789abcdef'}
  const log:BrewLog={id:'H04',recipeId:'H04',title:'H04',method:'v60',doseG:17,waterG:272,tempC:92,
    steps:[{duration:40,pourTo:51},{duration:60,pourTo:161},{duration:95,pourTo:272}],
    grind:{grinder:device,setting:'21 клик'},createdAt:1760000000000,startedAt:1759999805000,durationS:195}
  log.provenance=createBrewLogProvenance(log,log.createdAt)
  await page.addInitScript(({log,current})=>{
    if(localStorage.getItem('brewmate.logs.v1'))return
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:current,calibration:{}}))
  },{log,current})
  await page.goto('/#/journal/H04')
  const notice=page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  const panel=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const raw=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  await expect(button('Да')).toBeVisible()
  const before=await raw()
  await button('Да').click()
  await panel.locator('.taste-liked > summary').click()
  await button('Фруктовость').click()
  await button('Меньше горечи').click()
  await button('Быстрее').click()
  const answer=panel.locator('.taste-guided')
  await expect(answer).toContainText('Меньше горечи')
  await expect(answer).toContainText('Слив: быстрее')
  await expect(answer.getByText(/Причина горечи не ясна/)).toBeVisible()
  await expect(answer.getByText(/Сравни горечь, слив и фруктовость/)).toBeVisible()
  expect(await answer.innerText()).not.toMatch(/если слив был медленным|фильтр забивался|помол чуть крупнее|21 клик/i)
  await expect(answer.getByText('Другая проба V60: температура или вливания',{exact:true})).toHaveCount(0)
  await expect(answer.getByRole('button',{name:'Вся чашка слишком интенсивная',exact:true})).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  expect(await raw()).toEqual(before)
  await page.screenshot({path:info.outputPath('H04-control.png'),fullPage:true})
  if(same){
    await expect(button('Повторить исходный план')).toBeVisible()
    await button('Слив: быстрее · изменить').click()
    await button('Медленнее').click()
    await expect(answer).toContainText('Попробуй помол чуть крупнее')
    await expect(answer.getByLabel('Настройка для пробного помола')).toBeVisible()
    expect(await raw()).toEqual(before)
  }else{
    await expect(button('Новая базовая чашка с текущей кофемолкой')).toBeVisible()
    await expect(button('Повторить исходный план')).toHaveCount(0)
    await button('Новая базовая чашка с текущей кофемолкой').click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    const after=await raw()
    expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
    expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
    const recipe=JSON.parse(after['brewmate.recipes.v1'])[0] as Recipe
    expect(recipe).toMatchObject({doseG:17,waterG:272,tempC:92,steps:log.steps,grind:{grinder:current}})
    expect(recipe.grind?.setting).toBeUndefined()
    expect(recipe.waterPlan).toBeUndefined()
  }
})
