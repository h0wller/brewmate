import {readFile} from 'node:fs/promises'
import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
const other={name:'Другой профиль',gh:70,alkalinity:35,tds:130}
const lot={id:'switch-strength-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'switch-strength-plan',title:'Switch · сравнение крепости',method:'hario-switch',doseG:23,waterG:383,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],createdAt:1}
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const raw=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
const proposal=(page:Page)=>panel(page).locator('.guided-values:visible')
const verdict=(page:Page)=>panel(page).getByRole('group',{name:/крепост.*исходной чашк/i})
async function pair(page:Page, mode:'same'|'same-water'|'different-water'|'late'|'early'|'other-goal'|'ambiguous-setting'|'selected-different-plan'='same'){
  await page.setViewportSize(mode==='same'?{width:320,height:568}:{width:390,height:844})
  const startingPlan=mode==='ambiguous-setting'?{...plan,grind:{...plan.grind!,setting:'примерно 24 клика'}}:plan
  await page.addInitScript(({plan,lot,water,other})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...other,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan:startingPlan,lot,water,other})
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  async function brew(second:boolean){
    const picker=page.getByRole('combobox',{name:/Вода для этой чашки/});await expect(picker).toHaveValue('')
    if(['different-water','same-water','ambiguous-setting','selected-different-plan'].includes(mode)) await picker.selectOption(mode==='selected-different-plan'||second&&mode==='different-water'?'profile:b':'profile:a')
    await page.clock.fastForward(1000)
    await page.getByRole('button',{name:'Старт',exact:true}).click()
    // The chosen profile is captured at start, not read from the list at save.
    if(mode==='selected-different-plan'&&!second)await page.evaluate(()=>{const key='brewmate.water-profiles.v1',profiles=JSON.parse(localStorage.getItem(key)!);profiles.find((p:{id:string})=>p.id==='b').gh=99;localStorage.setItem(key,JSON.stringify(profiles))})
    if(second&&mode==='early'){
      await page.clock.fastForward(30_000)
      await expect(page.getByRole('timer')).toHaveText('0:30')
      await page.getByRole('button',{name:'Пауза',exact:true}).click()
      await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
    }else{
      await page.clock.fastForward(121_000)
      await expect(page.locator('.steps [aria-current="step"]')).toContainText('Клапан: открой вручную')
      const seconds=second&&mode==='late'?780:180
      await page.clock.fastForward((seconds-121)*1000)
      await expect(page.getByRole('timer')).toHaveText(seconds===780?'13:00':'3:00')
      const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
      await page.getByRole('button',{name:/Записать в журнал/}).click()
    }
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    if(mode==='selected-different-plan'&&!second)await page.evaluate(({water,other})=>localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...other,id:'b'}])),{water,other})
    const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
    await button(page,study?'Да':'Доработать').click()
    await button(page,second&&mode==='other-goal'?'Больше сладости':'Меньше крепости').click()
  }
  await brew(false)
  await expect(proposal(page)).toContainText(/21[.,]8 г/)
  await button(page,'Попробовать этот вариант').click()
  await brew(true)
  const before=await raw(page),[c,s]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect([s.doseG,c.doseG,s.waterG,c.waterG]).toEqual([23,21.8,383,383])
  expect(c.steps).toEqual(plan.steps);expect(s.steps).toEqual(plan.steps)
  expect(before['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
  return {before,c,s}
}
test('Switch linked dose-only trial asks comparison rather than another dose decrease',async({page},info)=>{
  const {before,c,s}=await pair(page)
  console.log(JSON.stringify({source:s.doseG,child:c.doseG,visible:await panel(page).innerText(),numeric:await proposal(page).allTextContents()}))
  await panel(page).screenshot({path:info.outputPath('switch-linked-review.png')})
  // RED: exact second timer-produced cup currently offers another -5% step.
  await expect(proposal(page)).toHaveCount(0)
  await expect(button(page,'Да, цель была той же')).toBeVisible()
  await expect(verdict(page)).toHaveCount(0)
  await button(page,'Нет или не помню').click()
  await expect(panel(page)).toContainText('Сравнение пропущено. Ничего не записано.')
  await expect(proposal(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
  await button(page,'Сравнить снова').click()
  await button(page,'Да, цель была той же').click()
  await expect(panel(page)).toContainText('Фактическая вода не записана.')
  await button(page,'Не могу подтвердить условия').click()
  await expect(verdict(page)).toHaveCount(0)
  await expect(proposal(page)).toHaveCount(0)
  await button(page,'Подтверждаю условия').click()
  for(const label of ['Меньше','Так же','Больше','Не знаю']){
    await verdict(page).getByRole('button',{name:label,exact:true}).click()
    await expect(panel(page)).toContainText('Оценка временная, не записана.')
    await expect(panel(page)).toContainText('Не предлагаю новую дозу автоматически.')
    await expect(proposal(page)).toHaveCount(0)
    await expect(button(page,'Сохранить результат')).toHaveCount(0)
    expect(await raw(page)).toEqual(before)
  }
  await button(page,'Не сравнивать сейчас').click()
  await expect(panel(page)).toContainText('Сравнение пропущено. Ничего не записано.')
  await expect(proposal(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch comparable actual water: explicit durable Save and verified reopen',async({page,browser,baseURL},info)=>{
  const {before,c,s}=await pair(page,'same-water')
  expect(s.waterSnapshot).toEqual(water);expect(c.waterSnapshot).toEqual(water)
  expect(c.provenance?.fields?.durationS?.kind).toBe('timer');expect(s.provenance?.fields?.durationS?.kind).toBe('timer')
  expect(c.provenance?.fields?.waterSnapshot?.kind).toBe('user_selected');expect(s.provenance?.fields?.waterSnapshot?.kind).toBe('user_selected')
  const key='brewmate.temperature-outcome.v5.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'hario-switch','doseOnlyG','too-strong'])
  await button(page,'Да, цель была той же').click()
  await expect(panel(page)).toContainText('Профили фактической воды совпадают, это не замер её состава.')
  await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
  expect(await raw(page)).toEqual(before);await expect(proposal(page)).toHaveCount(0)
  await panel(page).screenshot({path:info.outputPath('switch-v5-before-save.png')})
  // RED: comparison of two timer-produced cups with explicit actual water remains transient.
  await expect(button(page,'Сохранить результат')).toBeVisible()
  await button(page,'Сохранить результат').click()
  const history=panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Switch'})
  await expect(history).toContainText('Меньше')
  const after=await raw(page),stored=after[key]
  expect(JSON.parse(stored)).toMatchObject({version:1,lifecycle:'active'})
  expect(JSON.parse(JSON.parse(stored).recordRaw)).toMatchObject({version:5,result:'better',source:'user_reported',confirmed:true,pair:{method:'hario-switch',axis:'doseOnlyG',goal:'too-strong'},attestation:{sourceGoalConfirmed:true,samePreparationConfirmed:true},witness:{algorithm:'SHA-256',schema:5}})
  expect(after).toEqual({...before,[key]:stored});await expect(proposal(page)).toHaveCount(0)
  await page.reload();await expect(history).toContainText('Меньше');expect(await raw(page)).toEqual(after)
  await page.goto('/#/settings');const task=page.waitForEvent('download');await page.getByRole('region',{name:'Резервная копия'}).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const path=info.outputPath('switch-v5-backup.json');await(await task).saveAs(path);expect(JSON.parse(await readFile(path,'utf8')).data.temperatureOutcomes.active).toContainEqual({key,raw:stored})
  const clean=await browser.newContext({baseURL,viewport:{width:390,height:844}})
  try{
    const dest=await clean.newPage();await dest.goto('/#/settings')
    const notice=dest.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
    await dest.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles(path)
    await expect.poll(async()=> (await raw(dest))[key]).toBe(stored)
    await dest.goto('/#/journal/'+c.id)
    await expect(panel(dest).getByRole('region',{name:'Сохранённый результат сравнения крепости Switch'})).toContainText('Меньше')
    expect((await raw(dest))[key]).toBe(stored)
  }finally{await clean.close()}
})
test('Switch changed actual water blocks comparison and further number',async({page})=>{
  const {before}=await pair(page,'different-water')
  await expect(panel(page)).toContainText('Не могу подтвердить сопоставимость чашек.')
  await expect(proposal(page)).toHaveCount(0);await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch changed goal does not reuse a strength review',async({page})=>{
  const {before}=await pair(page,'other-goal')
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(verdict(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch delayed timer keeps unchanged repeat guidance, no linked review',async({page})=>{
  const {before}=await pair(page,'late')
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(proposal(page)).toHaveCount(0)
  await expect(panel(page)).toContainText('Сначала повтори исходный план')
  expect(await raw(page)).toEqual(before)
})
test('Switch stale grinder after choosing comparison refuses confirmation',async({page})=>{
  const {before}=await pair(page)
  await button(page,'Да, цель была той же').click()
  await page.evaluate(()=>localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:{id:'timemore-c3-esp',label:'Другая',profileId:'22222222-2222-4222-8222-222222222222'},calibration:{}})))
  const changed=await raw(page)
  await button(page,'Подтверждаю условия').click()
  await expect(panel(page)).toContainText('Сравнение изменилось.')
  await expect(verdict(page)).toHaveCount(0)
  await expect(proposal(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(changed)
  expect(changed['brewmate.recipes.v1']).toBe(before['brewmate.recipes.v1'])
})

test('Switch early linked timer permits only unchanged repeat, no further dose',async({page})=>{
  const {before}=await pair(page,'early')
  await expect(proposal(page)).toHaveCount(0)
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(panel(page)).toContainText('Сначала повтори исходный план')
  expect(await raw(page)).toEqual(before)
})
for(const mutation of ['grinder','link','decision'] as const) test('Switch other-tab '+mutation+' invalidates a selected transient result immediately',async({page,context})=>{
  const {c,s}=await pair(page)
  await button(page,'Да, цель была той же').click()
  await button(page,'Подтверждаю условия').click()
  await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
  await expect(panel(page)).toContainText('Оценка временная, не записана.')
  const other=await context.newPage()
  try {
    await other.goto('/#/recipes')
    await expect(other.getByText(plan.title,{exact:true})).toBeVisible()
    const before=await raw(page)
    const changed=await other.evaluate(({mutation,c,s})=>{
      const key=mutation==='grinder'?'brewmate.grinder.v1':mutation==='link'?'brewmate.trial-source.v1.'+c.recipeId:'brewmate.decision.v1.'+JSON.stringify([s.id,s.createdAt])
      if(mutation==='grinder')localStorage.setItem(key,JSON.stringify({grinder:{id:'timemore-c3-esp',label:'Другая',profileId:'22222222-2222-4222-8222-222222222222'},calibration:{}}))
      else if(mutation==='link')localStorage.removeItem(key)
      else localStorage.setItem(key,'Не повторять')
      return {key,value:localStorage.getItem(key)}
    },{mutation,c,s})
    await expect(verdict(page)).toHaveCount(0)
    await expect(panel(page)).not.toContainText('Оценка временная, не записана.')
    await expect(panel(page)).toContainText('Не могу подтвердить сопоставимость чашек.')
    await expect(proposal(page)).toHaveCount(0)
    const expected={...before}
    if(changed.value===null)delete expected[changed.key]
    else expected[changed.key]=changed.value
    expect(await raw(page)).toEqual(expected)
  } finally {await other.close()}
})


const switchHistory=(page:Page)=>panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Switch'})
const switchKey=(s:BrewLog,c:BrewLog)=>'brewmate.temperature-outcome.v5.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'hario-switch','doseOnlyG','too-strong'])
async function compareSwitch(page:Page,answer='Меньше'){
 await button(page,'Да, цель была той же').click();await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:answer,exact:true}).click()
}
test('Switch V5 known water: skip writes nothing, explicitly selected unknown can be saved',async({page})=>{
 const {before,s,c}=await pair(page,'same-water');await compareSwitch(page,'Не знаю')
 await button(page,'Не сравнивать сейчас').click();expect(await raw(page)).toEqual(before)
 await button(page,'Сравнить снова').click();await compareSwitch(page,'Не знаю');expect(await raw(page)).toEqual(before)
 await button(page,'Сохранить результат').click();await expect(switchHistory(page)).toContainText('Не знаю')
 const after=await raw(page),key=switchKey(s,c);expect(JSON.parse(JSON.parse(after[key]).recordRaw).result).toBe('unknown');expect(after).toEqual({...before,[key]:after[key]})
})
test('Switch V5 ambiguous grinder stays transient even with actual selected water',async({page})=>{
 const {before}=await pair(page,'ambiguous-setting');await button(page,'Да, цель была той же').click()
 await expect(panel(page)).toContainText('Настройка помола не записана точно.')
 await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
 await expect(panel(page)).toContainText('Оценка временная, не записана.');await expect(button(page,'Сохранить результат')).toHaveCount(0);expect(await raw(page)).toEqual(before)
})
test('Switch V5 actual selected water is distinct from plan and captured before later profile edit',async({page})=>{
 const {before,s,c}=await pair(page,'selected-different-plan')
 expect(s.waterPlan).toEqual(water);expect(c.waterPlan).toEqual(water);expect(s.waterSnapshot).toEqual(other);expect(c.waterSnapshot).toEqual(other)
 expect(s.provenance?.fields?.waterSnapshot?.kind).toBe('user_selected');expect(c.provenance?.fields?.waterSnapshot?.kind).toBe('user_selected')
 await compareSwitch(page);expect(await raw(page)).toEqual(before);await button(page,'Сохранить результат').click()
 await expect(switchHistory(page)).toContainText('Меньше');const after=await raw(page),key=switchKey(s,c);expect(after).toEqual({...before,[key]:after[key]})
})
test('Switch V5 known-water verdict invalidates on other-tab link removal before saving',async({page,context})=>{
 const {before,c}=await pair(page,'same-water');await compareSwitch(page);await expect(button(page,'Сохранить результат')).toBeVisible()
 const other=await context.newPage();try{
  await other.goto('/#/recipes');await expect(other.getByText(plan.title,{exact:true})).toBeVisible()
  await other.evaluate(key=>localStorage.removeItem(key),'brewmate.trial-source.v1.'+c.recipeId)
  await expect(button(page,'Сохранить результат')).toHaveCount(0);await expect(verdict(page)).toHaveCount(0);await expect(proposal(page)).toHaveCount(0)
  const expected={...before};delete expected['brewmate.trial-source.v1.'+c.recipeId];expect(await raw(page)).toEqual(expected)
 }finally{await other.close()}
})
test('Switch V5 genuine repeat uses prior verdict only after explicit reaffirmation and keeps water and valve',async({page})=>{
 const {s,c}=await pair(page,'same-water');await compareSwitch(page);await button(page,'Сохранить результат').click();await expect(switchHistory(page)).toContainText('Меньше')
 const beforeRepeat=await raw(page),stored=beforeRepeat[switchKey(s,c)]
 let repeatBaseline=beforeRepeat
 const repeatStudy=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
 if(repeatStudy){
  await page.goto('/#/journal/'+s.id);await page.clock.fastForward(1000)
  await button(page,'Создать рецепт').click()
 }else{
  // OFF retains the source's Доработать decision; do not rewrite it or
  // the witness just to expose a different button. Use the actual Journal
  // comparison's repeat-plan-B action for the same source anchor.
  await page.goto('/#/journal');await page.clock.fastForward(1000)
  await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
  const comparison=page.getByRole('region',{name:'Сравнение чашек'})
  await comparison.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(c.id)
  await comparison.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(s.id)
  const compared=await raw(page)
  expect(JSON.parse(compared['brewmate.comparison.v1'])).toEqual({version:1,firstId:c.id,secondId:s.id,firstRecordId:'',secondRecordId:''})
  expect(compared).toEqual({...beforeRepeat,'brewmate.comparison.v1':compared['brewmate.comparison.v1']})
  repeatBaseline=compared
  await comparison.getByRole('button',{name:'Повторить план Б',exact:true}).click()
 }
 const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
 if(await dialog.isVisible())await dialog.getByRole('button',{name:/^План:/}).click()
 await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
 const copy=await raw(page),r=(JSON.parse(copy['brewmate.recipes.v1']) as Recipe[])[0]
 expect(copy['brewmate.trial-source.v1.'+r.id]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
 if(!repeatStudy){
  expect([r.method,r.beanId,r.beanRoastDate,r.doseG,r.waterG,r.tempC]).toEqual([s.method,s.beanId,s.beanRoastDate,s.doseG,s.waterG,s.tempC]);expect(r.steps).toEqual(s.steps);expect(r.grind).toEqual(s.grind);expect(r.waterPlan).toEqual(s.waterPlan)
  expect(copy).toEqual({...repeatBaseline,'brewmate.recipes.v1':copy['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+r.id]:copy['brewmate.trial-source.v1.'+r.id]})
 }
 const picker=page.getByRole('combobox',{name:/Вода для этой чашки/});await expect(picker).toHaveValue('');await picker.selectOption('profile:a')
 await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(180000)
 await expect(page.getByRole('timer')).toHaveText('3:00');const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
 await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
 const before=await raw(page),n=(JSON.parse(before['brewmate.logs.v1']) as BrewLog[])[0]
 expect(n.doseG).toBe(23);expect(n.waterSnapshot).toEqual(water);expect(before[switchKey(s,c)]).toBe(stored)
 const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
 await button(page,study?'Да':'Доработать').click()
 const afterDecision=await raw(page)
 const decisionBaseline=study?before:{...before,['brewmate.decision.v1.'+JSON.stringify([n.id,n.createdAt])]:'Доработать'}
 expect(afterDecision).toEqual(decisionBaseline)
 await button(page,'Меньше крепости').click()
 const memory=panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба Switch'})
 await expect(memory).toContainText('Крепость стала меньше');expect(await raw(page)).toEqual(decisionBaseline);await expect(proposal(page)).toHaveCount(0)
 await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click();expect(await raw(page)).toEqual(decisionBaseline)
 await memory.getByRole('button',{name:/^Попробовать 21[.,]8 г$/}).click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
 const after=await raw(page),next=(JSON.parse(after['brewmate.recipes.v1']) as Recipe[])[0]
 expect([next.doseG,next.waterG,next.tempC]).toEqual([21.8,383,93]);expect(next.steps).toEqual(plan.steps);expect(next.grind).toEqual(plan.grind)
 expect(after).toEqual({...decisionBaseline,'brewmate.recipes.v1':after['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+next.id]:JSON.stringify([n.id,n.createdAt])})
 await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveValue('')
})
