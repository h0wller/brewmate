import {readFile,writeFile} from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const study = process.env.VITE_BM_RECIPE_STUDY === '1'
const grinder = {id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const plan: Recipe = { id: 'timing-plan', title: 'План V60 · время', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  grind: { size: 'medium', grinder, setting:'24 клика' }, createdAt: 1,
  steps: [{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}] }

for (const timing of ['late', 'ordinary', 'paused'] as const) test(`Enso takes account of ${timing} V60 timer`, async ({page},info) => {
  await page.setViewportSize({width:timing==='ordinary'?390:320,height:844})
  await page.addInitScript(value => {
    if (sessionStorage.getItem('timing-seeded')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([value]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:value.grind?.grinder,calibration:{}}))
    sessionStorage.setItem('timing-seeded','true')
  }, plan)
  await page.goto('/#/recipes')
  const notice = page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install()
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  if (timing === 'paused') {
    await page.clock.fastForward(30_000)
    await page.getByRole('button',{name:'Пауза',exact:true}).click()
    await page.clock.fastForward(600_000)
    await page.getByRole('button',{name:'Продолжить',exact:true}).click()
    await page.clock.fastForward(151_000)
  } else await page.clock.fastForward(timing === 'late' ? 780_000 : 181_000)
  await page.screenshot({path:info.outputPath('timer.png'),fullPage:true})
  await page.getByRole('button',{name:/Записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const raw = () => page.evaluate(() => localStorage.getItem('brewmate.logs.v1')!)
  const saved = await raw()
  const cup = (JSON.parse(saved) as BrewLog[])[0]
  const expected = timing === 'late' ? 780 : 180
  expect(Math.abs(cup.durationS - expected)).toBeLessThanOrEqual(2)
  expect(cup.provenance?.fields?.durationS).toMatchObject({kind:'timer',clock:'app_wall_clock'})
  if (timing==='ordinary') {
    const disclosure=page.getByText('Измерения TDS и EY',{exact:true})
    if(await disclosure.isVisible())await disclosure.click()
    const add=page.getByRole('button',{name:'Добавить замер',exact:true})
    if(await add.isVisible())await add.click()
    await page.getByLabel('TDS напитка, %',{exact:true}).fill('1,3')
    const calculate=page.getByText(/^Рассчитать EY/)
    if(!(await page.getByLabel('Фактическая доза, г (необязательно)',{exact:true}).isVisible()))await calculate.click()
    await page.getByLabel('Фактическая доза, г (необязательно)',{exact:true}).fill('15')
    await page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('225')
    await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
    await expect(page.getByRole('status').filter({hasText:/^Замер сохранён на устройстве\.$/})).toBeVisible()
  }
  const measurementBefore=await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))
  if (timing==='ordinary') expect(measurementBefore).not.toBeNull()
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await page.screenshot({path:info.outputPath('advice.png'),fullPage:true})
  console.log(timing,cup.durationS,await decision.innerText())
  if (timing === 'late') {
    await expect(decision.getByRole('button',{name:'Повторить исходный план'})).toHaveCount(0)
    await expect(decision.getByRole('group',{name:'Когда остановили таймер'})).toBeVisible()
    await expect(decision.getByRole('group',{name:'Что было на самом деле'})).toHaveCount(0)
    const clockText=(seconds:number)=>`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`
    await expect(decision.getByText(`Таймер ${clockText(cup.durationS)} · план 3:00 · сверх плана +${clockText(cup.durationS-180)}.`,{exact:true})).toBeVisible()
    await decision.getByText('План, фактические вливания и история',{exact:true}).click()
    await expect(decision.getByText(/Плановых вливаний: 3.*не подтверждает/)).toBeVisible()
    await decision.getByText('План, фактические вливания и история',{exact:true}).click()
    await expect(decision.getByRole('button',{name:'Попробовать этот вариант'})).toHaveCount(0)
    const flow=decision.getByRole('group',{name:'Что было на самом деле'})
    const finish=decision.getByRole('group',{name:'Когда остановили таймер'})
    await finish.getByRole('button',{name:'Таймер остался включён'}).click()
    await expect(decision.getByText(/фактическое время не подтверждено/)).toBeVisible()
    await expect(decision.getByRole('button',{name:'Повторить исходный план'})).toBeVisible()
    const decisionKey='brewmate.decision.v1.'+JSON.stringify([cup.id,cup.createdAt])
    // Same-document stale decision: the explicit repeat must still reread storage.
    await page.evaluate(key=>localStorage.setItem(key,'Не повторять'),decisionKey)
    await decision.getByRole('button',{name:'Повторить исходный план'}).click()
    await expect(decision.getByText('Проверь текущую отметку чашки. Повтор не создан.')).toBeVisible()
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(1)
    await page.evaluate(key=>localStorage.removeItem(key),decisionKey)
    await decision.getByRole('button',{name:'Таймер: остался включён · изменить'}).click()
    await finish.getByRole('button',{name:'Закончил вместе с чашкой'}).click()
    await flow.getByRole('button',{name:'Медленнее'}).click()
    await expect(decision.getByText(/Крепость, горечь, сухость и кислотность/)).toBeVisible()
    await decision.locator('.guided-goal-choice > summary').click()
    await decision.getByRole('button',{name:'Меньше горечи',exact:true}).click()
    await expect(decision.getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toBeVisible()
    await expect(decision.getByRole('button',{name:study?'Заварить пробу':'Заварить пробу · помол крупнее',exact:true})).toBeDisabled()
    await page.screenshot({path:info.outputPath('confirmed-slow-bitter.png'),fullPage:true})
    // Even the directional proposal must not create a recipe from an inferred setting.
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(1)
    expect(await raw()).toBe(saved)
    await decision.getByLabel('Настройка для пробного помола').fill('26 кликов')
    await decision.getByRole('button',{name:study?'Заварить пробу':'Заварить пробу · помол крупнее',exact:true}).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    const recipes = await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]') as Recipe[])
    expect(recipes).toHaveLength(2)
    expect(recipes.find(value=>value.id!==plan.id)).toMatchObject({doseG:plan.doseG,waterG:plan.waterG,tempC:plan.tempC,steps:plan.steps,grind:{...plan.grind,setting:'26 кликов'}})
    await page.screenshot({path:info.outputPath('explicit-grind-trial.png'),fullPage:true})
  } else {
    await expect(decision.getByRole('button',{name:'Попробовать этот вариант'})).toBeVisible()
    await expect(decision.locator('.guided-values')).toContainText(/14[.,]3 г/)
    await decision.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Равномерно'}).click()
    const panel=decision.getByText('Другая проба V60: температура или вливания',{exact:true})
    await panel.click()
    if(timing==='ordinary') {
      await expect(decision.getByText('Замер TDS 1,3% (вручную) · EY 19,5%. Не вывод о вкусе.',{exact:true})).toBeVisible()
      await decision.getByRole('button',{name:'Меньше вливаний',exact:true}).click()
      await expect(decision.getByText('Целевые вливания: 3 → 2',{exact:true})).toBeVisible()
      await decision.getByText('Точные новые окна плана',{exact:true}).click()
      await expect(decision.getByRole('list',{name:'Точные новые окна плана'})).toBeVisible()
      await expect(decision.getByRole('list',{name:'Точные новые окна плана'}).getByRole('listitem')).toHaveCount(2)
      await decision.getByRole('button',{name:'Отменить выбор',exact:true}).click()
      expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(1)
      await decision.getByRole('button',{name:'Больше вливаний',exact:true}).click()
      await expect(decision.getByText('Целевые вливания: 3 → 4',{exact:true})).toBeVisible()
      await decision.getByText('Точные новые окна плана',{exact:true}).click()
      await expect(decision.getByRole('list',{name:'Точные новые окна плана'})).toBeVisible()
      await expect(decision.getByRole('list',{name:'Точные новые окна плана'}).getByRole('listitem')).toHaveCount(4)
    } else {
      await decision.getByRole('button',{name:'Температура −1 °C',exact:true}).click()
      await expect(decision.getByText('Плановая температура: 93 → 92 °C.',{exact:true})).toBeVisible()
    }
    await page.screenshot({path:info.outputPath('explicit-experiment-preview.png'),fullPage:true})
    expect(await raw()).toBe(saved)
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(1)
    await decision.getByRole('button',{name:'Создать выбранную пробу',exact:true}).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    const recipes = await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]') as Recipe[])
    const child=recipes.find(value=>value.id!==plan.id)!
    expect(child).toMatchObject({doseG:plan.doseG,waterG:plan.waterG,tempC:timing==='paused'?92:93,grind:plan.grind})
    if(timing==='ordinary') expect(child.steps.map(step=>[step.duration,step.pourTo])).toEqual([[45,45],[45,150],[45,200],[45,250]])
    else expect(child.steps).toEqual(plan.steps)
    expect(await page.evaluate(id=>JSON.parse(localStorage.getItem('brewmate.trial-source.v1.'+id)??'null'),child.id)).toEqual([cup.id,cup.createdAt])
    await page.screenshot({path:info.outputPath('explicit-experiment-saved.png'),fullPage:true})
    await page.goto('/#/journal/'+cup.id)
    await expect(decision.getByRole('button',{name:/Продолжить пробу/})).toBeVisible()
  }
  expect(await raw()).toBe(saved)
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(measurementBefore)
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(2)
})


test('legacy duration without timer provenance is not asserted as factual', async ({page},info) => {
  await page.setViewportSize({width:320,height:844})
  const legacy:BrewLog={...plan,id:'legacy-cup',recipeId:plan.id,startedAt:1,createdAt:780001,durationS:780}
  await page.addInitScript(cup => {
    if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
  },legacy)
  await page.goto('/#/journal/legacy-cup')
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await expect(decision.getByText('Фактическое время не подтверждено. Время по плану не считаю фактом.')).toBeVisible()
  await expect(decision.getByText(/сверх плана/)).toHaveCount(0)
  await expect(decision.getByRole('group',{name:'Что было на самом деле'})).toBeVisible()
  if(study) await expect(decision.getByRole('heading',{name:'Как шёл слив после последнего вливания?'})).toHaveAttribute('data-enso-target','')
  await page.screenshot({path:info.outputPath('unknown-timing.png'),fullPage:true})
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(0)
})


test('current cup revision invalidates flow observation and explicit preview',async({page,context})=>{
  const anchor={...plan,id:'revision-cup',recipeId:plan.id,startedAt:1,createdAt:780001,durationS:780}
  const fields={durationS:{kind:'timer',clock:'app_wall_clock',capturedAtMs:780001},...Object.fromEntries(['method','doseG','waterG','tempC','steps','grind'].map(key=>[key,{kind:'recipe_snapshot',recipeId:plan.id,capturedAtMs:780001}]))}
  const cup={...anchor,provenance:{version:1,fields}}
  await page.addInitScript(({cup,grinder})=>{if(!localStorage.getItem('brewmate.logs.v1'))localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))},{cup,grinder})
  await page.goto('/#/journal/revision-cup')
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Меньше горечи',exact:true}).click()
  const flow=decision.getByRole('group',{name:'Что было на самом деле'})
  await decision.getByRole('group',{name:'Когда остановили таймер'}).getByRole('button',{name:'Закончил вместе с чашкой'}).click()
  await flow.getByRole('button',{name:'Медленнее'}).click()
  await expect(decision.getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toBeVisible()
  const other=await context.newPage();await other.goto('/#/journal')
  await other.evaluate(()=>{const rows=JSON.parse(localStorage.getItem('brewmate.logs.v1')!);rows[0].updatedAt=Date.now();rows[0].provenance.fields.steps={kind:'user_edited',capturedAtMs:Date.now()};localStorage.setItem('brewmate.logs.v1',JSON.stringify(rows))})
  // The UI can still hold the old log prop. A live read must veto its advice.
  await expect(decision.getByText('Исходная чашка изменилась. Обнови журнал перед пробой.')).toBeVisible()
  await expect(decision.getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toHaveCount(0)
  if(study) {
    await expect(decision.locator('[data-enso-target]')).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Enso: перейти к текущей подсказке'})).toHaveCount(0)
  }
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(0)
  await other.close()
  await page.reload()
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Меньше горечи',exact:true}).click()
  await expect(decision.getByText(/План на момент варки не подтверждён/)).toBeVisible()
  await expect(flow.getByRole('button',{name:'Медленнее'})).toHaveAttribute('aria-pressed','false')
})

