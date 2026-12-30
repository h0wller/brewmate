import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot={id:'lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'v',title:'V60 QA',method:'v60',doseG:15,waterG:250,tempC:93,createdAt:1,
  beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}]}
const question=process.env.VITE_BM_RECIPE_STUDY==='1'?'Крепость нравится. Плотнее тело или насыщеннее?':'Крепость нравится. Хочешь более плотное ощущение во рту при той же крепости или более насыщенный напиток?'
const choices=['Плотнее, та же крепость','Насыщеннее','Не уверен'] as const
const outcomes=[...choices,'Не сейчас'] as const

const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(key=>
  ['brewmate.recipes.v1','brewmate.logs.v1','brewmate.extraction-records.v1','brewmate.deleted.v1','brewmate.grinder.v1','brewmate.water-profiles.v1','brewmate.beans.v1'].includes(key)||
  ['brewmate.trial-source.v1.','brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.'].some(prefix=>key.startsWith(prefix)))
  .sort().map(key=>[key,localStorage.getItem(key)!])))

// Real built UI. Synthetic recipe/lot/profile data and exact test clock, not
// physical sensory evidence. No seeding of journal, outcomes or trial links.
async function brew(page:Page,width:number,measure=false){
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
  },{plan,lot,water})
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
  const actual=await snapshot(page)
  expect(actual).toEqual({...before,'brewmate.logs.v1':expect.any(String)})
  const [cup]=JSON.parse(actual['brewmate.logs.v1']) as BrewLog[]
  expect(cup).toMatchObject({recipeId:plan.id,durationS:180,waterSnapshot:water,grind:plan.grind,doseG:15,waterG:250,tempC:93,steps:plan.steps,
    provenance:{version:1,fields:{durationS:{kind:'timer',clock:'app_wall_clock'},steps:{kind:'recipe_snapshot',recipeId:plan.id}}}})
  expect(cup.createdAt-cup.startedAt!).toBe(180000)
  if(measure){
    const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
    const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
    await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,3')
    await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
    await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  }
  const saved=await snapshot(page)
  if(measure){expect(saved['brewmate.extraction-records.v1']).toBeTruthy();expect(saved).toEqual({...actual,'brewmate.extraction-records.v1':expect.any(String)})}
  else expect(saved).toEqual(actual)
  const panel=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const proposal=panel.locator('.guided-proposal:visible')
  const values=proposal.locator('.guided-values:visible')
  const manual=panel.locator('details.taste-manual > summary')
  const trial=proposal.getByRole('button',{name:'Попробовать этот вариант',exact:true})
  const repeat=button('Повторить исходный план')
  const bodyQuestion=panel.getByText(question,{exact:true})
  await button('Да').click()
  return {page,panel,button,proposal,values,manual,trial,repeat,bodyQuestion,saved,cup}
}
type Guide=Awaited<ReturnType<typeof brew>>

