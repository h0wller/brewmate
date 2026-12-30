import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot={id:'dryness-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'dryness-plan',title:'V60 · сухость',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}

for(const width of [320,390]) test('V60 dryness review is distinct and requires explicit comparable cups · '+width,async({page},info)=>{
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,water,lot})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan,water,lot})
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>decision.getByRole('button',{name,exact:true})
  const snapshot=()=>page.evaluate(()=>Object.fromEntries([...new Set([
    'brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1',
    ...Object.keys(localStorage).filter(key=>['brewmate.decision.v1.','brewmate.trial-source.v1.','brewmate.observation.','brewmate.temperature-outcome.'].some(prefix=>key.startsWith(prefix)))
  ])].sort().map(key=>[key,localStorage.getItem(key)])))
  const brew=async()=>{
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a')
    await page.clock.fastForward(1_000)
    await page.getByRole('button',{name:'Старт',exact:true}).click()
    await page.clock.fastForward(180_000)
    await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:/Записать в журнал/}).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  }
  const goal=async()=>{
    await button('Да').click();await button('Меньше сухости').click()
    const normal=button('Равномерно');if(await normal.isVisible())await normal.click()
  }
  const verdict=decision.getByRole('group',{name:/сухость.*исходной чашк/i})
  const noVerdict=async()=>{
    await expect(verdict).toHaveCount(0)
    for(const answer of ['Меньше','Так же','Больше','Не знаю'])await expect(button(answer)).toHaveCount(0)
  }
  const noNewPlan=async()=>{
    await expect(decision.locator('.guided-values')).toHaveCount(0)
    await expect(decision.getByText('Другая проба V60: температура или вливания',{exact:true})).toHaveCount(0)
    await expect(decision.getByRole('button',{name:/^Продолжить пробу ·/})).toHaveCount(0)
    await expect(button('Попробовать этот вариант')).toHaveCount(0)
    await expect(decision.getByRole('button',{name:/Попробовать.*°C|вернуться к исходному плану.*°C|повторить удачный план.*°C/i})).toHaveCount(0)
  }
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1_000)
  await brew();await goal()
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  const beforeTrial=await snapshot(),[source]=JSON.parse(beforeTrial['brewmate.logs.v1']!) as BrewLog[]
  await button('Попробовать этот вариант').click();await brew()
  const before=await snapshot(),[child,oldSource]=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
  const recipes=JSON.parse(before['brewmate.recipes.v1']!) as Recipe[]
  expect(recipes).toHaveLength(2);expect(JSON.stringify(oldSource)).toBe(JSON.stringify(source))
  expect(recipes.find(row=>row.id===plan.id)).toEqual(JSON.parse(beforeTrial['brewmate.recipes.v1']!)[0])
  expect(child.id).not.toBe(source.id);expect(child.recipeId).not.toBe(source.recipeId)
  expect(child.startedAt).toBeGreaterThan(source.createdAt)
  expect([source.durationS,child.durationS]).toEqual([180,180])
  expect([source.tempC,child.tempC]).toEqual([93,92])
  expect(child).toMatchObject({doseG:source.doseG,waterG:source.waterG,steps:source.steps,grind:source.grind,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:source.waterPlan,waterSnapshot:source.waterSnapshot})
  expect(source.waterSnapshot).toEqual(water);expect(source.beanId).toBe(lot.id);expect(source.grind?.grinder).toEqual(grinder)
  expect(before['brewmate.trial-source.v1.'+child.recipeId]).toBe(JSON.stringify([source.id,source.createdAt]))
  expect(before['brewmate.extraction-records.v1']).toBeNull()
  expect(Object.keys(before).filter(key=>key.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  await goal();await noNewPlan();await noVerdict()
  expect(await snapshot()).toEqual(before)
  // Capture actual baseline fallback if present without requiring it to remain:
  // the normative acceptance below must fail until dryness has its own review.
  const unsupported=decision.getByText('Для этой цели результат прошлой пробы неизвестен. Выбери изменение вручную.',{exact:true})
  await writeFile(info.outputPath('comparison-before-answer.json'),JSON.stringify({source,child,before,unsupportedVisible:await unsupported.isVisible(),decisionText:await decision.innerText()},null,2))
  await page.screenshot({path:info.outputPath('comparison-before-answer.png'),fullPage:true})
  await expect(button('Подтверждаю условия')).toBeVisible({timeout:3000})
  await expect(button('Не могу подтвердить условия')).toBeVisible()
  await expect(decision.getByText(/сухост/i).first()).toBeVisible()
  await button('Не могу подтвердить условия').click();await noVerdict();await noNewPlan()
  expect(await snapshot()).toEqual(before)
  await button('Подтверждаю условия').click()
  await expect(verdict).toBeVisible()
  await expect(decision.getByRole('group',{name:/горечь по сравнению с исходной чашкой/i})).toHaveCount(0)
  await expect(decision.getByRole('heading',{name:/сухост/i})).toBeVisible()
  for(const answer of ['Меньше','Так же','Больше','Не знаю']){
    const choice=verdict.getByRole('button',{name:answer,exact:true})
    await choice.click();await expect(choice).toHaveAttribute('aria-pressed','true')
    await expect(verdict.getByRole('button',{pressed:true})).toHaveCount(1)
    await noNewPlan();expect(await snapshot()).toEqual(before)
    await page.screenshot({path:info.outputPath(`dryness-${answer}.png`),fullPage:true})
  }
  expect(await snapshot()).toEqual(before)
  // Skip is not a recorded unknown or a verdict; manual remains available.
  await button('Не сравнивать сейчас').click();await noVerdict();await noNewPlan()
  await expect(decision.locator('details.taste-manual > summary')).toBeVisible()
  expect(await snapshot()).toEqual(before)
  await button('Сравнить снова').click();await noVerdict()
  await button('Подтверждаю условия').click();await expect(verdict).toBeVisible()
  await expect(verdict.getByRole('button',{pressed:true})).toHaveCount(0)
  // Actual reachable native controls in both interface modes, not forced CSS.
  await verdict.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  for(const answer of ['Меньше','Так же','Больше','Не знаю']){
    const choice=verdict.getByRole('button',{name:answer,exact:true})
    const target=await choice.evaluate(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {h:r.height,w:r.width,hit:!!hit&&el.contains(hit)}})
    expect(target.h).toBeGreaterThanOrEqual(44);expect(target.w).toBeGreaterThanOrEqual(44);expect(target.hit).toBe(true)
  }
  await page.screenshot({path:info.outputPath('dryness-verdict-viewport.png')})
  // A recognized link lost in this same tab must not revive the initial
  // generic numeric suggestion, even if the user had selected a verdict.
  await verdict.getByRole('button',{name:'Меньше',exact:true}).click()
  await expect(verdict.getByRole('button',{name:'Меньше',exact:true})).toHaveAttribute('aria-pressed','true')
  const linkKey='brewmate.trial-source.v1.'+child.recipeId
  await page.evaluate(key=>localStorage.removeItem(key),linkKey)
  const expectedLost={...before};delete expectedLost[linkKey]
  expect(await snapshot()).toEqual(expectedLost)
  await verdict.getByRole('button',{name:'Больше',exact:true}).click()
  await expect(decision.getByRole('alert')).toContainText('Сравнение изменилось')
  await noVerdict();await noNewPlan();expect(await snapshot()).toEqual(expectedLost)
  await expect(decision.locator('details.taste-manual > summary')).toBeVisible()
  await page.evaluate(({key,raw})=>localStorage.setItem(key,raw!),{key:linkKey,raw:before[linkKey]})
  expect(await snapshot()).toEqual(before);await noVerdict();await noNewPlan()
  // Refresh through the real optional flow control, then require a fresh
  // comparable-conditions attestation, not automatic restoration of the verdict.
  await button('Слив: равномерно · изменить').click();await button('Равномерно').click()
  await expect(button('Подтверждаю условия')).toBeVisible();await noVerdict();await noNewPlan()
  await button('Подтверждаю условия').click();await expect(verdict).toBeVisible()
  await expect(verdict.getByRole('button',{pressed:true})).toHaveCount(0)
  expect(await snapshot()).toEqual(before)
  // Same-tab raw edit (no storage event), source at 320 / child at 390.
  await page.evaluate(id=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows.find((row:BrewLog)=>row.id===id).notes='QA · changed after explicit confirmation';localStorage.setItem(key,JSON.stringify(rows))},width===320?source.id:child.id)
  const changed=await snapshot()
  expect(changed).toEqual({...before,'brewmate.logs.v1':changed['brewmate.logs.v1']})
  await verdict.getByRole('button',{name:'Меньше',exact:true}).click()
  await expect(decision.getByRole('alert')).toContainText('Сравнение изменилось')
  await noVerdict();await noNewPlan();expect(await snapshot()).toEqual(changed)
  // Exact-byte restoration never resurrects the transient choice or saves it.
  await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw!),before['brewmate.logs.v1'])
  expect(await snapshot()).toEqual(before);await noVerdict()
})