test.describe('Enso follows the real timing clarification',()=>{
  test.use({hasTouch:true,serviceWorkers:'block'})
  for(const width of [320,390]) test('13-minute cup redirects focus between existing questions · '+width,async({page},info)=>{
    test.skip(!study,'Recipe32 living Enso only')
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(value=>{
      if(sessionStorage.getItem('timing-cue-seeded'))return
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify([value]))
      localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:value.grind?.grinder,calibration:{}}))
      sessionStorage.setItem('timing-cue-seeded','true')
    },plan)
    await page.goto('/#/recipes')
    const notice=page.getByRole('button',{name:'Понятно',exact:true})
    if(await notice.isVisible())await notice.click()
    await page.getByText(plan.title,{exact:true}).click()
    await page.clock.install()
    await page.getByRole('button',{name:'Старт',exact:true}).click()
    await page.clock.fastForward(780_000)
    await page.getByRole('button',{name:/Записать в журнал/}).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const raw=()=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage)))
    const saved=await raw()
    const cup=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!)[0] as BrewLog)
    expect(Math.abs(cup.durationS-780)).toBeLessThanOrEqual(2)
    expect(cup.provenance?.fields?.durationS).toMatchObject({kind:'timer',clock:'app_wall_clock'})
    const decision=page.getByRole('region',{name:'Быстрая оценка'})
    const actor=page.locator('[data-living-enso]')
    const dock=page.getByRole('button',{name:'Enso: перейти к текущей подсказке'})
    const scrollAway=()=>page.evaluate(()=>window.scrollTo(0,0))
    const focusQuestion=async(name:string,capture:string)=>{
      const heading=decision.getByRole('heading',{name,exact:true})
      await expect(heading).toHaveAttribute('data-enso-target','')
      await expect(decision.locator('[data-enso-target]')).toHaveCount(1)
      await scrollAway()
      // Compact content can put the question on-screen at the top on 390 px.
      // Exercise the real unreachable state using the opposite scroll, or the
      // user's evidence disclosure; don't require a dock for a visible cue.
      const headingVisible=()=>heading.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})
      if(await headingVisible()) await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
      let expandedEvidence=false
      if(await headingVisible()) {
        const details=decision.getByText('План, фактические вливания и история',{exact:true})
        if(!await details.evaluate(el=>(el.parentElement as HTMLDetailsElement).open)) {await details.click();expandedEvidence=true}
        await scrollAway()
      }
      await expect(dock).toBeVisible()
      const before=await raw()
      if(width===320)await dock.tap()
      else {await dock.focus();await dock.press('Enter')}
      await expect(heading).toBeFocused()
      await expect(heading).toBeInViewport({ratio:1})
      expect(await raw()).toBe(before)
      await expect(actor).toHaveCount(1)
      await expect(actor).toHaveAttribute('aria-hidden','true')
      await expect(actor).toHaveAttribute('data-enso-placement','anchor')
      const frame=await actor.evaluate(el=>{
        const ring=el.querySelector('.ring-core')!.getBoundingClientRect()
        const legs=el.querySelector('#walking-legs')!.getBoundingClientRect()
        const nav=document.querySelector('.tabs.bmux-live-tabs')!.getBoundingClientRect()
        const controls=Array.from(document.querySelectorAll('button:not([disabled]),a[href],input,select')).filter(x=>!x.closest('details:not([open]),[hidden]')||x.matches('summary')).map(x=>({r:x.getBoundingClientRect(),name:x.textContent?.trim().slice(0,40)||x.getAttribute('aria-label')||x.tagName}))
        const overlaps=(a:DOMRect,b:DOMRect)=>a.width>0&&a.height>0&&a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5
        return {fits:[ring,legs].every(r=>!r.width||(r.left>=-.5&&r.right<=innerWidth+.5&&r.top>=-.5&&r.bottom<=nav.top+.5)),
          ringOnControl:controls.filter(({r})=>overlaps(ring,r)||overlaps(legs,r)).map(({name,r})=>({name,rect:r.toJSON()})),ring:ring.toJSON(),legs:legs.toJSON()}
      })
      await page.screenshot({path:info.outputPath(capture+'.png')})
      expect(frame.fits,JSON.stringify(frame)).toBe(true)
      expect(frame.ringOnControl,JSON.stringify(frame)).toEqual([])
      if(expandedEvidence) await decision.getByText('План, фактические вливания и история',{exact:true}).click()
    }
    await decision.getByRole('button',{name:'Да',exact:true}).click()
    await decision.getByRole('button',{name:'Меньше крепости',exact:true}).click()
    await focusQuestion('Таймер закончили вместе с завариванием или он работал дальше?','finish-focused')
    const finish=decision.getByRole('group',{name:'Когда остановили таймер'})
    await expect(finish.getByRole('button',{name:'Закончил вместе с чашкой'})).toHaveAttribute('aria-pressed','false')
    await expect(decision.getByRole('button',{name:'Попробовать этот вариант'})).toHaveCount(0)
    await finish.getByRole('button',{name:'Закончил вместе с чашкой'}).click()
    await focusQuestion('Как шёл слив после последнего вливания?','flow-focused')
    const flow=decision.getByRole('group',{name:'Что было на самом деле'})
    await expect(flow.getByRole('button',{name:'Медленнее'})).toHaveAttribute('aria-pressed','false')
    await flow.getByRole('button',{name:'Медленнее'}).click()
    await expect(decision.locator('[data-enso-target]')).toHaveCount(0)
    await expect(dock).toHaveCount(0)
    await decision.locator('.guided-goal-choice > summary').click()
    await decision.getByRole('button',{name:'Меньше горечи',exact:true}).click()
    await focusQuestion('Попробуй помол чуть крупнее','proposal-focused')
    await decision.getByRole('button',{name:'Не сейчас',exact:true}).click()
    await expect(decision.locator('[data-enso-target]')).toHaveCount(0)
    await expect(dock).toHaveCount(0)
    await expect(actor).toHaveCount(1)
    expect(await raw()).toBe(saved)
  })
})

test('pending pour resume rechecks the anchored source revision in either tab', async ({page,context},info)=>{
  const cup:BrewLog={...plan,id:'pending-anchor',recipeId:plan.id,startedAt:1,createdAt:180001,durationS:180}
  cup.provenance={version:1,fields:{durationS:{kind:'timer',clock:'app_wall_clock',capturedAtMs:180001},...Object.fromEntries(['method','doseG','waterG','tempC','steps','grind'].map(key=>[key,{kind:'recipe_snapshot',recipeId:plan.id,capturedAtMs:180001}]))}}
  const child:Recipe={...plan,id:'pending-pour',title:'Проба · '+plan.title,createdAt:180002,steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:45,pourTo:200,note:'Влить воду до целевого веса'},{duration:45,pourTo:250,note:'Влить воду до целевого веса'}]}
  await page.addInitScript(({cup,child,plan,grinder})=>{
    if(localStorage.getItem('brewmate.logs.v1'))return
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan,child]))
    localStorage.setItem('brewmate.trial-source.v1.'+child.id,JSON.stringify([cup.id,cup.createdAt]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
  },{cup,child,plan,grinder})
  const route='/#/journal/'+cup.id
  await page.goto(route)
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  const pending=decision.getByRole('button',{name:/Продолжить пробу ·/})
  await expect(pending).toBeVisible()
  await pending.click()
  await expect(page).toHaveURL(/#\/brew\/pending-pour$/)
  await page.goto(route)
  await expect(pending).toBeVisible()
  const mutation=()=>{const rows=JSON.parse(localStorage.getItem('brewmate.logs.v1')!);rows[0].provenance.fields.steps={kind:'user_edited',capturedAtMs:180002};localStorage.setItem('brewmate.logs.v1',JSON.stringify(rows))}
  const persisted=()=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage)))
  // Same tab does not receive a storage event: click must read the source again.
  await page.evaluate(mutation)
  const stale=await persisted()
  await pending.click()
  await expect(page).toHaveURL(/#\/journal\/pending-anchor$/)
  await expect(decision.getByText('Исходная чашка изменилась. Обнови журнал перед продолжением.')).toBeVisible()
  expect(await persisted()).toBe(stale)
  await page.evaluate(cup=>localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup])),cup)
  await page.reload()
  await expect(pending).toBeVisible()
  // Another tab modifies only provenance, not ID, timestamps or projected plan.
  const other=await context.newPage();await other.goto('/#/journal');await other.evaluate(mutation)
  const staleOther=await persisted()
  await expect(pending).toHaveCount(0)
  await expect(decision.getByText('Исходная чашка изменилась. Обнови журнал перед пробой.')).toBeVisible()
  await expect(page).toHaveURL(/#\/journal\/pending-anchor$/)
  expect(await persisted()).toBe(staleOther)
  await page.screenshot({path:info.outputPath('pending-source-revised.png'),fullPage:true})
  await other.close()
})

test('one eligible measurement among opaque records remains explicitly selectable',async({page,context},info)=>{
  const cup:BrewLog={...plan,id:'mixed-measurements',recipeId:plan.id,startedAt:1,createdAt:180001,durationS:180}
  const record={version:1,id:'valid-measurement',logId:cup.id,cupAnchor:{createdAt:cup.createdAt,startedAt:cup.startedAt},measurement:{version:1,selectedReadingIndex:0,readings:[{source:'manual',instrument:'difluid-r2',tdsPercent:1.3,recordedAtMs:180501}],actualDryDose:{source:'user_reported',grams:15,recordedAtMs:180101},beverageMass:{source:'user_reported',grams:225,recordedAtMs:180201}}}
  const opaque={...record,id:'opaque-measurement',measurement:{version:99,future:true}}
  await page.addInitScript(({cup,record,opaque})=>{
    if(localStorage.getItem('brewmate.logs.v1'))return
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
    localStorage.setItem('brewmate.extraction-records.v1',JSON.stringify([record,opaque]))
  },{cup,record,opaque})
  await page.goto('/#/journal/'+cup.id)
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Меньше крепости',exact:true}).click()
  const chooser=decision.getByLabel('Замер для анализа')
  await expect(chooser).toHaveValue('')
  await expect(chooser.locator('option')).toHaveCount(2)
  await expect(decision.getByText(/Замер TDS/)).toHaveCount(0)
  const before=await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))
  await chooser.selectOption(record.id)
  await expect(decision.getByText('Замер TDS 1,3% (вручную) · EY 19,5%. Не вывод о вкусе.',{exact:true})).toBeVisible()
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(before)
  await page.screenshot({path:info.outputPath('one-eligible-selected.png'),fullPage:true})
  await chooser.selectOption('')
  await expect(decision.getByText(/Замер TDS/)).toHaveCount(0)
  const other=await context.newPage();await other.goto('/#/journal')
  await other.evaluate(opaque=>localStorage.setItem('brewmate.extraction-records.v1',JSON.stringify([opaque,{...opaque,id:'opaque-other'}])),opaque)
  await expect(decision.getByText('Подтверждённого замера для анализа нет.')).toBeVisible()
  await expect(chooser).toHaveCount(0)
  await expect(decision.getByText(/Замер TDS/)).toHaveCount(0)
  await page.screenshot({path:info.outputPath('no-eligible-measurement.png'),fullPage:true})
  await other.close()
})

