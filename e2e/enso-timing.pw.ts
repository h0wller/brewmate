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
