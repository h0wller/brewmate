import {createHash} from 'node:crypto'
import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'
import {brewObservationKey} from '../src/brewlog/brewObservation'
import {freshStrengthOutcome} from '../src/brewlog/strengthOutcome'
import {freshOutcomeComparison} from '../src/brewlog/backupTemperatureOutcomes'
import {canonicalOutcomeWitness} from '../src/brewlog/temperatureOutcome'

// Only recipes/profiles are seeded. Every cup, link and outcome is created by
// the real UI. The deterministic timer is synthetic, not a physical coffee test.
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const otherWater={name:'Профиль B',gh:90,alkalinity:40,tds:130}
const lot={id:'strength-memory-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'strength-memory-plan',title:'V60 · личная проба',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const fixed=['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1']
const prefixes=['brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.','brewmate.trial-source.v1.']
type Raw=Record<string,string|null>
type Goal='Меньше крепости'|'Меньше горечи'|'Меньше сухости'
type Result='better'|'worse'|'same'|'unknown'
const labels={better:'Меньше',worse:'Больше',same:'Так же',unknown:'Не знаю'}
const snap=(page:Page)=>page.evaluate(({fixed,prefixes})=>Object.fromEntries([...new Set([...fixed,...Object.keys(localStorage).filter(k=>prefixes.some(p=>k.startsWith(p)))])].sort().map(k=>[k,localStorage.getItem(k)])),{fixed,prefixes})
const logs=(r:Raw)=>JSON.parse(r['brewmate.logs.v1']!) as BrewLog[]
const recipes=(r:Raw)=>JSON.parse(r['brewmate.recipes.v1']!) as Recipe[]
const tuple=(x:BrewLog)=>[x.id,x.createdAt,x.startedAt]
const anchor=(x:BrewLog)=>({logId:x.id,createdAt:x.createdAt,startedAt:x.startedAt})
const link=(recipeId:string)=>'brewmate.trial-source.v1.'+recipeId
function normalReport(r:Raw,x:BrewLog){
  const key=brewObservationKey(x)
  expect(key).toBeTruthy();expect(r[key!]).toBeTruthy()
  expect(JSON.parse(r[key!]!)).toMatchObject({version:1,source:'user_reported',cup:anchor(x),answers:{flow:'normal'}})
}
function savedBefore(r:Raw,key:string,n:BrewLog){
  expect(JSON.parse(JSON.parse(r[key]!).recordRaw).recordedAt).toBeLessThan(n.startedAt)
}

const panel=(p:Page)=>p.getByRole('region',{name:'Быстрая оценка'})
const btn=(p:Page,name:string)=>panel(p).getByRole('button',{name,exact:true})
const memory=(p:Page)=>panel(p).getByRole('region',{name:'Предыдущая сопоставимая проба'})
async function choose(p:Page,goal:Goal){
  if(await btn(p,'Да').isVisible())await btn(p,'Да').click()
  if(!await btn(p,goal).isVisible())await panel(p).locator('.guided-goal-choice > summary').click()
  if(await btn(p,goal).getAttribute('aria-pressed')!=='true')await btn(p,goal).click()
  if(await btn(p,'Равномерно').isVisible())await btn(p,'Равномерно').click()
  await expect(btn(p,'Слив: равномерно · изменить')).toBeVisible()
}
async function saveFlow(p:Page){
  const save=btn(p,'Сохранить ответы')
  if(await save.isVisible()&&await save.isEnabled()){await save.click();await expect(panel(p).getByText('Ответы сохранены.',{exact:true})).toBeVisible()}
}
async function brew(p:Page,profile='a'){
  await p.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:'+profile)
  await p.clock.fastForward(1000)
  await p.getByRole('button',{name:'Старт',exact:true}).click()
  await p.clock.fastForward(180000);await expect(p.getByRole('timer')).toHaveText('3:00')
  await p.getByRole('button',{name:/Записать в журнал/}).click();await expect(p).toHaveURL(/#\/journal\/[^/]+$/)
  return logs(await snap(p))[0]
}
async function begin(p:Page,width:number){
  await p.setViewportSize({width,height:844})
  await p.addInitScript(({plan,lot,water,otherWater})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...otherWater,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan,lot,water,otherWater})
  await p.goto('/#/recipes');const notice=p.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await p.getByText(plan.title,{exact:true}).click()
  await p.clock.install();await p.clock.pauseAt((await p.evaluate(()=>Date.now()))+1000)
  return brew(p)
}
async function source(p:Page,s:BrewLog){await p.goto('/#/journal/'+s.id);await expect(p).toHaveURL(new RegExp('#/journal/'+s.id+'$'))}
function comparable(s:BrewLog,c:BrewLog){
  expect(c.id).not.toBe(s.id);expect(c.recipeId).not.toBe(s.recipeId)
  expect(c.startedAt).toBeGreaterThan(s.createdAt)
  expect(c).toMatchObject({waterG:s.waterG,waterPlan:s.waterPlan,waterSnapshot:s.waterSnapshot,beanId:s.beanId,beanRoastDate:s.beanRoastDate,grind:s.grind,steps:s.steps,durationS:180})
}
async function trial(p:Page,s:BrewLog,goal:Goal){
  await source(p,s);await choose(p,goal);await saveFlow(p)
  await expect(panel(p).locator('.guided-values')).toContainText(goal==='Меньше крепости'?/14[.,]3 г/:/92 °C/)
  const before=await snap(p);normalReport(before,s)
  const retry=btn(p,'Всё равно повторить')
  if(await retry.isVisible())await retry.click();else await btn(p,'Попробовать этот вариант').click()
  const after=await snap(p),r=recipes(after)[0]
  expect(after).toEqual({...before,'brewmate.recipes.v1':after['brewmate.recipes.v1'],[link(r.id)]:JSON.stringify([s.id,s.createdAt])})
  expect(recipes(after).slice(1)).toEqual(recipes(before))
  const c=await brew(p)
  comparable(s,c)
  expect([c.doseG,c.tempC]).toEqual(goal==='Меньше крепости'?[14.3,93]:[15,92])
  expect(c.recipeId).toBe(r.id)
  return c
}
async function result(p:Page,s:BrewLog,c:BrewLog,goal:Goal,value:Result){
  await choose(p,goal)
  if(goal==='Меньше крепости')await saveFlow(p)
  const before=await snap(p)
  await btn(p,'Подтверждаю условия').click()
  const group=panel(p).getByRole('group',{name:goal==='Меньше крепости'?/крепост.*исходной чашк/i:goal==='Меньше горечи'?/горечь по сравнению с исходной чашкой/i:/сухость.*исходной чашк/i})
  await group.getByRole('button',{name:labels[value],exact:true}).click()
  expect(await snap(p)).toEqual(before)
  await btn(p,'Сохранить результат').click()
  const version=goal==='Меньше крепости'?3:goal==='Меньше горечи'?1:2
  const domain=goal==='Меньше крепости'?'too-strong':goal==='Меньше горечи'?'bitter':'astringent'
  const key='brewmate.temperature-outcome.v'+version+'.'+JSON.stringify(version===3?[tuple(s),tuple(c),'doseG',domain]:[tuple(s),tuple(c),domain])
  await expect(p.getByRole('region',{name:version===3?'Сохранённый результат сравнения крепости':version===2?'Сохранённый результат сравнения сухости':'Сохранённый результат сравнения',exact:true})).toBeVisible()
  const after=await snap(p),raw=after[key]
  expect(raw).toBeTruthy();expect(after).toEqual({...before,[key]:raw})
  const outer=JSON.parse(raw!),record=JSON.parse(outer.recordRaw)
  expect(outer).toMatchObject({version:1,lifecycle:'active'})
  expect(record).toMatchObject({version,source:'user_reported',confirmed:true,result:value,pair:{source:anchor(s),child:anchor(c),goal:domain,...(version===3?{axis:'doseG'}:{})},witness:{algorithm:'SHA-256',schema:version}})
  const map=new Map(Object.entries(after).filter((entry):entry is[string,string]=>entry[1]!==null))
  const canonical=version===3?freshStrengthOutcome(record.pair,record.answers,map)?.canonical:canonicalOutcomeWitness(freshOutcomeComparison(record.pair,record.answers,map)!.basis)
  expect(canonical).toBeDefined();expect(record.witness.digest).toBe(createHash('sha256').update(canonical!,'utf8').digest('hex'))
  return key
}
async function repeat(p:Page,s:BrewLog,profile='a'){
  await source(p,s)
  const before=await snap(p);await btn(p,'Создать рецепт').click();await expect(p).toHaveURL(/#\/brew\/[^/]+$/)
  const copy=await snap(p),r=recipes(copy)[0]
  expect(recipes(copy).slice(1)).toEqual(recipes(before))
  expect(copy).toEqual({...before,'brewmate.recipes.v1':copy['brewmate.recipes.v1'],[link(r.id)]:JSON.stringify([s.id,s.createdAt,'repeat'])})
  const n=await brew(p,profile),after=await snap(p),previous=logs(before)
  expect(n.startedAt-previous[0].createdAt).toBe(1000)
  expect(new Set(logs(after).map(x=>x.id)).size).toBe(previous.length+1)
  expect(logs(after).slice(1)).toEqual(previous)
  expect(n.recipeId).toBe(r.id);expect([n.doseG,n.tempC]).toEqual([15,93])
  expect(n).toMatchObject({waterG:s.waterG,waterPlan:s.waterPlan,beanId:s.beanId,beanRoastDate:s.beanRoastDate,grind:s.grind,steps:s.steps,durationS:180})
  if(profile==='a')expect(n.waterSnapshot).toEqual(s.waterSnapshot);else expect(n.waterSnapshot).not.toEqual(s.waterSnapshot)
  expect(after).toEqual({...copy,'brewmate.logs.v1':after['brewmate.logs.v1']})
  return n
}
async function noProposal(p:Page){
  await expect(panel(p).locator('.guided-values')).toHaveCount(0)
  await expect(panel(p).getByRole('button',{name:/^(Попробовать|Всё равно повторить|Повторить исходный план|Повторить .* (?:г|°C)|Продолжить пробу ·)/i})).toHaveCount(0)
}
async function affirm(p:Page,goal:Goal,value:'better'|'worse',expected:string,baseline:Raw){
  await expect(memory(p)).toBeVisible({timeout:3000});await expect(memory(p)).toContainText(goal)
  const direction=value==='better'?'меньше':'больше',sense=goal==='Меньше крепости'?'крепост':goal==='Меньше горечи'?'гореч':'сухост'
  await expect(memory(p).locator('p').filter({hasText:new RegExp('(?:'+sense+'.{0,30}'+direction+'|'+direction+'.{0,30}'+sense+')','i')}).filter({hasText:/прошл|предыдущ|отметил|оценк/i}).first()).toBeVisible()
  await noProposal(p);expect(await snap(p)).toEqual(baseline)
  await memory(p).getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
  const action=panel(p).getByRole('button',{name:new RegExp(expected)})
  await expect(action).toBeVisible();expect(await snap(p)).toEqual(baseline)
  await expect(panel(p).locator('.guided-values')).toHaveCount(0)
  return action
}
for(const [value,width] of [['better',320],['worse',390],['same',390],['unknown',320]] as const)test('strength personal-memory '+value+': real S-C-N',async({page},info)=>{
  test.setTimeout(60_000)
  const s=await begin(page,width),c=await trial(page,s,'Меньше крепости')
  const key=await result(page,s,c,'Меньше крепости',value)
  const n=await repeat(page,s),before=await snap(page);savedBefore(before,key,n);normalReport(before,s);normalReport(before,c)
  expect(c.createdAt).toBeLessThan(n.startedAt)
  await choose(page,'Меньше крепости');expect(await snap(page)).toEqual(before)
  await page.screenshot({path:info.outputPath('before-reaffirm.png'),fullPage:true})
  if(value==='same'||value==='unknown'){
    await noProposal(page)
    await expect(memory(page)).toBeVisible()
    await expect(memory(page)).toContainText('Меньше крепости')
    await expect(memory(page).locator('p').filter({hasText:value==='same'?/так же|без изменени|не изменил/i:/не удалось сравнить|неясн|не могу сравнить/i}).filter({hasText:/прошл|предыдущ|отметил|оценк/i}).first()).toBeVisible()
    await expect(memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true})).toHaveCount(0)
    await expect(panel(page).locator('details.taste-manual > summary')).toBeVisible()
    expect(await snap(page)).toEqual(before);return
  }
  const action=await affirm(page,'Меньше крепости',value,value==='better'?'^Попробовать.*14[.,]3 г':'^Повторить.*15 г',before)
  await expect(panel(page).getByRole('button',{name:value==='better'?/^Повторить.*15 г/:/^Попробовать.*14[.,]3 г/})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('affirmed.png'),fullPage:true})
  if(value==='better'){
    // A prior transient affirmation must not survive reopening N.
    await page.reload();await choose(page,'Меньше крепости')
    await expect(memory(page)).toBeVisible();await noProposal(page)
    expect(await snap(page)).toEqual(before)
    await affirm(page,'Меньше крепости',value,'^Попробовать.*14[.,]3 г',before)
  }
  await action.click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await snap(page),r=recipes(after)[0]
  expect(r).toMatchObject({doseG:value==='better'?14.3:15,tempC:93,waterG:n.waterG,steps:n.steps,grind:n.grind,waterPlan:n.waterPlan,beanId:n.beanId,beanRoastDate:n.beanRoastDate})
  expect(recipes(after).slice(1)).toEqual(recipes(before))
  expect(after).toEqual({...before,'brewmate.recipes.v1':after['brewmate.recipes.v1'],[link(r.id)]:JSON.stringify(value==='better'?[n.id,n.createdAt]:[n.id,n.createdAt,'repeat'])})
})
test('known changed water does not transfer saved strength verdict',async({page})=>{
  const s=await begin(page,320),c=await trial(page,s,'Меньше крепости')
  await result(page,s,c,'Меньше крепости','better');await repeat(page,s,'b')
  const baseline=await snap(page);await choose(page,'Меньше крепости')
  await expect(memory(page)).toHaveCount(0);await expect(panel(page).getByRole('button',{name:'Да, сопоставимы',exact:true})).toHaveCount(0)
  // Ordinary guidance/manual route, not a memory-specific verdict or action.
  await expect(panel(page).locator('details.taste-manual > summary')).toBeVisible()
  await expect(panel(page).locator('.guided-values')).toContainText(/14[.,]3 г/)
  expect(await snap(page)).toEqual(baseline)
})
test('no prior matching outcome keeps ordinary route, even with exact repeat lineage',async({page})=>{
  const s=await begin(page,390);await repeat(page,s)
  const before=await snap(page);await choose(page,'Меньше крепости')
  await expect(memory(page)).toHaveCount(0)
  await expect(panel(page).locator('.guided-values')).toContainText(/14[.,]3 г/)
  await expect(btn(page,'Попробовать этот вариант')).toBeVisible()
  expect(await snap(page)).toEqual(before)
})
test('already affirmed strength memory refuses after same-tab source link invalidation',async({page})=>{
  test.setTimeout(60_000)
  const s=await begin(page,320),c=await trial(page,s,'Меньше крепости')
  const k=await result(page,s,c,'Меньше крепости','better')
  const n=await repeat(page,s),before=await snap(page);savedBefore(before,k,n)
  await choose(page,'Меньше крепости');const action=await affirm(page,'Меньше крепости','better','^Попробовать.*14[.,]3 г',before)
  const key=link(c.recipeId!)
  await page.evaluate(key=>localStorage.removeItem(key),key)
  const stale=await snap(page);await action.click()
  await expect(panel(page).getByRole('alert')).toContainText('Сравнение изменилось')
  await expect(page).toHaveURL(new RegExp('#/journal/'+n.id+'$'));await noProposal(page)
  expect(await snap(page)).toEqual(stale)
  await page.evaluate(({key,value})=>localStorage.setItem(key,value!),{key,value:before[key]})
  await page.reload();await choose(page,'Меньше крепости');await noProposal(page)
  expect(await snap(page)).toEqual(before)
  await affirm(page,'Меньше крепости','better','^Попробовать.*14[.,]3 г',before)
})
test('opposing genuine saved V3 outcomes require abstention, no majority',async({page})=>{
  test.setTimeout(90_000)
  const s=await begin(page,390),c=await trial(page,s,'Меньше крепости')
  const first=await result(page,s,c,'Меньше крепости','better')
  const d=await trial(page,s,'Меньше крепости');expect(d.id).not.toBe(c.id)
  const second=await result(page,s,d,'Меньше крепости','worse');expect(first).not.toBe(second)
  const n=await repeat(page,s),before=await snap(page)
  savedBefore(before,first,n);savedBefore(before,second,n)
  expect(before[first]).toBeTruthy();expect(before[second]).toBeTruthy()
  await choose(page,'Меньше крепости')
  await noProposal(page)
  await expect(panel(page)).toContainText(/противореч|разные результат|неоднозначн/i)
  await expect(memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true})).toHaveCount(0)
  expect(await snap(page)).toEqual(before)
})
test('valid V3 sibling does not suppress authentic V1/V2 memory; corrupt sibling cannot assert memory',async({page},info)=>{
  test.setTimeout(90_000)
  const s=await begin(page,320),d=await trial(page,s,'Меньше крепости')
  const strengthKey=await result(page,s,d,'Меньше крепости','better')
  const t=await trial(page,s,'Меньше сухости')
  const dryKey=await result(page,s,t,'Меньше сухости','better')
  const bitterKey=await result(page,s,t,'Меньше горечи','worse')
  const n=await repeat(page,s),before=await snap(page)
  for(const key of [strengthKey,dryKey,bitterKey])savedBefore(before,key,n)
  expect(new Set([s.id,d.id,t.id,n.id]).size).toBe(4)
  for(const [goal,value,action] of [['Меньше горечи','worse','^Повторить 93 °C$'],['Меньше сухости','better','^Попробовать 92 °C$'],['Меньше крепости','better','^Попробовать.*14[.,]3 г']] as const){
    await choose(page,goal);await affirm(page,goal,value,action,before)
    await page.screenshot({path:info.outputPath(goal+'.png'),fullPage:true})
  }
  // Controlled corruption of a genuine saved record, not a fabricated verdict.
  await page.evaluate(k=>{const x=JSON.parse(localStorage.getItem(k)!);const r=JSON.parse(x.recordRaw);r.witness.digest='0'.repeat(64);x.recordRaw=JSON.stringify(r);localStorage.setItem(k,JSON.stringify(x))},strengthKey)
  const corrupt=await snap(page);await page.reload();await choose(page,'Меньше горечи')
  await expect(memory(page)).toHaveCount(0);await noProposal(page)
  expect(await snap(page)).toEqual(corrupt)
})