test('normal actual V60 flow and bitter goal offer one explicit temperature trial',async({page},info)=>{
  await page.addInitScript(plan=>{if(!localStorage.getItem('brewmate.recipes.v1'))localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))},plan)
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(181_000)
  await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const saved=await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1')!)
  const cup=(JSON.parse(saved) as BrewLog[])[0]
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Мягче кислотность',exact:true}).click()
  const acidity=decision.getByText('Кислота резкая, как лимон, или мягкая, как ягоды?',{exact:true})
  await expect(acidity).toHaveCount(0)
  await decision.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Равномерно'}).click()
  await expect(acidity).toBeVisible()
  await expect(decision.getByRole('group',{name:'Что было на самом деле'})).toHaveCount(0)
  await decision.getByRole('button',{name:'Резкая',exact:true}).click()
  await expect(decision.getByRole('heading',{name:'Попробуй воду чуть горячее'})).toBeVisible()
  await expect(decision.locator('.guided-values')).toContainText('94 °C')
  await decision.locator('.guided-goal-choice > summary').click()
  await decision.getByRole('button',{name:'Меньше горечи',exact:true}).click()
  await expect(decision.getByRole('heading',{name:'Попробуй воду чуть прохладнее'})).toBeVisible()
  await expect(decision.locator('.guided-values')).toContainText('93 °C')
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await expect(decision.getByText(/−1 °C по плану — пробная гипотеза/).filter({visible:true})).toBeVisible()
  await page.screenshot({path:info.outputPath('temperature-hypothesis.png'),fullPage:true})
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]').length)).toBe(1)
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(saved)
  await decision.getByRole('button',{name:'Попробовать этот вариант'}).click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const recipes=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]') as Recipe[])
  expect(recipes).toHaveLength(2)
  const child=recipes.find(recipe=>recipe.id!==plan.id)!
  expect(child).toMatchObject({doseG:plan.doseG,waterG:plan.waterG,tempC:92,steps:plan.steps,grind:plan.grind})
  expect(await page.evaluate(id=>JSON.parse(localStorage.getItem('brewmate.trial-source.v1.'+id)??'null'),child.id)).toEqual([cup.id,cup.createdAt])
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(saved)
})

test('major early V60 timer asks before suggesting changes and repeats only the original plan', async ({page},info) => {
  await page.setViewportSize({width:320,height:844})
  await page.addInitScript(value => {
    if (sessionStorage.getItem('early-timing-seeded')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([value]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:value.grind?.grinder,calibration:{}}))
    sessionStorage.setItem('early-timing-seeded','true')
  }, plan)
  await page.goto('/#/recipes')
  const notice = page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install()
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.clock.fastForward(30_000)
  await page.getByRole('button',{name:'Пауза',exact:true}).click()
  await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const raw = (key:string)=>page.evaluate(k=>localStorage.getItem(k),key)
  const journalBefore=await raw('brewmate.logs.v1')
  const recipesBefore=await raw('brewmate.recipes.v1')
  const cup=(JSON.parse(journalBefore!) as BrewLog[])[0]
  expect(Math.abs(cup.durationS-30)).toBeLessThanOrEqual(2)
  expect(cup.provenance?.fields?.durationS).toMatchObject({kind:'timer',clock:'app_wall_clock'})
  const observationKey='brewmate.observation.v1.'+JSON.stringify([cup.id,cup.createdAt,cup.startedAt])
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  await decision.getByRole('button',{name:'Да',exact:true}).click()
  await decision.getByRole('button',{name:'Меньше крепости',exact:true}).click()
  await expect(decision.getByRole('group',{name:'Когда остановили таймер'})).toBeVisible()
  await page.screenshot({path:info.outputPath('early-before-answer.png'),fullPage:true})
  console.log('early recorded timer',cup.durationS,await decision.innerText())
  const noTrial=async()=>{
    await expect(decision.getByRole('button',{name:'Попробовать этот вариант'})).toHaveCount(0)
    await expect(decision.getByText('Другая проба V60: температура или вливания',{exact:true})).toHaveCount(0)
    await expect(decision.locator('.guided-values')).toHaveCount(0)
    expect(await raw('brewmate.recipes.v1')).toBe(recipesBefore)
    expect(await raw('brewmate.logs.v1')).toBe(journalBefore)
    expect(await raw(observationKey)).toBeNull()
    await expect(decision.getByText('Настроить вручную',{exact:true})).toBeVisible()
  }
  await noTrial()
  await expect(decision.getByRole('button',{name:'Повторить исходный план'})).toHaveCount(0)
  const finish=decision.getByRole('group',{name:'Когда остановили таймер'})
  await finish.getByRole('button',{name:'Не могу подтвердить'}).click()
  await noTrial()
  await expect(decision.getByRole('button',{name:'Повторить исходный план'})).toBeVisible()
  await decision.getByRole('button',{name:'Таймер: не подтверждено · изменить'}).click()
  await finish.getByRole('button',{name:'Закончил вместе с чашкой'}).click()
  await expect(decision.getByRole('group',{name:'Что было на самом деле'})).toBeVisible()
  await noTrial()
  await expect(decision.getByRole('button',{name:'Повторить исходный план'})).toBeVisible()
  await page.screenshot({path:info.outputPath('early-confirmed-baseline.png'),fullPage:true})
  await decision.getByRole('button',{name:'Повторить исходный план'}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const recipes=JSON.parse((await raw('brewmate.recipes.v1'))!) as Recipe[]
  expect(recipes).toHaveLength(2)
  expect(recipes.find(r=>r.id!==plan.id)).toMatchObject({doseG:plan.doseG,waterG:plan.waterG,tempC:plan.tempC,steps:plan.steps,grind:plan.grind})
  expect(await raw('brewmate.logs.v1')).toBe(journalBefore)
})

for (const outcome of ['Больше', 'Меньше', 'skip', 'stale-source', 'stale-child'] as const) test(`V60 bitterness review · ${outcome}`, async ({ page }, info) => {
  await page.setViewportSize({ width: outcome === 'Больше' ? 320 : 390, height: 844 })
  const water = { name: 'Профиль A', gh: 60, alkalinity: 30, tds: 100 }
  const lot = { id: 'lot', name: 'Кения', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
  await page.addInitScript(({ plan, water, lot }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...water, id: 'a' }]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: plan.grind?.grinder, calibration: {} }))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...plan, beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water }]))
  }, { plan, water, lot })
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  const button = (name: string) => decision.getByRole('button', { name, exact: true })
  const raw = () => page.evaluate(() => ({
    journal: localStorage.getItem('brewmate.logs.v1')!, recipes: localStorage.getItem('brewmate.recipes.v1')!,
    related: Object.fromEntries(Object.keys(localStorage).filter(key=>['brewmate.extraction-records.v1','brewmate.deleted.v1'].includes(key) || key.startsWith('brewmate.trial-source.v1.') || key.startsWith('brewmate.observation.') || key.startsWith('brewmate.decision.v1.')).sort().map(key=>[key, localStorage.getItem(key)])),
  }))
  const brew = async () => {
    await page.getByRole('combobox', { name: /Вода для этой чашки/ }).selectOption('profile:a')
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    await page.clock.fastForward(180_000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page).toHaveURL(/#\/journal\/.+/)
    await button('Да').click()
    await button('Меньше горечи').click()
    await button('Равномерно').click()
  }
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно' })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click()
  await page.clock.install()
  await brew()
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await button('Попробовать этот вариант').click()
  await brew()
  const before = await raw()
  const cups = JSON.parse(before.journal) as BrewLog[]
  const recipes = JSON.parse(before.recipes) as Recipe[]
  expect(cups.map(c => c.tempC)).toEqual([92, 93])
  expect(recipes).toHaveLength(2)
  await expect(decision.locator('.guided-values')).toHaveCount(0)
  await expect(button('Попробовать этот вариант')).toHaveCount(0)
  await expect(decision.getByText('Настроить вручную', { exact: true })).toBeVisible()
  const repeat = decision.getByRole('button', { name: /плану? · \d+ °C/ })
  await expect(button('Больше')).toHaveCount(0)
  await expect(button('Меньше')).toHaveCount(0)
  await expect(repeat).toHaveCount(0)
  if (outcome === 'skip') {
    await button('Не могу подтвердить условия').click()
    await expect(button('Больше')).toHaveCount(0)
    await expect(repeat).toHaveCount(0)
    expect(await raw()).toEqual(before)
    return
  }
  await button('Подтверждаю условия').click()
  for (const neutral of ['Так же', 'Не знаю']) {
    await button(neutral).click()
    await expect(repeat).toHaveCount(0)
  }
  await expect(button('Не знаю')).toHaveAttribute('aria-pressed','true')
  await expect(button('Сохранить результат')).toBeEnabled()
  await expect(button('Больше')).toBeVisible()
  // No save, no repeat: unknown taste is distinct from skip in Stage4a.
  expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('brewmate.temperature-outcome.')))).toEqual([])
  const verdict = outcome === 'Меньше' ? 'Меньше' : 'Больше'
  await button(verdict).click()
  const target = cups[verdict === 'Больше' ? 1 : 0]
  await expect(repeat).toContainText(target.tempC + ' °C')
  await page.screenshot({ path: info.outputPath('verdict.png'), fullPage: true })
  expect(await raw()).toEqual(before)
  if (outcome === 'stale-source' || outcome === 'stale-child') {
    await page.evaluate(id=>{const key='brewmate.logs.v1'; const rows=JSON.parse(localStorage.getItem(key)!); rows.find((row:{id:string})=>row.id===id).notes='Новая заметка в той же вкладке'; localStorage.setItem(key,JSON.stringify(rows))},cups[outcome==='stale-source'?1:0].id)
    const stale=await raw()
    await repeat.click()
    await expect(page).toHaveURL(/#\/journal\/.+/)
    await expect(decision.getByRole('alert')).toContainText('Сравнение изменилось')
    expect(await raw()).toEqual(stale)
    return
  }
  await repeat.click()
  await expect(page).toHaveURL(/#\/brew\/.+/)
  const after = await raw()
  expect(after.journal).toBe(before.journal)
  const [created, ...retained] = JSON.parse(after.recipes) as Recipe[]
  expect(retained).toEqual(recipes)
  expect(created).toMatchObject({ tempC: target.tempC, grind: plan.grind, steps: plan.steps,
    doseG: 15, waterG: 250, waterPlan: water, beanId: lot.id, beanRoastDate: lot.roastDate })
  expect(await page.evaluate(id => localStorage.getItem('brewmate.trial-source.v1.' + id), created.id))
    .toBe(JSON.stringify([target.id, target.createdAt, 'repeat']))
  expect(after.related).toEqual({ ...before.related, ['brewmate.trial-source.v1.' + created.id]: JSON.stringify([target.id, target.createdAt, 'repeat']) })
})

