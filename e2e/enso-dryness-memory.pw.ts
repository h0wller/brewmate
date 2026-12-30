import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect,test,type Page } from '@playwright/test'
import type { BrewLog,Recipe } from '../src/types'
import {freshOutcomeComparison} from '../src/brewlog/backupTemperatureOutcomes'
import {canonicalOutcomeWitness} from '../src/brewlog/temperatureOutcome'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot={id:'dry-memory-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'dry-memory-plan',title:'V60 · сухость · повтор QA',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const fixedKeys=['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1']
const prefixes=['brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.','brewmate.trial-source.v1.']
const snapshot=(page:Page)=>page.evaluate(({fixedKeys,prefixes})=>Object.fromEntries([...new Set([...fixedKeys,...Object.keys(localStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))])].sort().map(key=>[key,localStorage.getItem(key)])),{fixedKeys,prefixes})
const outcomes=(raw:Record<string,string|null>)=>Object.fromEntries(Object.entries(raw).filter(([key])=>key.startsWith('brewmate.temperature-outcome.')))
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const memory=(page:Page)=>panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба'})
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const tuple=(v:BrewLog)=>[v.id,v.createdAt,v.startedAt]
const chooseGoal=async(page:Page,name:'Меньше горечи'|'Меньше сухости')=>{
  if(await button(page,'Да').isVisible())await button(page,'Да').click()
  if(!await button(page,name).isVisible())await panel(page).locator('.guided-goal-choice > summary').click()
  await button(page,name).click()
  if(await button(page,'Равномерно').isVisible())await button(page,'Равномерно').click()
  await expect(button(page,'Слив: равномерно · изменить')).toBeVisible()
}
const noAutomaticPlan=async(page:Page)=>{
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  for(const name of ['Попробовать этот вариант','Всё равно повторить','Повторить исходный план'])await expect(button(page,name)).toHaveCount(0)
  await expect(panel(page).getByRole('button',{name:/^Продолжить пробу ·/})).toHaveCount(0)
}
const noMemoryAction=async(page:Page)=>{
  await expect(button(page,'Попробовать 92 °C')).toHaveCount(0);await expect(button(page,'Повторить 93 °C')).toHaveCount(0)
}
async function watch(page:Page){await page.evaluate(({fixedKeys,prefixes})=>{
  const writes:string[]=[];const set=Storage.prototype.setItem,remove=Storage.prototype.removeItem,clear=Storage.prototype.clear
  const relevant=(key:string)=>fixedKeys.includes(key)||prefixes.some(prefix=>key.startsWith(prefix))
  Storage.prototype.setItem=function(key,value){if(relevant(key))writes.push('set:'+key);return set.call(this,key,value)}
  Storage.prototype.removeItem=function(key){if(relevant(key))writes.push('remove:'+key);return remove.call(this,key)}
  Storage.prototype.clear=function(){writes.push('clear');return clear.call(this)}
  Object.assign(window,{__dryMemoryWrites:writes,__restoreDryMemoryWrites:()=>{Storage.prototype.setItem=set;Storage.prototype.removeItem=remove;Storage.prototype.clear=clear}})
},{fixedKeys,prefixes})}
const writes=(page:Page)=>page.evaluate(()=>(window as unknown as {__dryMemoryWrites:string[]}).__dryMemoryWrites)
const unwatch=(page:Page)=>page.evaluate(()=>(window as unknown as {__restoreDryMemoryWrites:()=>void}).__restoreDryMemoryWrites())
function verifyOutcome(raw:Record<string,string|null>,s:BrewLog,c:BrewLog,goal:'bitter'|'astringent',result:'better'|'worse'|'same'|'unknown'){
  const schema=goal==='bitter'?1:2,key=`brewmate.temperature-outcome.v${schema}.`+JSON.stringify([tuple(s),tuple(c),goal])
  const value=raw[key];expect(value).toBeTruthy();const outer=JSON.parse(value!),record=JSON.parse(outer.recordRaw)
  expect(outer).toMatchObject({version:1,lifecycle:'active'})
  expect(record).toMatchObject({version:schema,source:'user_reported',pair:{source:anchor(s),child:anchor(c),goal},confirmed:true,result,witness:{algorithm:'SHA-256',schema}})
  const map=new Map(Object.entries(raw).filter((entry):entry is[string,string]=>entry[1]!==null))
  const proof=freshOutcomeComparison(record.pair,record.answers,map);expect(proof).toBeDefined()
  const canonical=canonicalOutcomeWitness(proof!.basis);expect(canonical).toBeDefined();expect(record.witness.digest).toBe(createHash('sha256').update(canonical!,'utf8').digest('hex'))
  return {key,raw:value!}
}

