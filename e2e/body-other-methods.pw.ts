import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const plans: Recipe[] = [
  { id: 'body-switch', title: 'Switch 3:00', method: 'hario-switch', doseG: 15, waterG: 250, tempC: 92,
    createdAt: 1, grind: { size: 'medium' }, steps: [
      { duration: 120, pourTo: 250, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' },
    ] },
  { id: 'body-mocca', title: 'Moccamaster 5:00', method: 'moccamaster', doseG: 30, waterG: 500, tempC: 93,
    createdAt: 1, grind: { size: 'medium' }, steps: [{ duration: 300, pourTo: 500 }] },
]
const raw = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)!]),
))

const question=process.env.VITE_BM_RECIPE_STUDY==='1'?'Крепость нравится. Плотнее тело или насыщеннее?':'Крепость нравится. Хочешь более плотное ощущение во рту при той же крепости или более насыщенный напиток?'
const choices=['Плотнее, та же крепость','Насыщеннее','Не уверен'] as const
// Only seed a plan. Every case records its own cup through the timer.
for (const plan of plans) for (const scenario of ['ordinary no-liked','liked more','liked same','liked unknown','liked skip','liked late','liked early','liked stale'] as const) {
  const liked=scenario!=='ordinary no-liked'
  const width=scenario==='ordinary no-liked'?(plan.method==='hario-switch'?320:390):scenario==='liked more'?(plan.method==='hario-switch'?390:320):scenario==='liked unknown'?390:320
  test(plan.method + ' · Плотнее тело · ' + scenario + ' · '+width, async ({ page }, info) => {
    const isSwitch = plan.method === 'hario-switch'
    const seconds = scenario==='liked late'?780:scenario==='liked early'?30:isSwitch?180:300
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(value => {
      if (!localStorage.getItem('brewmate.recipes.v1')) localStorage.setItem('brewmate.recipes.v1', JSON.stringify([value]))
    }, plan)
    await page.goto('/#/recipes')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await page.getByText(plan.title, { exact: true }).click()
    if (isSwitch) {
      const note = page.getByRole('note', { name: 'Вместимость Switch' })
      await expect(note).toContainText('250 г воды')
      await expect(note).toContainText('Проверьте вместимость')
      await expect(note).toContainText('15 г кофе')
      console.log(await note.innerText())
    }
    await page.clock.install()
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    if (isSwitch) {
      const step = page.locator('.steps [aria-current="step"]')
      await expect(step).toContainText('Клапан: закрой вручную')
      if(seconds>=121){
        await page.clock.fastForward(121_000)
        await expect(step).toContainText('Клапан: открой вручную')
        await page.clock.fastForward((seconds-121)*1000)
      }else await page.clock.fastForward(seconds*1000)
    } else await page.clock.fastForward(seconds*1000)
    await expect(page.getByRole('timer')).toHaveText(`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`)
    if(isSwitch&&scenario==='liked early'){
      await page.getByRole('button',{name:'Пауза',exact:true}).click()
      await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
    }else{
      await page.getByRole('button', { name: 'Завершить заваривание', exact: true }).click()
      await page.getByRole('button', { name: /Записать в журнал/i }).click()
    }
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const decision = page.getByRole('region', { name: 'Быстрая оценка' })
    const button = (name: string) => decision.getByRole('button', { name, exact: true })
    await expect(button('Да')).toBeVisible()
    const before = await raw(page)
    const cups = JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
    expect(cups).toHaveLength(1)
    const [cup] = cups
    expect(cup).toMatchObject({ recipeId: plan.id, method: plan.method, doseG: plan.doseG, waterG: plan.waterG,
      tempC: plan.tempC, steps: plan.steps, durationS: seconds, provenance: { fields: {
        durationS: { kind: 'timer', clock: 'app_wall_clock' }, steps: { kind: 'recipe_snapshot', recipeId: plan.id },
      } } })
    expect(cup.createdAt - cup.startedAt!).toBe(seconds * 1000)
    await button('Да').click()
    const summary = decision.locator('details.taste-liked > summary')
    await summary.click()
    const strength = button('Крепость')
    await expect(strength).toHaveAttribute('aria-pressed', 'false')
    if (liked) await strength.click()
    await expect(strength).toHaveAttribute('aria-pressed', String(liked))
    await summary.click()
    await button('Плотнее тело').click()
    const goal = decision.locator('.guided-goal-choice > summary')
    await expect(goal).toContainText('Плотнее тело')
    await goal.click()
    await summary.click()
    await expect(strength).toHaveAttribute('aria-pressed', String(liked))
    await expect(button('Плотнее тело')).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ path: info.outputPath('selection.png'), fullPage: true })
    await goal.click()
    await expect(summary).toBeHidden()
    await page.screenshot({ path: info.outputPath('advice.png'), fullPage: true })
    expect(await raw(page)).toEqual(before)
    const proposal=decision.locator('.guided-proposal:visible')
    const values=proposal.locator('.guided-values:visible')
    const trial=button('Попробовать этот вариант'),repeat=button('Повторить исходный план')
    const bodyQuestion=decision.getByText(question,{exact:true})
    const manual=decision.locator('details.taste-manual > summary')
    const expectOrdinaryHypothesis=async()=>{
      await expect(proposal).toHaveCount(1)
      await expect(proposal.locator('.guided-parameter > span')).toHaveText(isSwitch?'Вода':'Кофе')
      await expect(values.locator('strong')).toHaveText(isSwitch?['250 г','238 г']:['30 г',/31[.,]5 г/])
      await expect(proposal).toContainText(isSwitch?'Без изменений: доза 15 г':'Без изменений: вода 500 г')
      if(isSwitch)await expect(proposal).toContainText('Закрытый залив: 250 → 238 г')
      await expect(trial).toBeVisible();await expect(trial).toBeEnabled()
      expect(await raw(page)).toEqual(before)
    }
    const noGuidedChange=async()=>{
      await expect(values).toHaveCount(0);await expect(trial).toHaveCount(0)
      expect(await raw(page)).toEqual(before)
    }
    const oneNewPlan=async(action:typeof trial,unchanged:boolean)=>{
      expect(await raw(page)).toEqual(before)
      await action.click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
      const after=await raw(page),[newRecipe,...old]=JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
      expect(JSON.stringify(old)).toBe(before['brewmate.recipes.v1']);expect(newRecipe.id).not.toBe(plan.id)
      const waterG=!unchanged&&isSwitch?238:plan.waterG,doseG=!unchanged&&!isSwitch?31.5:plan.doseG
      const steps=!unchanged&&isSwitch?plan.steps.map(step=>({...step,pourTo:238})):plan.steps
      expect(newRecipe).toMatchObject({method:plan.method,doseG,waterG,tempC:plan.tempC,grind:plan.grind,steps})
      expect(after).toEqual({...before,'brewmate.recipes.v1':after['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+newRecipe.id]:JSON.stringify(unchanged?[cup.id,cup.createdAt,'repeat']:[cup.id,cup.createdAt])})
      if(isSwitch){
        const note=page.getByRole('note',{name:'Вместимость Switch'})
        await expect(note).toContainText(`${waterG} г воды`);await expect(note).toContainText('15 г кофе')
      }
    }
    const counts={question:await bodyQuestion.count(),choices:await Promise.all(choices.map(name=>button(name).count())),
      proposal:await proposal.count(),values:await values.allTextContents(),trial:await trial.count(),repeat:await repeat.count(),skip:await button('Не сейчас').count()}
    console.log(JSON.stringify({kind:'cross-method-body',method:plan.method,scenario,width,seconds,id:cup.id,counts,advice:await decision.innerText(),rawUnchanged:true}))
    if(!liked){
      await expect(bodyQuestion).toHaveCount(0)
      await expectOrdinaryHypothesis()
      await page.screenshot({path:info.outputPath('positive-numeric.png'),fullPage:true})
      return
    }
    if(scenario==='liked late'||scenario==='liked early'){
      // A timing discrepancy takes priority over the body preference; the
      // phase is an actual operator selection, not inferred machine telemetry.
      await expect(bodyQuestion).toHaveCount(0);await noGuidedChange()
      if(scenario==='liked late'){
        if(!isSwitch)await decision.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Медленнее',exact:true}).click()
        const phase=decision.getByRole('group',{name:isSwitch?'Что затянулось в Switch':'Что затянулось в Moccamaster',exact:true})
        await expect(phase).toBeVisible();await expect(phase.getByRole('button')).toHaveCount(5)
        const reported=phase.getByRole('button',{name:isSwitch?'Дольше держал клапан закрытым':'Кофеварка дольше подавала воду',exact:true})
        await reported.click();await expect(reported).toHaveAttribute('aria-pressed','true')
      }
      await expect(bodyQuestion).toHaveCount(0);await noGuidedChange()
      await expect(repeat).toBeVisible();await expect(manual).toBeVisible()
      await page.screenshot({path:info.outputPath('timing-before-body.png'),fullPage:true})
      await oneNewPlan(repeat,true)
      return
    }
    // Normative gate: before any explicit choice, no automatic numeric proposal
    // or competing repeat/changed CTA. Actual old baseline is recorded above.
    expect(counts).toEqual({question:1,choices:[1,1,1],proposal:0,values:[],trial:0,repeat:0,skip:1})
    await expect(bodyQuestion).toBeVisible();for(const name of choices)await expect(button(name)).toBeVisible()
    await noGuidedChange()
    await button(scenario==='liked more'||scenario==='liked stale'?'Насыщеннее':scenario==='liked same'?'Плотнее, та же крепость':scenario==='liked unknown'?'Не уверен':'Не сейчас').click()
    if(scenario==='liked stale'){
      await expectOrdinaryHypothesis()
      await page.evaluate(()=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows[0].notes='QA · source changed';localStorage.setItem(key,JSON.stringify(rows))})
      const changed=await raw(page)
      expect(changed).toEqual({...before,'brewmate.logs.v1':changed['brewmate.logs.v1']})
      await trial.click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      await expect(decision.getByRole('alert')).toContainText(/Исходная чашка изменилась|Ответы изменились/)
      await expect(values).toHaveCount(0);await expect(trial).toHaveCount(0)
      expect(await raw(page)).toEqual(changed)
      await page.evaluate(value=>localStorage.setItem('brewmate.logs.v1',value),before['brewmate.logs.v1'])
      expect(await raw(page)).toEqual(before)
      await page.reload();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      await button('Да').click();await decision.locator('details.taste-liked > summary').click();await button('Крепость').click()
      await decision.locator('details.taste-liked > summary').click();await button('Плотнее тело').click()
      await expect(bodyQuestion).toBeVisible();await noGuidedChange()
      return
    }
    if(scenario==='liked more'){
      await expectOrdinaryHypothesis();await page.screenshot({path:info.outputPath('explicit-more.png'),fullPage:true})
      await oneNewPlan(trial,false)
    }else if(scenario==='liked skip'){
      await noGuidedChange();await expect(bodyQuestion).toHaveCount(0);await expect(manual).toBeVisible()
    }else{
      await noGuidedChange();await expect(repeat).toBeVisible();await expect(repeat).toBeEnabled();await expect(manual).toBeVisible()
      await page.screenshot({path:info.outputPath('explicit-control.png'),fullPage:true})
      if(scenario==='liked same')await oneNewPlan(repeat,true)
    }
    await page.screenshot({path:info.outputPath('after-choice.png'),fullPage:true})
  })
}