async function selectGoal(g:Guide,name:string){
  if(!await g.button(name).isVisible())await g.panel.locator('.guided-goal-choice > summary').click()
  await g.button(name).click()
}
async function toggleStrength(g:Guide){
  if(!await g.panel.locator('.taste-liked summary').isVisible())await g.panel.locator('.guided-goal-choice > summary').click()
  if(!await g.button('Крепость').isVisible())await g.panel.locator('.taste-liked summary').click()
  await g.button('Крепость').click()
}
async function confirmExecution(g:Guide){
  const normal=g.button('Равномерно');if(await normal.isVisible())await normal.click()
  await expect(g.button('Слив: равномерно · изменить')).toBeVisible()
  const facts=g.panel.getByText('План, фактические вливания и история',{exact:true})
  const count=g.panel.getByLabel(/Сколько вливаний было на деле/)
  if(!await count.isVisible())await facts.click()
  await count.fill('3');await expect(count).toHaveValue('3')
  await facts.click()
  expect(await snapshot(g.page)).toEqual(g.saved)
}
async function beginBody(g:Guide){
  await toggleStrength(g)
  await expect(g.button('Крепость')).toHaveAttribute('aria-pressed','true')
  await selectGoal(g,'Плотнее тело')
  const premature=await g.values.allTextContents()
  await confirmExecution(g)
  return premature
}
async function expectQuestion(g:Guide,premature?:string[]){
  // Record all actual controls, even when the expected question is absent.
  // Scope only automatic trial proposal, never the existing plan or manual editor.
  const counts={question:await g.bodyQuestion.count(),choices:await Promise.all(choices.map(name=>g.button(name).count())),
    proposal:await g.proposal.count(),values:await g.values.allTextContents(),trial:await g.button('Попробовать этот вариант').count(),repeat:await g.repeat.count(),skip:await g.button('Не сейчас').count()}
  console.log(JSON.stringify({kind:'body-strength-choice',premature,counts,visible:await g.panel.innerText()}))
  await g.page.screenshot({path:test.info().outputPath('before-choice-viewport.png')})
  expect.soft(premature??[],'no automatic numeric plan immediately after goal').toEqual([])
  expect(counts).toEqual({question:1,choices:[1,1,1],proposal:0,values:[],trial:0,repeat:0,skip:1})
  expect(test.info().errors).toHaveLength(0)
  await expect(g.bodyQuestion).toBeVisible()
  for(const name of choices)await expect(g.button(name)).toBeVisible()
  await g.bodyQuestion.evaluate(el=>el.parentElement?.scrollIntoView({block:'center',behavior:'instant'}))
  for(const name of [...choices,'Не сейчас']){
    const bounds=await g.button(name).evaluate(el=>{const r=el.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {height:r.height,hit:!!at&&el.contains(at)}})
    expect(bounds.height).toBeGreaterThanOrEqual(44);expect(bounds.hit).toBe(true)
  }
  await g.page.screenshot({path:test.info().outputPath('question-visible-viewport.png')})
  expect(await snapshot(g.page)).toEqual(g.saved)
}
async function expectDose(g:Guide,dose:number){
  await expect(g.proposal).toHaveCount(1)
  await expect(g.values).toContainText('15 г')
  await expect(g.values).toContainText(new RegExp(`${String(dose).replace('.', '[.,]')} г`))
  await expect(g.proposal).toContainText(dose===15.8?'Проба, не гарантия':/Проба, не (?:гарантия|диагноз экстракции)/)
  await expect(g.button('Попробовать этот вариант')).toHaveCount(1)
  await expect(g.trial).toHaveCount(1);await expect(g.trial).toBeEnabled()
  expect(await snapshot(g.page)).toEqual(g.saved)
}
async function expectOneNewPlan(g:Guide,action:typeof g.trial,dose:number,repeat=false){
  expect(await snapshot(g.page)).toEqual(g.saved)
  await action.click();await expect(g.page).toHaveURL(/#\/brew\/[^/]+$/)
  await expect(g.page.getByRole('timer')).toHaveText('0:00')
  await expect(g.page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
  const after=await snapshot(g.page),[newRecipe,...old]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
  expect(JSON.stringify(old)).toBe(g.saved['brewmate.recipes.v1'])
  expect(newRecipe.id).not.toBe(plan.id)
  expect(newRecipe).toMatchObject({method:plan.method,doseG:dose,waterG:plan.waterG,tempC:plan.tempC,grind:plan.grind,steps:plan.steps,waterPlan:plan.waterPlan,beanId:plan.beanId})
  expect(after).toEqual({...g.saved,'brewmate.recipes.v1':after['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+newRecipe.id]:JSON.stringify(repeat?[g.cup.id,g.cup.createdAt,'repeat']:[g.cup.id,g.cup.createdAt])})
}

for(const width of [320,390])for(const choice of outcomes)test(`V60 · понравилась крепость · ${choice} · ${width}`,async({page})=>{
  const g=await brew(page,width,choice==='Насыщеннее'&&width===320)
  const premature=await beginBody(g)
  await expectQuestion(g,premature)
  await g.button(choice).click()
  if(choice==='Насыщеннее'){
    await expectDose(g,15.8)
    if(width===320)await expectOneNewPlan(g,g.trial,15.8)
  }else if(choice==='Не сейчас'){
    await expect(g.bodyQuestion).toHaveCount(0)
    await expect(g.proposal).toHaveCount(0)
    await expect(g.manual).toBeVisible()
    expect(await snapshot(page)).toEqual(g.saved)
  }else{
    await expect(g.proposal).toHaveCount(0);await expect(g.trial).toHaveCount(0)
    await expect(g.manual).toBeVisible();await expect(g.repeat).toHaveCount(1);await expect(g.repeat).toBeEnabled()
    expect(await snapshot(page)).toEqual(g.saved)
    if(choice==='Плотнее, та же крепость'&&width===320)await expectOneNewPlan(g,g.repeat,15,true)
  }
  await page.screenshot({path:test.info().outputPath('after-choice-viewport.png')})
})

test('V60 · контроль · Меньше крепости',async({page})=>{
  const g=await brew(page,320)
  await selectGoal(g,'Меньше крепости');await confirmExecution(g)
  await expect(g.bodyQuestion).toHaveCount(0);await expectDose(g,14.3)
  await expectOneNewPlan(g,g.trial,14.3)
})
test('V60 · body choice resets after explicitly changing goal',async({page})=>{
  const g=await brew(page,320)
  await expectQuestion(g,await beginBody(g));await g.button('Насыщеннее').click();await expectDose(g,15.8)
  await selectGoal(g,'Меньше крепости');await expectDose(g,14.3)
  await selectGoal(g,'Плотнее тело');await expectQuestion(g)
})
test('V60 · body choice resets after removing and restoring liked strength',async({page})=>{
  const g=await brew(page,320)
  await expectQuestion(g,await beginBody(g));await g.button('Насыщеннее').click();await expectDose(g,15.8)
  await toggleStrength(g);await expect(g.button('Крепость')).toHaveAttribute('aria-pressed','false')
  await toggleStrength(g);await expect(g.button('Крепость')).toHaveAttribute('aria-pressed','true')
  await expectQuestion(g)
})


test('V60 · body stronger cannot bypass saved contrary pours by blank draft',async({page})=>{
  const g=await brew(page,320)
  await expectQuestion(g,await beginBody(g));await g.button('Насыщеннее').click();await expectDose(g,15.8)
  const facts=g.panel.getByText('План, фактические вливания и история',{exact:true})
  const count=g.panel.getByLabel(/Сколько вливаний было на деле/)
  await facts.click();await count.fill('5')
  const save=g.panel.getByRole('group',{name:'Сохранение наблюдений'})
  await save.getByRole('button',{name:'Сохранить ответы',exact:true}).click()
  await expect(save.getByRole('status')).toContainText('Ответы сохранены.')
  const savedFive=await snapshot(page),key='brewmate.observation.v1.'+JSON.stringify([g.cup.id,g.cup.createdAt,g.cup.startedAt])
  expect(JSON.parse(savedFive[key]).answers.pourCount).toBe(5)
  expect(savedFive).toEqual({...g.saved,[key]:savedFive[key]})
  await count.fill('');await expect(g.proposal).toHaveCount(0);await expect(g.bodyQuestion).toHaveCount(0)
  await expect(g.repeat).toHaveCount(1);expect(await snapshot(page)).toEqual(savedFive)
  await count.fill('3');await expect(g.proposal).toHaveCount(0);await expect(g.bodyQuestion).toHaveCount(0)
  expect(await snapshot(page)).toEqual(savedFive)
  await save.getByRole('button',{name:'Сохранить ответы',exact:true}).click()
  await expect(save.getByRole('status')).toContainText('Ответы сохранены.')
  const updated=await snapshot(page);expect(JSON.parse(updated[key]).answers.pourCount).toBe(3)
  expect(updated).toEqual({...savedFive,[key]:updated[key]})
  await facts.click()
  await expectQuestion({...g,saved:updated})
})


test('V60 · adding liked strength clears a previous uncommitted alternate experiment',async({page})=>{
  const g=await brew(page,320)
  await selectGoal(g,'Плотнее тело');await confirmExecution(g);await expectDose(g,15.8)
  const alternate=g.panel.getByText('Другая проба V60: температура или вливания',{exact:true})
  await alternate.click()
  await g.button('Температура −1 °C').click()
  await expect(g.button('Создать выбранную пробу')).toBeVisible()
  expect(await snapshot(page)).toEqual(g.saved)
  await toggleStrength(g);await expect(g.button('Крепость')).toHaveAttribute('aria-pressed','true')
  await expect(alternate).toHaveCount(0)
  await expectQuestion(g);await g.button('Насыщеннее').click();await expectDose(g,15.8)
})

test('V60 · prior real pending trial is manual only during body clarification',async({page})=>{
  const first=await brew(page,320)
  await selectGoal(first,'Меньше крепости');await confirmExecution(first);await expectDose(first,14.3)
  await expectOneNewPlan(first,first.trial,14.3)
  await page.goto('/#/journal/'+first.cup.id)
  await first.button('Да').click()
  const g={...first,saved:await snapshot(page)}
  await expectQuestion(g,await beginBody(g))
  await expect(g.panel.getByRole('button',{name:/^Продолжить пробу ·/})).toHaveCount(0)
  await g.manual.click()
  await expect(g.panel.getByRole('button',{name:/^Продолжить ранее сохранённую пробу ·/})).toBeVisible()
  expect(await snapshot(page)).toEqual(g.saved)
})

async function savedComparableBody(page:Page):Promise<Guide>{
  const g=await brew(page,320)
  await expectQuestion(g,await beginBody(g))
  const save=g.panel.getByRole('group',{name:'Сохранение наблюдений'})
  await save.getByRole('button',{name:'Сохранить ответы',exact:true}).click()
  await expect(save.getByRole('status')).toContainText('Ответы сохранены.')
  const saved=await snapshot(page),key='brewmate.observation.v1.'+JSON.stringify([g.cup.id,g.cup.createdAt,g.cup.startedAt])
  expect(JSON.parse(saved[key]).answers).toMatchObject({flow:'normal',pourCount:3})
  expect(saved).toEqual({...g.saved,[key]:saved[key]})
  const current={...g,saved}
  await expectQuestion(current);await g.button('Насыщеннее').click();await expectDose(current,15.8)
  return current
}

test('V60 · stale body choice after compatible same-tab saved report change requires fresh confirmation',async({page})=>{
  const g=await savedComparableBody(page),key='brewmate.observation.v1.'+JSON.stringify([g.cup.id,g.cup.createdAt,g.cup.startedAt])
  // Deliberate adversarial same-tab edit of a valid saved report; no browser
  // storage event fires in the writing tab. Actual flow/count remain comparable.
  await page.evaluate(key=>{const report=JSON.parse(localStorage.getItem(key)!);report.recordedAtMs+=1;report.answers.pouringDurationS=120;localStorage.setItem(key,JSON.stringify(report))},key)
  const changed=await snapshot(page)
  expect(changed).toEqual({...g.saved,[key]:changed[key]})
  expect(JSON.parse(changed[key]).answers).toMatchObject({flow:'normal',pourCount:3,pouringDurationS:120})
  await expect(g.trial).toBeVisible();await g.trial.click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  expect(await snapshot(page)).toEqual(changed)
  await expectQuestion({...g,saved:changed})
  await g.button('Насыщеннее').click();await expectDose({...g,saved:changed},15.8)
  await expectOneNewPlan({...g,saved:changed},g.trial,15.8)
})

test('V60 · observed stale body source then exact-byte restore requires fresh confirmation',async({page})=>{
  const g=await savedComparableBody(page)
  // Deliberate same-tab raw mutation without a storage event.
  await page.evaluate(()=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows[0].notes='Изменённая исходная чашка';localStorage.setItem(key,JSON.stringify(rows))})
  const changed=await snapshot(page)
  expect(changed).toEqual({...g.saved,'brewmate.logs.v1':changed['brewmate.logs.v1']})
  await expect(g.trial).toBeVisible();await g.trial.click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  await expect(g.panel.getByRole('alert')).toContainText(/Исходная чашка изменилась|Ответы изменились/)
  expect(await snapshot(page)).toEqual(changed)
  // Restore exact raw bytes in the same tab, not a cross-tab event that
  // would independently clear the pick. A real user measurement then causes
  // a fresh evidence read; its intentional write is accounted separately.
  await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw),g.saved['brewmate.logs.v1'])
  expect(await snapshot(page)).toEqual(g.saved)
  const disclosure=page.getByText('Измерения TDS и EY',{exact:true});if(await disclosure.isVisible())await disclosure.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
  await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,3')
  await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  const measured=await snapshot(page)
  expect(measured).toEqual({...g.saved,'brewmate.extraction-records.v1':expect.any(String)})
  await expectQuestion({...g,saved:measured})
  await g.button('Насыщеннее').click();await expectDose({...g,saved:measured},15.8)
  await expectOneNewPlan({...g,saved:measured},g.trial,15.8)
})