// Three actual UI cups in a fresh synthetic profile. Virtual timer only; no
// storage seeding of journal/outcomes/trial links, no claimed sensory evidence.
for(const {scenario,width} of [{scenario:'better',width:320},{scenario:'worse',width:390},{scenario:'opposite goals',width:320},{scenario:'same',width:390},{scenario:'unknown',width:390},{scenario:'bitter only',width:320}] as const)test(`Dry C prior ${scenario} on distinct repeated baseline · ${width}`,async({page},info)=>{
  test.setTimeout(60_000)
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
  },{plan,lot,water})
  const brew=async()=>{
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a');await page.clock.fastForward(1_000)
    await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(180_000);await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  }
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1_000)
  await brew();await chooseGoal(page,'Меньше сухости');await expect(panel(page).locator('.guided-values')).toContainText('92 °C')
  const beforeTrial=await snapshot(page),[s]=JSON.parse(beforeTrial['brewmate.logs.v1']!) as BrewLog[]
  await button(page,'Попробовать этот вариант').click();await brew()
  const pairBefore=await snapshot(page),[c,source]=JSON.parse(pairBefore['brewmate.logs.v1']!) as BrewLog[]
  expect(JSON.stringify(source)).toBe(JSON.stringify(s));expect([s.tempC,c.tempC,s.durationS,c.durationS]).toEqual([93,92,180,180]);expect(c.startedAt-s.createdAt).toBe(1000)
  expect(c.id).not.toBe(s.id);expect(c.recipeId).not.toBe(s.recipeId);expect(pairBefore['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
  expect(c).toMatchObject({doseG:s.doseG,waterG:s.waterG,steps:s.steps,waterPlan:s.waterPlan,waterSnapshot:s.waterSnapshot,beanId:s.beanId,beanRoastDate:s.beanRoastDate,grind:s.grind})
  const result=scenario==='unknown'?'unknown':scenario==='same'?'same':scenario==='worse'?'worse':'better'
  const onlyBitter=scenario==='bitter only'
  if(!onlyBitter){
    await chooseGoal(page,'Меньше сухости');await button(page,'Подтверждаю условия').click()
    const dryGroup=panel(page).getByRole('group',{name:/сухость.*исходной чашк/i})
    await dryGroup.getByRole('button',{name:result==='better'?'Меньше':result==='same'?'Так же':result==='unknown'?'Не знаю':'Больше',exact:true}).click();expect(await snapshot(page)).toEqual(pairBefore)
    await button(page,'Сохранить результат').click();await expect(page.getByRole('region',{name:'Сохранённый результат сравнения сухости',exact:true})).toContainText('Меньше сухости')
    const saved=await snapshot(page),dry=verifyOutcome(saved,s,c,'astringent',result);expect(saved).toEqual({...pairBefore,[dry.key]:dry.raw})
  }
  const withDry=await snapshot(page)
  if(scenario==='opposite goals'||onlyBitter){
    // Same exact pair, separately explicit opposing bitter verdict. A future
    // dry memory candidate must not use this genuine V1 result by proxy.
    await chooseGoal(page,'Меньше горечи');await button(page,'Подтверждаю условия').click()
    await panel(page).getByRole('group',{name:/горечь по сравнению с исходной чашкой/i}).getByRole('button',{name:'Больше',exact:true}).click()
    expect(await snapshot(page)).toEqual(withDry);await button(page,'Сохранить результат').click()
    await expect(page.getByRole('region',{name:'Сохранённый результат сравнения',exact:true})).toContainText('Меньше горечи')
    const mixed=await snapshot(page),bitter=verifyOutcome(mixed,s,c,'bitter','worse');expect(mixed).toEqual({...withDry,[bitter.key]:bitter.raw})
  }
  const afterOutcome=await snapshot(page),stored=outcomes(afterOutcome)
  expect(Object.keys(stored)).toHaveLength(scenario==='opposite goals'?2:1)
  await page.goto('/#/journal/'+s.id);await button(page,'Создать рецепт').click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const repeat=await snapshot(page),[repeatRecipe,...retained]=JSON.parse(repeat['brewmate.recipes.v1']!) as Recipe[]
  expect(JSON.stringify(retained)).toBe(afterOutcome['brewmate.recipes.v1']);expect(repeatRecipe.id).not.toBe(s.recipeId)
  expect(repeatRecipe).toMatchObject({tempC:93,doseG:s.doseG,waterG:s.waterG,grind:s.grind,steps:s.steps,waterPlan:s.waterPlan,beanId:s.beanId})
  const repeatKey='brewmate.trial-source.v1.'+repeatRecipe.id
  expect(repeat).toEqual({...afterOutcome,'brewmate.recipes.v1':repeat['brewmate.recipes.v1'],[repeatKey]:JSON.stringify([s.id,s.createdAt,'repeat'])})
  await brew();const before=await snapshot(page),[n,oldC,oldS]=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
  expect(JSON.stringify([oldC,oldS])).toBe(JSON.stringify([c,s]));expect(new Set([n.id,c.id,s.id]).size).toBe(3);expect(n.startedAt-c.createdAt).toBe(1000)
  expect(n).toMatchObject({recipeId:repeatRecipe.id,tempC:93,doseG:s.doseG,waterG:s.waterG,grind:s.grind,steps:s.steps,waterPlan:s.waterPlan,waterSnapshot:s.waterSnapshot,beanId:s.beanId,beanRoastDate:s.beanRoastDate,durationS:180,provenance:{fields:{durationS:{kind:'timer',clock:'app_wall_clock'}}}})
  expect(before).toEqual({...repeat,'brewmate.logs.v1':before['brewmate.logs.v1']});expect(outcomes(before)).toEqual(stored)
  if(!onlyBitter)verifyOutcome(before,s,c,'astringent',result);if(scenario==='opposite goals'||onlyBitter)verifyOutcome(before,s,c,'bitter','worse')
  await watch(page);await chooseGoal(page,'Меньше сухости')
  expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
  await writeFile(info.outputPath('before-reaffirmation.json'),JSON.stringify({s,c,n,before,memoryVisible:await memory(page).isVisible(),actualText:await panel(page).innerText()},null,2))
  await page.screenshot({path:info.outputPath('before-reaffirmation.png'),fullPage:true})
  if(onlyBitter){
    await expect(panel(page)).toContainText(/для сухости нет сохранённого результата/i)
    await expect(memory(page)).toHaveCount(0);await noMemoryAction(page);await noAutomaticPlan(page)
    await expect(panel(page).locator('details.taste-manual > summary')).toBeVisible()
    expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
    return
  }
  if(result==='same'||result==='unknown'){
    // An explicitly saved inconclusive report is not no history. No numerical
    // fallback, no actionable prior verdict, no writes or inferred improvement.
    await expect(panel(page)).toContainText(result==='same'?/(?:прошл|предыдущ|отметил|оценк).{0,130}(?:так же|без изменени|не изменил|не стала меньше)|(?:так же|без изменени|не изменил|не стала меньше).{0,130}(?:прошл|предыдущ|отметил|оценк)/i:/(?:прошл|предыдущ).{0,130}(?:не удалось сравнить|неясн)/i)
    await expect(panel(page)).not.toContainText('Не могу подтвердить сопоставимость с прошлым результатом')
    await noAutomaticPlan(page);await noMemoryAction(page)
    await expect(memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true})).toHaveCount(0)
    expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
    await page.screenshot({path:info.outputPath('explicit-inconclusive-no-action.png'),fullPage:true})
    return
  }
  const affirm=async(goal:'dry'|'bitter',direction:'better'|'worse')=>{
    await expect(memory(page)).toBeVisible({timeout:3000});await noAutomaticPlan(page);await noMemoryAction(page)
    await expect(memory(page)).toContainText(goal==='dry'?'Меньше сухости':'Меньше горечи')
    await expect(memory(page)).not.toContainText(goal==='dry'?/гореч/i:/сухост/i)
    const verdict=direction==='better'?'меньше':'больше',sense=goal==='dry'?'сухост(?:ь|и)':'гореч(?:ь|и)'
    // Require a real directional historical statement, not merely the goal
    // heading or CTA; allow either subject-first or direction-first phrasing.
    const historicalDirection=new RegExp(`(?:${sense}\\s+(?:стала\\s+)?${verdict}|${verdict}\\s+${sense})`,'i')
    await expect(memory(page).locator('p').filter({hasText:historicalDirection}).filter({hasText:/прошл|предыдущ|отметил|оценк/i}).first()).toBeVisible()
    await expect(memory(page)).toContainText(/93\s*→\s*92\s*°C/)
    const confirm=memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true});await expect(confirm).toBeVisible()
    expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
    await confirm.click()
    const action=button(page,direction==='better'?'Попробовать 92 °C':'Повторить 93 °C')
    await expect(action).toBeVisible();await expect(button(page,direction==='better'?'Повторить 93 °C':'Попробовать 92 °C')).toHaveCount(0)
    await expect(memory(page).locator('p').filter({hasText:historicalDirection}).filter({hasText:/прошл|предыдущ|отметил|оценк/i}).first()).toBeVisible()
    await expect(memory(page)).not.toContainText(goal==='dry'?/гореч/i:/сухост/i)
    await noAutomaticPlan(page);expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
    return action
  }
  let action=await affirm('dry',result)
  await page.screenshot({path:info.outputPath('dry-specific-after-reaffirmation.png'),fullPage:true})
  if(scenario==='better'){
    // Reopen the same N from persisted journal, not a second cup. A previous
    // transient affirmation is not durable and cannot expose the action.
    await unwatch(page);await page.reload();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    expect(await snapshot(page)).toEqual(before)
    await watch(page);await chooseGoal(page,'Меньше сухости')
    await expect(memory(page)).toBeVisible();await noMemoryAction(page);await noAutomaticPlan(page)
    expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
    await page.screenshot({path:info.outputPath('reopened-current-needs-affirmation.png'),fullPage:true})
    action=await affirm('dry','better')
  }
  if(scenario==='opposite goals'){
    await chooseGoal(page,'Меньше горечи');await affirm('bitter','worse')
    await chooseGoal(page,'Меньше сухости');action=await affirm('dry','better')
    // Same-tab stale child edit after affirmative choice, not a storage event.
    // Do not allow either generic fallback or stale exact recipe write.
    await unwatch(page);await page.evaluate(id=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows.find((row:{id:string})=>row.id===id).notes='QA · changed after reaffirmation';localStorage.setItem(key,JSON.stringify(rows))},c.id)
    const stale=await snapshot(page);expect(stale).toEqual({...before,'brewmate.logs.v1':stale['brewmate.logs.v1']})
    await watch(page);await action.click();await expect(panel(page).getByRole('alert')).toContainText('Сравнение изменилось')
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/);await noMemoryAction(page);await noAutomaticPlan(page)
    expect(await snapshot(page)).toEqual(stale);expect(await writes(page)).toEqual([])
    await unwatch(page);await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw!),before['brewmate.logs.v1'])
    expect(await snapshot(page)).toEqual(before);await noMemoryAction(page)
    return
  }
  if(scenario==='better'){
    // Known actual noncomparable report cannot reuse the historical dry result;
    // correcting it requires genuinely fresh confirmation, not auto-release.
    await button(page,'Слив: равномерно · изменить').click();await button(page,'Медленнее').click()
    await expect(memory(page)).toHaveCount(0);await noMemoryAction(page);await noAutomaticPlan(page)
    expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
    await button(page,'Слив: медленнее · изменить').click();await button(page,'Равномерно').click();action=await affirm('dry','better')
  }
  await unwatch(page);expect(await snapshot(page)).toEqual(before)
  await action.click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/);await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
  const after=await snapshot(page),[newRecipe,...old]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(JSON.stringify(old)).toBe(before['brewmate.recipes.v1']);expect(newRecipe.id).not.toBe(n.recipeId)
  expect(newRecipe).toMatchObject({tempC:result==='better'?92:93,doseG:n.doseG,waterG:n.waterG,grind:n.grind,steps:n.steps,waterPlan:n.waterPlan,beanId:n.beanId,beanRoastDate:n.beanRoastDate})
  const newKey='brewmate.trial-source.v1.'+newRecipe.id
  expect(after).toEqual({...before,'brewmate.recipes.v1':after['brewmate.recipes.v1'],[newKey]:JSON.stringify(result==='better'?[n.id,n.createdAt]:[n.id,n.createdAt,'repeat'])})
  expect(outcomes(after)).toEqual(stored)
  await page.screenshot({path:info.outputPath('explicit-N-linked-plan.png'),fullPage:true})
})