const reviewWater={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const reviewOtherWater={name:'Профиль B',gh:75,alkalinity:35,tds:130}
const reviewLot={id:'lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
for(const variant of ['early','late','unknown','confounded-water'] as const) test('linked temperature timing · '+variant,async({page},info)=>{
 await page.setViewportSize({width:variant==='late'?390:320,height:844})
 console.log('browser',page.context().browser()?.version(),'variant',variant)
 await page.addInitScript(({plan,water,otherWater,lot})=>{
  if(localStorage.getItem('brewmate.recipes.v1'))return
  localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
  localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...otherWater,id:'b'}]))
  localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
  localStorage.setItem('brewmate.recipes.v1',JSON.stringify([{...plan,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water}]))
 },{plan,water:reviewWater,otherWater:reviewOtherWater,lot:reviewLot})
 const decision=page.getByRole('region',{name:'Быстрая оценка'})
 const button=(name:string)=>decision.getByRole('button',{name,exact:true})
 const storage=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>['brewmate.logs.v1','brewmate.recipes.v1','brewmate.extraction-records.v1','brewmate.deleted.v1'].includes(k)||
 k.startsWith('brewmate.trial-source.v1.')||k.startsWith('brewmate.observation.')||k.startsWith('brewmate.decision.v1.')).sort().map(k=>[k,localStorage.getItem(k)])))
 async function brew(seconds:number,waterId:string){
  await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption(waterId)
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.clock.fastForward(seconds*1000)
  if(seconds<180){
   await page.getByRole('button',{name:'Пауза',exact:true}).click()
   await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
  } else await page.getByRole('button',{name:/Записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/.+/)
  await button('Да').click()
  await button('Меньше горечи').click()
 }
 await page.goto('/#/recipes')
 const notice=page.getByRole('button',{name:'Понятно',exact:true})
 if(await notice.isVisible())await notice.click()
 await page.getByText(plan.title,{exact:true}).click()
 await page.clock.install()
 await brew(180,'profile:a')
 await button('Равномерно').click()
 await expect(decision.locator('.guided-values')).toContainText('92 °C')
 await button('Попробовать этот вариант').click()
 await brew(variant==='early'?30:variant==='late'?780:180,variant==='confounded-water'?'profile:b':'profile:a')
 if (variant==='unknown') {
  // Simulate an existing legacy child whose recorded duration provenance is absent, not a sensor value.
  await page.evaluate(()=>{const key='brewmate.logs.v1';const rows=JSON.parse(localStorage.getItem(key)!);delete rows[0].provenance.fields.durationS;localStorage.setItem(key,JSON.stringify(rows))})
  await page.reload()
  await button('Да').click()
  await button('Меньше горечи').click()
 }
 const before=await storage()
 const cups=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
 const recipes=JSON.parse(before['brewmate.recipes.v1']!) as Recipe[]
 expect(cups.map(c=>c.tempC)).toEqual([92,93])
 expect(recipes).toHaveLength(2)
 expect(Math.abs(cups[0]!.durationS-(variant==='early'?30:variant==='late'?780:180))).toBeLessThanOrEqual(2)
 expect(before['brewmate.trial-source.v1.'+cups[0]!.recipeId]).toBe(JSON.stringify([cups[1]!.id,cups[1]!.createdAt]))
 await expect(decision.locator('.guided-values')).toHaveCount(0)
 await expect(decision.getByText('Другая проба V60: температура или вливания',{exact:true})).toHaveCount(0)
 await expect(button('Повторить исходный план')).toHaveCount(0)
 if(variant==='confounded-water'){
  await button('Равномерно').click()
 } else if(variant==='unknown') {
  await button('Не знаю').click()
 } else {
  const finish=decision.getByRole('group',{name:'Когда остановили таймер'})
  await expect(finish).toBeVisible()
  await finish.getByRole('button',{name:variant==='early'?'Закончил вместе с чашкой':'Таймер остался включён'}).click()
 }
 const after=await storage()
 expect(after).toEqual(before)
 const repeatCount=await button('Повторить исходный план').count()
 const reviewCount=await decision.getByRole('heading',{name:'Как изменилась горечь?'}).count()
 const manual=await decision.getByText('Настроить вручную',{exact:true}).isVisible()
 const guidance=await decision.innerText()
 const outcome={variant,cups:cups.map(c=>({id:c.id,tempC:c.tempC,durationS:c.durationS,waterPlan:c.waterPlan,waterSnapshot:c.waterSnapshot})),repeatCount,reviewCount,manual,guidance,unchanged:JSON.stringify(before)===JSON.stringify(after)}
 console.log(JSON.stringify(outcome))
 await writeFile(info.outputPath('judge-outcome.json'),JSON.stringify(outcome,null,2))
 await page.screenshot({path:info.outputPath('judge-guidance.png'),fullPage:true})
 expect(reviewCount).toBe(0)
 expect(manual).toBe(true)
 if(variant==='confounded-water') {
   expect(await decision.locator('.guided-values').count()).toBe(0)
   await expect(decision.getByText('Не могу подтвердить сопоставимость чашек.',{exact:false})).toBeVisible()
 } else {
   expect(repeatCount,'Timing deviation must preserve existing unchanged-repeat action after clarification').toBe(1)
   await button('Повторить исходный план').click()
   await expect(page).toHaveURL(/#\/brew\/.+/)
   const result=await storage(), [newRecipe,...retained]=JSON.parse(result['brewmate.recipes.v1']!) as Recipe[]
   expect(retained).toEqual(recipes)
   expect(newRecipe).toMatchObject({tempC:92,doseG:15,waterG:250,steps:plan.steps,grind:plan.grind,waterPlan:reviewWater})
   expect(result['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
 }
})

for (const width of [320, 390]) test(`V60 reported pour count discrepancy · ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 })
  await page.addInitScript(value => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([value]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: value.grind?.grinder, calibration: {} }))
  }, plan)
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click()
  await page.clock.install()
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(181_000)
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const storage = () => page.evaluate(() => ({
    log: localStorage.getItem('brewmate.logs.v1'), recipes: localStorage.getItem('brewmate.recipes.v1'),
    extraction: localStorage.getItem('brewmate.extraction-records.v1'),
    reports: Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith('brewmate.observation.v1.')).map(key => [key, localStorage.getItem(key)])),
  }))
  const before = await storage()
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  const button = (name: string) => decision.getByRole('button', { name, exact: true })
  await button('Да').click(); await button('Меньше горечи').click(); await button('Равномерно').click()
  const facts = decision.getByText('План, фактические вливания и история', { exact: true })
  await facts.click()
  await expect(decision.getByText(/Плановых вливаний: 3/)).toBeVisible()
  const count = decision.getByLabel('Сколько вливаний было на деле? (необязательно)')
  const alternative = decision.getByText('Другая проба V60: температура или вливания', { exact: true })
  const warning = decision.getByText(/Ты указал другое число вливаний, чем в плане/)
  const repeat = button('Повторить исходный план')
  await expect(count).toHaveValue('')
  await expect(count).toHaveAccessibleDescription(/включая предсмачивание.*Паузы без добавления воды не считай/)
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await expect(warning).toHaveCount(0)
  await count.fill('3')
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await expect(warning).toHaveCount(0)
  await alternative.click(); await button('Больше вливаний').click()
  await expect(button('Создать выбранную пробу')).toBeVisible()
  await count.fill('5')
  await expect(warning).toBeVisible()
  await page.screenshot({path: info.outputPath('count-mismatch.png'), fullPage:true})
  await expect(repeat).toBeVisible()
  await expect(decision.locator('.guided-values')).toHaveCount(0)
  await expect(alternative).toHaveCount(0)
  await expect(button('Создать выбранную пробу')).toHaveCount(0)
  await expect(decision.getByText('Настроить вручную', {exact:true})).toBeVisible()
  expect(await storage()).toEqual(before)
  await count.fill(''); await expect(repeat).toHaveCount(0)
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await count.fill('5'); await button('Сохранить ответы').click()
  await expect(decision.getByRole('status').filter({hasText:'Ответы сохранены.'})).toBeVisible()
  const saved = await storage()
  expect(saved).toMatchObject({log:before.log, recipes:before.recipes, extraction:before.extraction})
  expect(Object.values(saved.reports).map(raw=>JSON.parse(raw!).answers)).toEqual([{flow:'normal',pourCount:5}])
  await page.reload(); await button('Да').click(); await button('Меньше крепости').click()
  await expect(decision.getByText('Проверить прямо сейчас · если чашка ещё есть',{exact:true})).toHaveCount(0)
  await expect(repeat).toBeVisible()
  await expect(decision.locator('.guided-values')).toHaveCount(0)
  await expect(alternative).toHaveCount(0)
  await repeat.click(); await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after = await storage()
  expect(after.log).toBe(saved.log); expect(after.extraction).toBe(saved.extraction); expect(after.reports).toEqual(saved.reports)
  const recipes = JSON.parse(after.recipes!) as Recipe[]
  expect(recipes).toHaveLength(2)
  expect(recipes.find(r=>r.id===plan.id)).toEqual(plan)
  expect(recipes.find(r=>r.id!==plan.id)).toMatchObject({doseG:plan.doseG, waterG:plan.waterG, tempC:plan.tempC, grind:plan.grind, steps:plan.steps})
})

test('V60 pour discrepancy keeps earlier pending trial manual and confounds linked review', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(({ plan, water, lot }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...water, id: 'a' }]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: plan.grind?.grinder, calibration: {} }))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...plan, beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water }]))
  }, { plan, water: reviewWater, lot: reviewLot })
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  const button = (name: string) => decision.getByRole('button', { name, exact: true })
  const raw = () => page.evaluate(() => ({
    logs: localStorage.getItem('brewmate.logs.v1'), recipes: localStorage.getItem('brewmate.recipes.v1'),
    observations: Object.fromEntries(Object.keys(localStorage).filter(key=>key.startsWith('brewmate.observation.v1.')).map(key=>[key,localStorage.getItem(key)])),
  }))
  const brew = async () => {
    await page.getByRole('combobox', { name: /Вода для этой чашки/ }).selectOption('profile:a')
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    await page.clock.fastForward(180_000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page).toHaveURL(/#\/journal\/.+/)
    await button('Да').click(); await button('Меньше горечи').click(); await button('Равномерно').click()
  }
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно' })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click(); await page.clock.install(); await brew()
  const sourceURL = page.url()
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await button('Попробовать этот вариант').click()
  await expect(page).toHaveURL(/#\/brew\/.+/)
  const createdURL = page.url()
  await page.goto(sourceURL)
  await button('Да').click(); await button('Меньше горечи').click(); await button('Равномерно').click()
  await expect(decision.getByRole('button', {name:/^Продолжить пробу ·/})).toBeVisible()
  const before = await raw()
  await decision.getByText('План, фактические вливания и история',{exact:true}).click()
  const count = decision.getByLabel('Сколько вливаний было на деле? (необязательно)')
  await count.fill('5')
  await expect(button('Повторить исходный план')).toBeVisible()
  await expect(decision.getByRole('button', {name:/^Продолжить пробу ·/})).toHaveCount(0)
  const manual = decision.getByText('Настроить вручную',{exact:true})
  await manual.click()
  const pending = decision.getByRole('button',{name:/^Продолжить ранее сохранённую пробу ·/})
  await expect(pending).toBeVisible()
  expect(await raw()).toEqual(before)
  await button('Сохранить ответы').click()
  await expect(decision.getByRole('status').filter({hasText:'Ответы сохранены.'})).toBeVisible()
  const saved = await raw()
  expect(saved.logs).toBe(before.logs); expect(saved.recipes).toBe(before.recipes)
  await page.screenshot({path:info.outputPath('pending-manual.png'),fullPage:true})
  await pending.click(); await expect(page).toHaveURL(createdURL)
  expect(await raw()).toEqual(saved)
  await brew()
  await decision.getByText('План, фактические вливания и история',{exact:true}).click()
  await count.fill('3')
  await expect(decision.getByText(/Не могу подтвердить сопоставимость чашек/)).toBeVisible()
  await expect(button('Подтверждаю условия')).toHaveCount(0)
  await expect(decision.getByRole('heading',{name:'Как изменилась горечь?'})).toHaveCount(0)
  await expect(decision.locator('.guided-values')).toHaveCount(0)
  await expect(decision.getByText(/Ты указал другое число вливаний/)).toHaveCount(0)
  await expect(decision.getByText('Настроить вручную',{exact:true})).toBeVisible()
  const after = await raw()
  expect(after.recipes).toBe(saved.recipes); expect(after.observations).toEqual(saved.observations)
  expect(JSON.parse(after.logs!)[1]).toEqual(JSON.parse(saved.logs!)[0])
  expect(JSON.parse(after.logs!)[0].tempC).toBe(92)
  await page.screenshot({path:info.outputPath('linked-prior-mismatch.png'),fullPage:true})
})

// Stage4a test-only contract: stored outcome is historical, not an automatic recommendation.
type OutcomeScenario = 'better'|'worse'|'same'|'unknown'|'skip'|'repeat-only'|'stale-save-source'|'stale-save-child'|'history-note'|'history-water'|'history-grinder'|'history-goal'|'history-anchor'|'history-deleted'|'file-transfer'|'stale-hash'
const outcomeScenarios:OutcomeScenario[]=['better','worse','same','unknown','skip','repeat-only','stale-save-source','stale-save-child','history-note','history-water','history-grinder','history-goal','history-anchor','history-deleted','file-transfer','stale-hash']
for(const scenario of outcomeScenarios)test(`Stage4a explicit V60 outcome · ${scenario}`, async ({ page, browser }, info) => {
  await page.setViewportSize({ width: scenario==='better'||scenario==='skip'?320:390, height: 844 })
  const water = { name: 'Профиль A', gh: 60, alkalinity: 30, tds: 100 }
  const lot = { id: 'lot', name: 'Кения', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
  await page.addInitScript(({ plan, water, lot }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...water, id: 'a' }]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: plan.grind?.grinder, calibration: {} }))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...plan, beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water }]))
  }, { plan, water, lot })
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  const button = (name: string) => decision.getByRole('button', { name, exact: true })
  const raw = () => page.evaluate(() => ({
    journal: localStorage.getItem('brewmate.logs.v1')!, recipes: localStorage.getItem('brewmate.recipes.v1')!,
    related: Object.fromEntries(Object.keys(localStorage).filter(key=>['brewmate.extraction-records.v1','brewmate.deleted.v1','brewmate.grinder.v1','brewmate.water-profiles.v1'].includes(key) || key.startsWith('brewmate.trial-source.v1.') || key.startsWith('brewmate.observation.') || key.startsWith('brewmate.decision.v1.')).sort().map(key=>[key, localStorage.getItem(key)])),
  }))
  const outcomes=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(key=>key.startsWith('brewmate.temperature-outcome.')).sort()
    .map(key=>[key,localStorage.getItem(key)!])))
  const savedHistory=()=>page.getByRole('region',{name:'Сохранённый результат сравнения'})
  const saveResult=()=>button('Сохранить результат')
  const brew = async () => {
    await page.getByRole('combobox', { name: /Вода для этой чашки/ }).selectOption('profile:a')
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    await page.clock.fastForward(180_000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page).toHaveURL(/#\/journal\/.+/)
    await button('Да').click()
    await button('Меньше горечи').click()
    await button('Равномерно').click()
  }
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно' })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click()
  await page.clock.install()
  await brew()
  if(scenario==='better'){
    // A real source cup has a private note in its retained row. Keep this
    // synthetic fixture note out of the outcome envelope; only hash it.
    await page.evaluate(()=>{
      const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!)
      rows[0].notes='PRIVATE-OUTCOME-MARKER'
      localStorage.setItem(key,JSON.stringify(rows))
    })
    await page.reload()
    await button('Да').click()
    await button('Меньше горечи').click()
    await button('Равномерно').click()
  }
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await button('Попробовать этот вариант').click()
  await brew()
  const before = await raw()
  const cups = JSON.parse(before.journal) as BrewLog[]
  const recipes = JSON.parse(before.recipes) as Recipe[]
  expect(cups.map(c => c.tempC)).toEqual([92, 93])
  expect(recipes).toHaveLength(2)
  await expect(decision.locator('.guided-values')).toHaveCount(0)
  await expect(button('Попробовать этот вариант')).toHaveCount(0)
  await expect(decision.getByText('Настроить вручную', { exact: true })).toBeVisible()
  const repeat = decision.getByRole('button', { name: /плану? · \d+ °C/ })
  await expect(button('Больше')).toHaveCount(0)
  await expect(button('Меньше')).toHaveCount(0)
  await expect(repeat).toHaveCount(0)
  expect(await outcomes()).toEqual({})
  if(scenario==='skip'){
    await button('Не могу подтвердить условия').click()
    await expect(button('Больше')).toHaveCount(0)
    await expect(repeat).toHaveCount(0)
    await expect(saveResult()).toHaveCount(0)
    expect(await outcomes()).toEqual({})
    expect(await raw()).toEqual(before)
    return
  }
  await button('Подтверждаю условия').click()
  expect(await outcomes()).toEqual({})
  expect(await raw()).toEqual(before)
  const verdict=scenario==='worse'?'worse':scenario==='same'?'same':scenario==='unknown'?'unknown':'better'
  const labels={better:'Меньше',worse:'Больше',same:'Так же',unknown:'Не знаю'} as const
  await button(labels[verdict]).click()
  await expect(button(labels[verdict])).toHaveAttribute('aria-pressed','true')
  if(verdict==='better'||verdict==='worse')await expect(repeat).toContainText(verdict==='better'?'92 °C':'93 °C')
  else await expect(repeat).toHaveCount(0)
  expect(await outcomes()).toEqual({})
  expect(await raw()).toEqual(before)
  if(scenario==='repeat-only'){
    await repeat.click()
    await expect(page).toHaveURL(/#\/brew\/.+/)
    expect(await outcomes()).toEqual({})
    expect((await raw()).journal).toBe(before.journal)
    expect(JSON.parse((await raw()).recipes)).toHaveLength(3)
    return
  }
  await expect(saveResult()).toBeVisible()
  await expect(saveResult()).toBeEnabled()
  if(scenario.startsWith('stale-save-')){
    const target=cups[scenario==='stale-save-source'?1:0]
    await page.evaluate(id=>{const key='brewmate.logs.v1';const rows=JSON.parse(localStorage.getItem(key)!);rows.find((row:{id:string})=>row.id===id).notes='Новое свидетельство';localStorage.setItem(key,JSON.stringify(rows))},target.id)
    const stale=await raw()
    await saveResult().click()
    await expect(decision.getByRole('alert')).toContainText(/изменилось|не сохранён/)
    expect(await outcomes()).toEqual({})
    expect(await raw()).toEqual(stale)
    await expect(page).toHaveURL(/#\/journal\/.+/)
    return
  }
  if(scenario==='stale-hash'){
    // Pause only the real canonical comparison hash, allowing another
    // same-tab mutation after the initial dependency snapshot.
    await page.evaluate(()=>{
      const original=crypto.subtle.digest.bind(crypto.subtle)
      const gate=window as Window&{releaseOutcomeHash?:()=>void}
      crypto.subtle.digest=async(algorithm,data)=>{
        if(new TextDecoder().decode(data).includes('brewmate.temperature-outcome-witness')){
          crypto.subtle.digest=original
          await new Promise<void>(resolve=>{gate.releaseOutcomeHash=resolve})
        }
        return original(algorithm,data)
      }
    })
    await saveResult().click()
    await expect.poll(()=>page.evaluate(()=>!!(window as Window&{releaseOutcomeHash?:()=>void}).releaseOutcomeHash)).toBe(true)
    await page.evaluate(id=>{
      const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!)
      rows.find((row:{id:string})=>row.id===id).notes='Изменено во время проверки'
      localStorage.setItem(key,JSON.stringify(rows))
    },cups[0].id)
    const changed=await raw()
    await page.evaluate(()=>(window as Window&{releaseOutcomeHash?:()=>void}).releaseOutcomeHash!())
    await expect(decision.getByRole('alert')).toContainText(/изменилось|не сохранён/)
    expect(await outcomes()).toEqual({})
    expect(await raw()).toEqual(changed)
    return
  }
  await saveResult().click()
  await expect(savedHistory()).toBeVisible()
  await expect(savedHistory()).toContainText(labels[verdict])
  const stored=await outcomes()
  expect(Object.keys(stored)).toHaveLength(1)
  const [storedKey]=Object.keys(stored)
  const envelope=JSON.parse(stored[storedKey])
  const record=JSON.parse(envelope.recordRaw)
  const anchor=(cup:BrewLog)=>({logId:cup.id,createdAt:cup.createdAt,startedAt:cup.startedAt})
  expect(envelope).toMatchObject({version:1,lifecycle:'active'})
  expect(record).toMatchObject({version:1,source:'user_reported',pair:{source:anchor(cups[1]),child:anchor(cups[0]),goal:'bitter'},
    confirmed:true,result:verdict,answers:{flow:'normal'},witness:{algorithm:'SHA-256',schema:1}})
  expect(record.witness.digest).toMatch(/^[a-f0-9]{64}$/)
  expect(stored[storedKey]).not.toContain('Профиль A')
  expect(stored[storedKey]).not.toContain('tempC')
  if(scenario==='better'){expect(before.journal).toContain('PRIVATE-OUTCOME-MARKER');expect(stored[storedKey]).not.toContain('PRIVATE-OUTCOME-MARKER')}
  expect(await raw()).toEqual(before)
  const childUrl=page.url()
  await page.screenshot({path:info.outputPath('explicit-saved-verdict.png'),fullPage:true})
  // Reopen without restating the goal, flow, conditions, or taste verdict.
  // The saved result is history only, even for an exactly matching digest.
  await page.reload()
  await expect(page).toHaveURL(childUrl)
  await expect(savedHistory()).toContainText(labels[verdict])
  await expect(savedHistory()).toContainText('Меньше горечи')
  expect(await outcomes()).toEqual(stored)
  expect(await raw()).toEqual(before)
  await expect(repeat).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Проверить и повторить',exact:true})).toHaveCount(0)
  if(scenario==='file-transfer'){
    const target=await browser.newContext({viewport:{width:320,height:844},acceptDownloads:true})
    try{
      await page.goto('/#/settings')
      const backup=page.getByRole('region',{name:'Резервная копия'})
      const pending=page.waitForEvent('download')
      await backup.getByRole('button',{name:'Скачать копию',exact:true}).click()
      const path=info.outputPath('actually-saved-v3.json')
      await (await pending).saveAs(path)
      const data=JSON.parse(await readFile(path,'utf8'))
      expect(data).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{temperatureOutcomes:{version:1,active:[{key:storedKey,raw:stored[storedKey]}],archived:[],recovery:[]}}})
      expect(await raw()).toEqual(before)
      expect(await outcomes()).toEqual(stored)
      const dest=await target.newPage()
      await dest.goto('/#/settings')
      if(await dest.getByRole('button',{name:'Понятно',exact:true}).isVisible())await dest.getByRole('button',{name:'Понятно',exact:true}).click()
      const restored=dest.getByRole('region',{name:'Резервная копия'})
      await restored.locator('input[type=file]').setInputFiles(path)
      await expect(restored.getByRole('status')).toContainText('Результаты сравнения Enso: добавлено 1, уже сохранено 0')
      expect(await dest.evaluate(key=>localStorage.getItem(key),storedKey)).toBe(stored[storedKey])
      await dest.goto('/#/journal/'+cups[0].id)
      const historical=dest.getByRole('region',{name:'Сохранённый результат сравнения'})
      await expect(historical).toContainText('Меньше горечи')
      await expect(historical).toContainText('Меньше')
      await expect(dest.getByRole('button',{name:/плану? · \d+ °C/})).toHaveCount(0)
      await dest.reload()
      await expect(historical).toContainText('Меньше горечи')
      expect(await dest.evaluate(key=>localStorage.getItem(key),storedKey)).toBe(stored[storedKey])
      await dest.screenshot({path:info.outputPath('restored-actual-history.png'),fullPage:true})
      await dest.goto('/#/settings')
      const pendingAgain=dest.waitForEvent('download')
      await restored.getByRole('button',{name:'Скачать копию',exact:true}).click()
      const reexport=info.outputPath('actually-saved-reread-v3.json')
      await (await pendingAgain).saveAs(reexport)
      const redata=JSON.parse(await readFile(reexport,'utf8'))
      expect(redata.data.temperatureOutcomes).toEqual(data.data.temperatureOutcomes)
      expect(redata.data.logs).toEqual(data.data.logs)
      await restored.locator('input[type=file]').setInputFiles(path)
      await expect(restored.getByRole('status')).toContainText('Результаты сравнения Enso: добавлено 0, уже сохранено 1')
      expect(await dest.evaluate(key=>localStorage.getItem(key),storedKey)).toBe(stored[storedKey])
    }finally{await target.close()}
    return
  }
  if(verdict==='same'||verdict==='unknown')return
  if(scenario==='better'||scenario==='worse'){
    // A new live comparison requires new goal/flow/condition confirmation;
    // even then no selected verdict/CTA is restored from historical memory.
    await button('Да').click()
    await button('Меньше горечи').click()
    await button('Равномерно').click()
    await expect(repeat).toHaveCount(0)
    await button('Подтверждаю условия').click()
    await expect(repeat).toHaveCount(0)
    await button(labels[verdict]).click()
    if(scenario==='better'){
      await expect(saveResult()).toBeEnabled()
      await saveResult().click()
      await expect(saveResult()).toBeDisabled()
      await expect(savedHistory()).toContainText(labels[verdict])
    }
    expect(await outcomes()).toEqual(stored)
    expect(await raw()).toEqual(before)
    await repeat.click()
    await expect(page).toHaveURL(/#\/brew\/.+/)
    expect(await outcomes()).toEqual(stored)
    const after=await raw()
    expect(after.journal).toBe(before.journal)
    const [created,...retained]=JSON.parse(after.recipes) as Recipe[]
    expect(retained).toEqual(recipes)
    expect(created).toMatchObject({tempC:verdict==='better'?92:93,steps:plan.steps,grind:plan.grind,doseG:15,waterG:250,waterPlan:water})
    return
  }
  if(scenario==='history-goal'){
    await button('Да').click()
    await button('Больше сладости').click()
    await expect(savedHistory()).toContainText(labels[verdict])
    await expect(savedHistory()).toContainText('Меньше горечи')
    await expect(repeat).toHaveCount(0)
    expect(await outcomes()).toEqual(stored)
    expect(await raw()).toEqual(before)
    return
  }
  if(scenario==='history-deleted'){
    await page.goto('/#/journal/'+cups[1].id)
    page.once('dialog',dialog=>dialog.accept())
    await page.getByRole('button',{name:'Удалить запись',exact:true}).click()
    await expect(page).toHaveURL(/#\/journal$/)
    const tombstones=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.deleted.v1')!))
    expect(tombstones[cups[1].id]).toBeGreaterThanOrEqual(cups[1].createdAt)
    await page.goto(childUrl)
  }else{
    // Deliberate external raw mutation: exercise stale evidence without
    // allowing a render to write or repair the retained result.
    await page.evaluate(({scenario,source,child})=>{
      if(scenario==='history-grinder'){
        const key='brewmate.grinder.v1';const old=JSON.parse(localStorage.getItem(key)!)
        localStorage.setItem(key,JSON.stringify({...old,grinder:{...old.grinder,profileId:'99999999-9999-4999-8999-999999999999'}}))
      }else{
        const key='brewmate.logs.v1';const rows=JSON.parse(localStorage.getItem(key)!)
        const row=rows.find((value:BrewLog)=>value.id===(scenario==='history-note'?source:child))
        if(scenario==='history-note')row.notes='Новая заметка'
        if(scenario==='history-water')row.waterSnapshot={...row.waterSnapshot,gh:80}
        if(scenario==='history-anchor')row.startedAt+=1
        localStorage.setItem(key,JSON.stringify(rows))
      }
    },{scenario,source:cups[1].id,child:cups[0].id})
    await page.reload()
  }
  const changed=await raw(),changedOutcome=await outcomes()
  if(scenario==='history-anchor'){
    // Same ID with different anchor is another cup; do not attach the old
    // verdict to it. Original archived bytes remain accessible via backup.
    await expect(savedHistory()).toHaveCount(0)
  }else{
    await expect(savedHistory()).toContainText(labels[verdict])
    await expect(savedHistory()).toContainText(/исторический|условия изменились|исходная чашка удалена/)
  }
  await expect(repeat).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Проверить и повторить',exact:true})).toHaveCount(0)
  expect(JSON.parse(changedOutcome[storedKey]).recordRaw).toBe(envelope.recordRaw)
  if(scenario!=='history-deleted')expect(changedOutcome).toEqual(stored)
  await page.reload()
  expect(await raw()).toEqual(changed)
  expect(await outcomes()).toEqual(changedOutcome)
  if(scenario==='history-note'){
    // Simulate exact external byte reversion (the harder case than a new
    // timestamped note edit). Stage4a must never restore old confirmation
    // or an actionable recommendation merely because digest matches again.
    await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw),before.journal)
    await page.reload()
    await expect(savedHistory()).toContainText(labels[verdict])
    await expect(repeat).toHaveCount(0)
    expect(await outcomes()).toEqual(stored)
    expect(await raw()).toEqual(before)
  }
  await expect(page.getByRole('button',{name:'Проверить и повторить',exact:true})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('historical-stale.png'),fullPage:true})
})

// A real saved Switch cup: the app timer and the planned manual valve windows
// are evidence of different things. No physical valve or drain sensor exists.
test('Switch phase question and unchanged repeat after 13 minute timer', async ({page},info) => {
  await page.setViewportSize({width:320,height:844})
  const switchPlan:Recipe={id:'switch-phase-plan',title:'Switch · фазы',method:'hario-switch',doseG:10,waterG:150,tempC:92,
    grind:{size:'medium',grinder,setting:'24 клика'},createdAt:1,
    steps:[{duration:120,pourTo:100,valve:'closed'},{duration:60,pourTo:150,valve:'open'}]}
  await page.addInitScript(recipe=>{
    if(localStorage.getItem('brewmate.recipes.v1')!==null)return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:recipe.grind?.grinder,calibration:{}}))
  },switchPlan)
  const snapshot=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(key=>
    ['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.grinder.v1','brewmate.extraction-records.v1','brewmate.water-profiles.v1'].includes(key)||
    ['brewmate.observation.','brewmate.trial-source.v1.','brewmate.decision.v1.','brewmate.temperature-outcome.'].some(prefix=>key.startsWith(prefix)))
    .sort().map(key=>[key,localStorage.getItem(key)])))
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(switchPlan.title,{exact:true}).click()
  const planRegion=page.getByRole('region',{name:'План рецепта'})
  const assertPlan=async()=>{
    if(await notice.isVisible())await notice.click()
    const disclosure=page.getByText('План заваривания · шагов 2',{exact:true})
    if(!(await planRegion.isVisible())&&await disclosure.isVisible())await disclosure.click()
    await expect(planRegion.getByRole('listitem')).toContainText([/2:00.*100 г.*закрой вручную/,/3:00.*150 г.*открой вручную/])
    const capacity=page.getByRole('note',{name:'Вместимость Switch'})
    await expect(capacity).toContainText('100 г воды')
    await expect(capacity).toContainText('10 г кофе')
    await expect(capacity).not.toContainText('150 г воды')
    await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveValue('')
  }
  await assertPlan()
  await page.clock.install()
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.clock.fastForward(780_000)
  await page.getByRole('button',{name:'Завершить заваривание',exact:true}).click()
  await page.getByRole('button',{name:/Записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const before=await snapshot(),[cup]=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
  expect(cup).toMatchObject({method:'hario-switch',doseG:10,waterG:150,tempC:92,grind:switchPlan.grind,steps:switchPlan.steps,
    provenance:{fields:{durationS:{kind:'timer',clock:'app_wall_clock'}}}})
  expect(Math.abs(cup.durationS-780)).toBeLessThanOrEqual(2)
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>decision.getByRole('button',{name,exact:true})
  const repeat=button('Повторить исходный план')
  await button('Да').click();await button('Меньше горечи').click()
  await expect(decision.getByText(/Таймер 13:0[0-2] · план 3:00/)).toBeVisible()
  await expect(decision.getByText(/Время таймера не доказывает длительность контакта/)).toBeVisible()
  expect(await snapshot()).toEqual(before)
  const phase=decision.getByRole('group',{name:'Что затянулось в Switch'})
  if(!(await phase.isVisible())){
    // RED diagnosis only. Legacy generic choices cannot distinguish a
    // longer closed hold from a slow open drain. Do not treat fallback as
    // acceptance; both missing controls are explicitly asserted below.
    const legacy=decision.getByRole('group',{name:'Что было на самом деле'})
    await legacy.getByRole('button',{name:'Медленнее',exact:true}).click()
    await page.screenshot({path:info.outputPath('red-confirmed-delay.png'),fullPage:true})
    console.log(JSON.stringify({cup,reason:await decision.innerText(),phaseCount:await phase.count(),repeatCount:await repeat.count()}))
    expect(await snapshot()).toEqual(before)
    expect.soft(await phase.count(),'one explicit operator-reported Switch phase group').toBe(1)
    expect.soft(await repeat.count(),'unchanged baseline action after confirmed delayed process').toBe(1)
    // The existing forgotten-timer path remains a positive control for the
    // same real cup: it can safely repeat exact planned windows/masses.
    await legacy.getByRole('button',{name:'Таймер не остановил',exact:true}).click()
    await expect(repeat).toBeVisible()
  }else{
    await expect(phase).toHaveCount(1)
    await expect(phase.getByRole('button')).toHaveCount(5)
    await expect(decision.getByRole('group',{name:'Что было на самом деле'})).toHaveCount(0)
    const choices=[['Дольше держал клапан закрытым','более долгую выдержку'],['Медленный слив после открытия','медленный слив после открытия'],['Оба этапа','задержку обоих этапов'],['Не могу определить','пока неизвестно'],['Таймер остался включён','Фактическое время не подтверждено']] as const
    for(const [choice,report] of choices){
      const answer=phase.getByRole('button',{name:choice,exact:true})
      await answer.click()
      await expect(answer).toHaveAttribute('aria-pressed','true')
      await expect(phase.locator('[aria-pressed=true]')).toHaveCount(1)
      await expect(decision.locator('p.small').filter({hasText:report})).toBeVisible()
      await expect(repeat).toHaveCount(1)
      await expect(repeat).toBeVisible()
      await expect(button('Не сейчас')).toBeVisible()
      await expect(button('Попробовать этот вариант')).toHaveCount(0)
      await expect(decision.locator('.guided-values')).toHaveCount(0)
      expect(await snapshot()).toEqual(before)
      await page.screenshot({path:info.outputPath(choice+'.png'),fullPage:true})
    }
    await button('Не сейчас').click()
    await expect(phase).toHaveCount(0)
    await expect(repeat).toHaveCount(0)
    expect(await snapshot()).toEqual(before)
    await button('Да').click();await button('Меньше горечи').click()
    await expect(phase.locator('[aria-pressed=true]')).toHaveCount(0)
    await expect(repeat).toBeVisible()
    await phase.getByRole('button',{name:'Таймер остался включён',exact:true}).click()
  }
  // The actual user may explicitly repeat; no new result is saved by an
  // answer and no revised numbers are inferred from the timer/phase report.
  expect(await snapshot()).toEqual(before)
  await repeat.click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await assertPlan()
  await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
  const after=await snapshot()
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  const [repeated,...retained]=JSON.parse(after['brewmate.recipes.v1']!) as Recipe[]
  expect(JSON.stringify(retained)).toBe(before['brewmate.recipes.v1'])
  expect(repeated.id).not.toBe(switchPlan.id)
  expect(repeated).toMatchObject({method:switchPlan.method,doseG:switchPlan.doseG,waterG:switchPlan.waterG,tempC:switchPlan.tempC,grind:switchPlan.grind,steps:switchPlan.steps})
  expect(Object.keys(after).filter(key=>key.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
  await page.screenshot({path:info.outputPath('positive-confirmed-plan-unchanged.png'),fullPage:true})
})

// Stage4c: historical outcome can inform a NEW independent cup only after
// fresh confirmation. Three real UI brews; synthetic fixture inputs, no
// physical sensory evidence or direct writes to the outcome/lineage store.
const memoryScenarios=['better','worse','unknown','skip','stale-child','stale-new','stale-hash','saved-mismatch','pending','lost-record','lost-link'] as const
const memoryCases=memoryScenarios.flatMap(scenario=>(scenario==='better'||scenario==='worse'?[320,390]:[320]).map(width=>({scenario,width})))
for(const {scenario,width} of memoryCases)test(`Stage4c prior ${scenario} verdict on a newly repeated V60 baseline · ${width}px`,async({page},info)=>{
  const previous=scenario==='worse'||scenario==='pending'?'worse':scenario==='unknown'?'unknown':'better'
  await page.setViewportSize({width,height:844})
  const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
  const lot={id:'stage4c-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
  await page.addInitScript(({plan,water,lot})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([{...plan,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water}]))
  },{plan,water,lot})
  const snapshot=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(key=>
    ['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.grinder.v1','brewmate.extraction-records.v1','brewmate.water-profiles.v1','brewmate.beans.v1'].includes(key)||
    ['brewmate.observation.','brewmate.trial-source.v1.','brewmate.decision.v1.','brewmate.temperature-outcome.'].some(prefix=>key.startsWith(prefix)))
    .sort().map(key=>[key,localStorage.getItem(key)!])))
  const outcomes=(raw:Record<string,string>)=>Object.fromEntries(Object.entries(raw).filter(([key])=>key.startsWith('brewmate.temperature-outcome.')))
  const decision=page.getByRole('region',{name:'Быстрая оценка'})
  const button=(name:string)=>decision.getByRole('button',{name,exact:true})
  const memory=decision.getByRole('region',{name:'Предыдущая сопоставимая проба'})
  // User-visible measurements: actual viewport and touch/keyboard reachability.
  const captureMemoryGeometry=async(stage:string)=>{
    const primary=memory.getByRole('button').first(),skip=memory.getByRole('button',{name:'Не сейчас',exact:true})
    const manual=decision.locator('details.taste-manual > summary')
    await memory.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
    const dimensions=async(locator:typeof primary)=>locator.evaluate(el=>{
      const r=el.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
      return {x:r.x,y:r.y,width:r.width,height:r.height,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,hit:!!at&&el.contains(at)}
    })
    const card=await dimensions(memory),main=await dimensions(primary),secondary=await dimensions(skip)
    const scrollWidth=await page.evaluate(()=>document.documentElement.scrollWidth)
    await page.screenshot({path:info.outputPath(stage+'-memory-viewport.png')})
    await primary.focus();await page.keyboard.press('Tab')
    const skipFocused=await skip.evaluate(el=>{const style=getComputedStyle(el);return {active:document.activeElement===el,visible:el.matches(':focus-visible'),outline:style.outlineStyle,shadow:style.boxShadow}})
    await page.keyboard.press('Shift+Tab')
    const primaryFocused=await primary.evaluate(el=>{const style=getComputedStyle(el);return {active:document.activeElement===el,visible:el.matches(':focus-visible'),outline:style.outlineStyle,shadow:style.boxShadow}})
    await manual.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
    const manualBounds=await dimensions(manual)
    // Real hit targets and keyboard focus, not a crop or forced CSS size.
    await page.keyboard.press('Tab');await page.keyboard.press('Tab')
    const manualFocused=await manual.evaluate(el=>{const style=getComputedStyle(el);return {active:document.activeElement===el,visible:el.matches(':focus-visible'),outline:style.outlineStyle,shadow:style.boxShadow}})
    expect(card.height).toBeLessThanOrEqual(stage==='after-confirm'?215:240)
    for(const bounds of [main,secondary]){expect(bounds.height).toBeGreaterThanOrEqual(44);expect(bounds.height).toBeLessThanOrEqual(52);expect(bounds.hit).toBe(true);expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth+1)}
    expect(manualBounds.height).toBeGreaterThanOrEqual(44);expect(manualBounds.hit).toBe(true)
    expect(scrollWidth).toBeLessThanOrEqual(width)
    for(const state of [skipFocused,primaryFocused,manualFocused]){expect(state.active).toBe(true);expect(state.visible).toBe(true);expect(state.outline!=='none'||state.shadow!=='none').toBe(true)}
    console.log(JSON.stringify({kind:'memory-geometry',scenario,width,stage,card,main,secondary,manual:manualBounds,scrollWidth,skipFocused,primaryFocused,manualFocused}))
  }
  const brew=async()=>{
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a')
    // The test clock stays paused: deliberate inter-cup time only, no host latency.
    await page.clock.fastForward(1_000)
    await page.getByRole('button',{name:'Старт',exact:true}).click()
    await page.clock.fastForward(180_000)
    await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:/Записать в журнал/}).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  }
  const goal=async(name:string)=>{
    await button('Да').click();await button(name).click()
    const normal=button('Равномерно');if(await normal.isVisible())await normal.click()
  }
  await page.goto('/#/recipes')
  const dismiss=page.getByRole('button',{name:'Понятно',exact:true});if(await dismiss.isVisible())await dismiss.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1_000)
  await brew();await goal('Меньше горечи')
  await expect(decision.locator('.guided-values')).toContainText('92 °C')
  await button('Попробовать этот вариант').click();await brew();await goal('Меньше горечи')
  if(scenario==='skip'){await button('Не могу подтвердить условия').click();await expect(button('Сохранить результат')).toHaveCount(0)}
  else{
    await button('Подтверждаю условия').click();await button(previous==='better'?'Меньше':previous==='worse'?'Больше':'Не знаю').click()
    await button('Сохранить результат').click()
    await expect(decision.getByRole('region',{name:'Сохранённый результат сравнения'})).toContainText('Меньше горечи')
  }
  const afterOutcome=await snapshot(),[c,s]=JSON.parse(afterOutcome['brewmate.logs.v1']) as BrewLog[]
  const storedOutcome=outcomes(afterOutcome),[outcomeKey]=Object.keys(storedOutcome)
  expect(Object.keys(storedOutcome)).toHaveLength(scenario==='skip'?0:1)
  expect([s.tempC,c.tempC]).toEqual([93,92]);expect(s.id).not.toBe(c.id)
  if(scenario!=='skip')expect(JSON.parse(JSON.parse(storedOutcome[outcomeKey]).recordRaw)).toMatchObject({result:previous,confirmed:true,pair:{goal:'bitter',source:{logId:s.id,createdAt:s.createdAt,startedAt:s.startedAt},child:{logId:c.id,createdAt:c.createdAt,startedAt:c.startedAt}}})
  // Actual standard repeat of S, not another C and not a manipulated log.
  await page.goto('/#/journal/'+s.id)
  await button('Создать рецепт').click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const repeated=await snapshot(),[repeatRecipe,...previousRecipes]=JSON.parse(repeated['brewmate.recipes.v1']) as Recipe[]
  expect(previousRecipes).toEqual(JSON.parse(afterOutcome['brewmate.recipes.v1']))
  expect(repeated['brewmate.trial-source.v1.'+repeatRecipe.id]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
  expect(repeatRecipe).toMatchObject({tempC:93,doseG:s.doseG,waterG:s.waterG,grind:s.grind,steps:s.steps,waterPlan:s.waterPlan,beanId:s.beanId})
  expect(repeated['brewmate.logs.v1']).toBe(afterOutcome['brewmate.logs.v1'])
  await brew()
  let before=await snapshot()
  const [n,oldC,oldS]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect([oldC,oldS]).toEqual([c,s])
  expect(new Set([n.id,c.id,s.id]).size).toBe(3)
  expect(n.startedAt).toBeGreaterThanOrEqual(c.createdAt)
  expect(n.recipeId).toBe(repeatRecipe.id)
  expect(n).toMatchObject({tempC:93,doseG:s.doseG,waterG:s.waterG,grind:s.grind,steps:s.steps,waterSnapshot:s.waterSnapshot,beanId:s.beanId,durationS:180,provenance:{fields:{durationS:{kind:'timer',clock:'app_wall_clock'}}}})
  expect(outcomes(before)).toEqual(storedOutcome)
  if(scenario==='pending'){
    // Create two real earlier pending manual trials without brewing. They
    // must remain accessible only as explicit manual actions once memory
    // owns the current decision, not as competing automatic resumes.
    const pendingIds:string[]=[]
    const original=before
    for(const temp of [92,91]){
      const manual=decision.locator('details.taste-manual')
      await manual.getByText('Настроить вручную',{exact:true}).click()
      await manual.getByRole('combobox',{name:'Что изменить'}).selectOption('tempC')
      await manual.getByLabel('Новая температура воды, °C',{exact:true}).fill(String(temp))
      await manual.getByRole('button',{name:'Создать пробу с новой температурой',exact:true}).click()
      await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
      const now=await snapshot(),[recipe]=JSON.parse(now['brewmate.recipes.v1']) as Recipe[]
      expect(recipe.tempC).toBe(temp)
      expect(now['brewmate.trial-source.v1.'+recipe.id]).toBe(JSON.stringify([n.id,n.createdAt]))
      expect(now['brewmate.logs.v1']).toBe(original['brewmate.logs.v1'])
      expect(outcomes(now)).toEqual(storedOutcome)
      pendingIds.push(recipe.id)
      await page.goto('/#/journal/'+n.id)
    }
    before=await snapshot()
    await button('Да').click();await button('Меньше горечи').click()
    await expect(decision.getByRole('combobox',{name:'Незавершённая проба'})).toHaveCount(0)
    await expect(decision.getByRole('button',{name:/^Продолжить пробу ·/})).toHaveCount(0)
    await button('Равномерно').click();await expect(memory).toBeVisible()
    await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
    await expect(button('Повторить 93 °C')).toBeVisible()
    await expect(decision.getByRole('button',{name:/^Продолжить пробу ·/})).toHaveCount(0)
    const manual=decision.locator('details.taste-manual');await manual.getByText('Настроить вручную',{exact:true}).click()
    const picker=manual.getByRole('combobox',{name:'Незавершённая проба'})
    await expect(picker).toBeVisible();await expect(picker.getByRole('option')).toHaveCount(2)
    expect(await picker.getByRole('option').evaluateAll(options=>options.map(option=>(option as HTMLOptionElement).value).sort())).toEqual([...pendingIds].sort())
    await picker.selectOption(pendingIds[0]);await expect(manual.getByRole('button',{name:/^Продолжить ранее сохранённую пробу ·.*92/})).toBeVisible()
    await picker.selectOption(pendingIds[1]);await expect(manual.getByRole('button',{name:/^Продолжить ранее сохранённую пробу ·.*91/})).toBeVisible()
    await manual.getByText('Настроить вручную',{exact:true}).click()
    await expect(picker).toHaveCount(0);await expect(decision.getByRole('button',{name:/^Продолжить ранее сохранённую пробу/})).toHaveCount(0)
    expect(await snapshot()).toEqual(before)
    await page.screenshot({path:info.outputPath('pending-hidden-after-confirmation.png'),fullPage:true})
    return
  }
  // Changed goal must not surface a remembered bitterness recommendation.
  await goal('Больше сладости');await expect(memory).toHaveCount(0)
  expect(await snapshot()).toEqual(before)
  if(scenario==='stale-hash')await page.evaluate(()=>{
    const original=crypto.subtle.digest.bind(crypto.subtle)
    const gate=window as Window&{releaseMemoryHash?:()=>void}
    crypto.subtle.digest=async(algorithm,data)=>{
      if(new TextDecoder().decode(data).includes('brewmate.temperature-outcome-witness')){
        crypto.subtle.digest=original
        await new Promise<void>(resolve=>{gate.releaseMemoryHash=resolve})
      }
      return original(algorithm,data)
    }
  })
  await decision.locator('.guided-goal-choice > summary').click();await button('Меньше горечи').click()
  await expect(button('Слив: равномерно · изменить')).toBeVisible()
  if(scenario==='saved-mismatch'){
    await expect(memory).toBeVisible()
    await decision.getByText('План, фактические вливания и история',{exact:true}).click()
    const count=decision.getByLabel('Сколько вливаний было на деле? (необязательно)')
    const save=decision.getByRole('group',{name:'Сохранение наблюдений'})
    await count.fill('5');await save.getByRole('button',{name:'Сохранить ответы',exact:true}).click()
    await expect(save.getByRole('status')).toContainText('Ответы сохранены.')
    const savedFive=await snapshot(),key='brewmate.observation.v1.'+JSON.stringify([n.id,n.createdAt,n.startedAt])
    expect(JSON.parse(savedFive[key]).answers.pourCount).toBe(5)
    expect(savedFive['brewmate.logs.v1']).toBe(before['brewmate.logs.v1']);expect(savedFive['brewmate.recipes.v1']).toBe(before['brewmate.recipes.v1']);expect(outcomes(savedFive)).toEqual(storedOutcome)
    await count.fill('')
    await expect(memory).toHaveCount(0);await expect(decision.locator('.guided-values')).toHaveCount(0)
    await expect(button('Всё равно повторить')).toHaveCount(0)
    await expect(decision.getByText('Не могу подтвердить сопоставимость с прошлым результатом. Настрой пробу вручную.',{exact:true})).toBeVisible()
    expect(await snapshot()).toEqual(savedFive)
    await page.screenshot({path:info.outputPath('saved-five-blank-draft-blocked.png'),fullPage:true})
    await count.fill('3');await expect(memory).toHaveCount(0);await expect(decision.locator('.guided-values')).toHaveCount(0)
    expect(await snapshot()).toEqual(savedFive)
    await save.getByRole('button',{name:'Сохранить ответы',exact:true}).click()
    await expect(save.getByRole('status')).toContainText('Ответы сохранены.')
    await expect(memory).toBeVisible();await expect(button('Попробовать 92 °C')).toHaveCount(0)
    await expect(memory.getByRole('button',{name:'Да, сопоставимы',exact:true})).toBeVisible()
    const corrected=await snapshot();expect(JSON.parse(corrected[key]).answers.pourCount).toBe(3)
    expect(corrected['brewmate.logs.v1']).toBe(before['brewmate.logs.v1']);expect(corrected['brewmate.recipes.v1']).toBe(before['brewmate.recipes.v1']);expect(outcomes(corrected)).toEqual(storedOutcome)
    return
  }
  if(scenario==='unknown'||scenario==='skip'){
    await expect(memory).toHaveCount(0)
    await expect(button('Попробовать 92 °C')).toHaveCount(0)
    await expect(button('Повторить 93 °C')).toHaveCount(0)
    if(scenario==='unknown'){
      await expect(decision.getByText('Не могу подтвердить сопоставимость с прошлым результатом. Настрой пробу вручную.',{exact:true})).toBeVisible()
      await expect(decision.locator('.guided-values')).toHaveCount(0)
      await expect(button('Всё равно повторить')).toHaveCount(0)
    }
    expect(await snapshot()).toEqual(before)
    return
  }
  if(scenario==='stale-hash'){
    await expect.poll(()=>page.evaluate(()=>!!(window as Window&{releaseMemoryHash?:()=>void}).releaseMemoryHash)).toBe(true)
    await expect(decision.getByText('Проверяю прошлое сравнение…',{exact:true})).toBeVisible()
    await expect(memory).toHaveCount(0);await expect(decision.locator('.guided-values')).toHaveCount(0)
    await expect(button('Всё равно повторить')).toHaveCount(0)
    await page.evaluate(id=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows.find((row:{id:string})=>row.id===id).notes='Новое свидетельство при проверке';localStorage.setItem(key,JSON.stringify(rows))},s.id)
    const changed=await snapshot()
    await page.evaluate(()=>(window as Window&{releaseMemoryHash?:()=>void}).releaseMemoryHash!())
    await expect(decision.getByText('Не могу подтвердить прошлое сравнение. Настрой пробу вручную.',{exact:true})).toBeVisible()
    await expect(memory).toHaveCount(0);await expect(decision.locator('.guided-values')).toHaveCount(0)
    await expect(button('Всё равно повторить')).toHaveCount(0)
    expect(await snapshot()).toEqual(changed)
    return
  }
  await page.screenshot({path:info.outputPath('before-memory-confirmation.png'),fullPage:true})
  console.log(JSON.stringify({source:{id:s.id,createdAt:s.createdAt,startedAt:s.startedAt,tempC:s.tempC},child:{id:c.id,createdAt:c.createdAt,startedAt:c.startedAt,tempC:c.tempC},newCup:{id:n.id,createdAt:n.createdAt,startedAt:n.startedAt,tempC:n.tempC},link:before['brewmate.trial-source.v1.'+n.recipeId],memoryCount:await memory.count(),guidance:await decision.innerText(),unchanged:JSON.stringify(await snapshot())===JSON.stringify(before)}))
  expect(await snapshot()).toEqual(before)
  const action=button(previous==='better'?'Попробовать 92 °C':'Повторить 93 °C')
  await expect.soft(memory,'prior explicit comparative verdict must be offered as a fresh comparable context, not a generic 92 suggestion').toHaveCount(1)
  expect.soft(await button('Попробовать этот вариант').count(),'one fresh comparison confirmation precedes a competing numeric recommendation').toBe(0)
  expect.soft(await button('Всё равно повторить').count(),'previous duplicate-trial action must not bypass fresh outcome confirmation').toBe(0)
  expect.soft(await decision.locator('.guided-values').count(),'no generic numerical temperature proposal before fresh confirmation').toBe(0)
  if(!(await memory.isVisible()))return // only after explicit RED assertions above
  await expect(memory).toContainText('Меньше горечи')
  await expect(memory).toContainText(/93\s*→\s*92\s*°C/)
  await expect(memory).toContainText(previous==='better'?'Горечь стала меньше':'Горечь стала больше')
  await expect(action).toHaveCount(0)
  if(scenario==='better'||scenario==='worse')await captureMemoryGeometry('before-confirm')
  await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
  await expect(action).toHaveCount(1);await expect(action).toBeVisible()
  if(scenario==='better'){
    // A changed goal and a route round-trip each invalidate an already
    // reaffirmed comparison, even though all retained bytes are unchanged.
    await decision.locator('.guided-goal-choice > summary').click();await button('Больше сладости').click()
    await expect(memory).toHaveCount(0);await expect(action).toHaveCount(0)
    await decision.locator('.guided-goal-choice > summary').click();await button('Меньше горечи').click()
    await expect(memory).toBeVisible();await expect(action).toHaveCount(0)
    await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click();await expect(action).toBeVisible()
    await page.goto('/#/journal/'+s.id);await page.goto('/#/journal/'+n.id)
    await goal('Меньше горечи');await expect(memory).toBeVisible();await expect(action).toHaveCount(0)
    await memory.getByRole('button',{name:'Да, сопоставимы',exact:true}).click();await expect(action).toBeVisible()
  }
  await expect(button('Попробовать этот вариант')).toHaveCount(0)
  await expect(button('Всё равно повторить')).toHaveCount(0)
  expect(await snapshot()).toEqual(before)
  if(scenario==='better'||scenario==='worse'){
    await expect(memory.getByRole('heading')).toHaveText(previous==='better'?'Проверить 92 °C':'Оставить 93 °C')
    await expect(memory).not.toContainText('93 → 92 °C')
    await expect(memory).toContainText(previous==='better'?'В прошлой пробе (план 92 °C) ты отметил меньше горечи.':'В прошлой пробе (план 92 °C) ты отметил больше горечи.')
    await captureMemoryGeometry('after-confirm')
  }
  await page.screenshot({path:info.outputPath('personal-hypothesis.png'),fullPage:true})
  await memory.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  await page.screenshot({path:info.outputPath('personal-hypothesis-viewport.png')})
  if(scenario==='lost-record'||scenario==='lost-link'){
    const lostKey=scenario==='lost-record'?outcomeKey:'brewmate.trial-source.v1.'+n.recipeId
    const other=await page.context().newPage()
    try{
      await other.goto('/#/recipes');await other.evaluate(key=>localStorage.removeItem(key),lostKey)
      await expect(memory).toHaveCount(0);await expect(action).toHaveCount(0)
      await expect(decision.getByText('Не могу подтвердить сопоставимость с прошлым результатом. Настрой пробу вручную.',{exact:true})).toBeVisible()
      await expect(decision.locator('.guided-values')).toHaveCount(0)
      await expect(button('Всё равно повторить')).toHaveCount(0);await expect(button('Попробовать этот вариант')).toHaveCount(0)
      const expected={...before};delete expected[lostKey]
      expect(await snapshot()).toEqual(expected)
      await page.screenshot({path:info.outputPath('lost-memory-blocked.png'),fullPage:true})
      // A deliberately different goal then returning to bitter is a new
      // neutral context; missing initial history must not be a sticky veto.
      await decision.locator('.guided-goal-choice > summary').click();await button('Больше сладости').click()
      await decision.locator('.guided-goal-choice > summary').click();await button('Меньше горечи').click()
      await expect(memory).toHaveCount(0);await expect(action).toHaveCount(0)
      await expect(decision.locator('.guided-values')).toContainText('92 °C')
      expect(await snapshot()).toEqual(expected)
    }finally{await other.close()}
    return
  }
  if(scenario==='stale-child'||scenario==='stale-new'){
    const target=scenario==='stale-child'?c.id:n.id
    await page.evaluate(id=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows.find((row:{id:string})=>row.id===id).notes='Новое свидетельство в той же вкладке';localStorage.setItem(key,JSON.stringify(rows))},target)
    const changed=await snapshot();await action.click()
    await expect(decision.getByRole('alert')).toContainText('Сравнение изменилось')
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    await expect(action).toHaveCount(0);await expect(decision.locator('.guided-values')).toHaveCount(0)
    await expect(button('Всё равно повторить')).toHaveCount(0)
    expect(await snapshot()).toEqual(changed)
    if(scenario==='stale-child'){
      // An observed stale token stays invalid after exact-byte reversion;
      // only a new screen and fresh reaffirmation can offer an action.
      await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw),before['brewmate.logs.v1'])
      await page.reload();await goal('Меньше горечи')
      await expect(memory).toBeVisible();await expect(action).toHaveCount(0)
      await expect(memory.getByRole('button',{name:'Да, сопоставимы',exact:true})).toBeVisible()
      expect(await snapshot()).toEqual(before)
    }
    return
  }
  await action.click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const after=await snapshot(),[newTrial,...retained]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
  expect(JSON.stringify(retained)).toBe(before['brewmate.recipes.v1'])
  const expected=previous==='better'?c:n
  expect(newTrial).toMatchObject({tempC:expected.tempC,doseG:expected.doseG,waterG:expected.waterG,grind:expected.grind,steps:expected.steps,waterPlan:expected.waterPlan,beanId:expected.beanId})
  expect(after['brewmate.trial-source.v1.'+newTrial.id]).toBe(JSON.stringify(previous==='better'?[n.id,n.createdAt]:[n.id,n.createdAt,'repeat']))
  expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  expect(after['brewmate.extraction-records.v1']).toBe(before['brewmate.extraction-records.v1'])
  expect(outcomes(after)).toEqual(storedOutcome)
})
