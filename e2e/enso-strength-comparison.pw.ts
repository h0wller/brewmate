import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const water = { name: 'Профиль A', gh: 60, alkalinity: 30, tds: 100 }
const other = { name: 'Профиль B', gh: 80, alkalinity: 45, tds: 140 }
const lot = { id: 'strength-lot', name: 'Кения', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
const plan: Recipe = {
  id: 'strength-plan', title: 'V60 · сравнение', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water, grind: { size: 'medium', grinder, setting: '24 клика' },
  steps: [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: 150 }, { duration: 90, pourTo: 250 }], createdAt: 1,
}
const goal = 'Меньше крепости'
const answers = ['Меньше', 'Так же', 'Больше', 'Не знаю']

for (const {scenario,width} of [{scenario:'same pair',width:390},{scenario:'changed goal',width:390},{scenario:'changed water',width:390},{scenario:'same pair',width:320}]) {
  test('V60 perceived strength · ' + scenario + ' · ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width===320?568:844 })
    // Only the starting recipe and equipment/ingredient profiles. No cups or outcomes.
    await page.addInitScript(({ plan, lot, water, other }) => {
      if (localStorage.getItem('brewmate.recipes.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
      localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...water, id: 'a' }, { ...other, id: 'b' }]))
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: plan.grind?.grinder, calibration: {} }))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
    }, { plan, lot, water, other })
    const panel = page.getByRole('region', { name: 'Быстрая оценка' })
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    const snapshot = () => page.evaluate(() => Object.fromEntries(
      Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)!]),
    ))
    const values = panel.locator('.guided-values:visible')
    const tryPlan = button('Попробовать этот вариант')
    const verdict = panel.getByRole('group', { name: /крепост.*исходной чашк/i })
    const confirm = button('Подтверждаю условия')
    const manual = panel.locator('details.taste-manual > summary')
    const noNextStep = async () => {
      await expect(values).toHaveCount(0)
      await expect(tryPlan).toBeHidden()
      await expect(panel.getByRole('button', { name: /^(Продолжить пробу|Попробовать .* г|Повторить удачный план)/i })).toHaveCount(0)
      await expect(panel.getByText('Другая проба V60: температура или вливания',{exact:true})).toHaveCount(0)
      await expect(panel.getByText('Проверить прямо сейчас · если чашка ещё есть',{exact:true})).toHaveCount(0)
    }
    const brew = async (second: boolean) => {
      const changed = second && scenario === 'changed water'
      await page.getByRole('combobox', { name: /Вода для этой чашки/ }).selectOption(changed ? 'profile:b' : 'profile:a')
      await page.clock.fastForward(1_000)
      await page.getByRole('button', { name: 'Старт', exact: true }).click()
      await page.clock.fastForward(180_000)
      await expect(page.getByRole('timer')).toHaveText('3:00')
      await page.getByRole('button', { name: /Записать в журнал/ }).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      await expect(button('Да')).toBeVisible()
      const before = await snapshot()
      const logs = JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
      expect(logs).toHaveLength(second ? 2 : 1)
      const cup = logs[0]
      expect(cup).toMatchObject({
        method: 'v60', doseG: second ? 14.3 : 15, waterG: 250, tempC: 93, steps: plan.steps,
        beanId: lot.id, beanRoastDate: lot.roastDate, grind: plan.grind, waterPlan: water,
        waterSnapshot: changed ? other : water, durationS: 180,
        provenance: { fields: { durationS: { kind: 'timer', clock: 'app_wall_clock' } } },
      })
      expect(cup.createdAt - cup.startedAt!).toBe(180_000)
      await button('Да').click()
      await button(goal).click()
      await expect(panel.locator('.guided-goal-choice > summary')).toContainText(goal)
      await button('Равномерно').click()
      await expect(button('Слив: равномерно · изменить')).toBeVisible()
      expect(await snapshot()).toEqual(before)
      await button('Сохранить ответы').click()
      await expect(panel.getByText('Ответы сохранены.', { exact: true })).toBeVisible()
      const after = await snapshot()
      const key = 'brewmate.observation.v1.' + JSON.stringify([cup.id, cup.createdAt, cup.startedAt])
      expect(JSON.parse(after[key])).toMatchObject({ source: 'user_reported', answers: { flow: 'normal' } })
      expect(after).toEqual({ ...before, [key]: after[key] })
      return { logs, cup, after }
    }

    await page.goto('/#/recipes')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await page.getByText(plan.title, { exact: true }).click()
    await page.clock.install()
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
    const source = await brew(false)
    expect(source.cup.recipeId).toBe(plan.id)
    await expect(verdict).toHaveCount(0)
    await expect(values.locator('strong')).toHaveText(['15 г', /14[.,]3 г/])
    await expect(tryPlan).toBeVisible()
    await panel.screenshot({ path: info.outputPath('source.png') })
    expect(await snapshot()).toEqual(source.after)
    await tryPlan.click()
    const { logs, cup, after } = await brew(true)
    const recipes = JSON.parse(after['brewmate.recipes.v1']) as Recipe[]
    expect(recipes).toHaveLength(2)
    expect(recipes.find(r => r.id === plan.id)).toEqual(JSON.parse(source.after['brewmate.recipes.v1'])[0])
    expect(recipes.find(r => r.id === cup.recipeId)).toMatchObject({ doseG: 14.3 })
    expect(logs[1]).toEqual(source.cup)
    expect(cup.id).not.toBe(source.cup.id)
    expect(cup.startedAt).toBeGreaterThan(source.cup.createdAt)
    expect(after['brewmate.trial-source.v1.' + cup.recipeId]).toBe(JSON.stringify([source.cup.id, source.cup.createdAt]))
    expect(after['brewmate.extraction-records.v1']).toBeUndefined()
    expect(Object.keys(after).filter(k => k.includes('outcome'))).toEqual([])
    for (const key of Object.keys(source.after).filter(k => k.startsWith('brewmate.observation.'))) {
      expect(after[key]).toBe(source.after[key])
    }
    const switchGoal = async (label: string) => {
      const summary = panel.locator('.guided-goal-choice > summary')
      await summary.click()
      await button(label).click()
      await expect(summary).toContainText(label)
    }
    if (scenario === 'changed goal') await switchGoal('Больше сладости')
    const visible = await panel.innerText()
    console.log({ scenario, doses: logs.map(c => c.doseG), water: logs.map(c => c.waterSnapshot?.name),
      timer: logs.map(c => c.durationS), linked: true, flows: 'normal / normal', visible })
    await writeFile(info.outputPath('evidence.json'), JSON.stringify({ visible, after }, null, 2))
    await panel.screenshot({ path: info.outputPath('before-comparison.png') })
    expect(await snapshot()).toEqual(after)
    if (scenario !== 'same pair') {
      await expect(verdict).toHaveCount(0)
      await expect(confirm).toBeHidden()
      await expect(panel.getByText(/Сохранённый результат.*крепост/i)).toHaveCount(0)
      if(scenario==='changed water'){
        // Different actual water means no old comparison, not a prior outcome.
        await expect(values.locator('strong')).toHaveText([/14[.,]3 г/,/13[.,]6 г/])
        await expect(panel.getByText(/^(Уменьши дозу|Проверить менее крепкую чашку)$/)).toBeVisible()
        await expect(tryPlan).toBeVisible()
      }
      expect(await snapshot()).toEqual(after)
      return
    }

    // No target for a third dose. An explicit comparison precedes any further change.
    await noNextStep()
    await expect(verdict).toHaveCount(0)
    await expect(panel.getByText(/исходн.*крепост.*сопоставим/i)).toBeVisible()
    await confirm.click()
    await expect(verdict).toBeVisible()
    if(width===320){
      const targets=verdict.getByRole('button')
      await expect(targets).toHaveCount(4)
      for(const target of await targets.all()){
        const bounds=await target.evaluate(el=>{
          el.scrollIntoView({block:'center',behavior:'instant'})
          const box=el.getBoundingClientRect(),at=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)
          return {width:box.width,height:box.height,hit:!!at&&el.contains(at)}
        })
        expect(bounds.width).toBeGreaterThanOrEqual(44);expect(bounds.height).toBeGreaterThanOrEqual(44);expect(bounds.hit).toBe(true)
      }
      await verdict.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      await page.screenshot({path:info.outputPath('confirmed-320-viewport.png')})
    }
    await expect(verdict).not.toContainText(/TDS|тело|плотност/i)
    await noNextStep()
    expect(await snapshot()).toEqual(after)
    for (const answer of answers) await expect(verdict.getByRole('button', { name: answer, exact: true })).toBeVisible()
    await button('Не сравнивать сейчас').click()
    await expect(verdict).toHaveCount(0)
    await expect(manual).toBeVisible()
    await noNextStep()
    expect(await snapshot()).toEqual(after)
    await button('Сравнить снова').click()
    await confirm.click()
    await expect(verdict.getByRole('button', { pressed: true })).toHaveCount(0)
    for (const answer of answers) {
      const choice = verdict.getByRole('button', { name: answer, exact: true })
      await choice.click()
      await expect(choice).toHaveAttribute('aria-pressed', 'true')
      await expect(verdict.getByRole('button', { pressed: true })).toHaveCount(1)
      expect(await snapshot()).toEqual(after)
    }
    await noNextStep()
    if(width===320){await verdict.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:info.outputPath('selected-320-viewport.png')})}
    await expect(manual).toBeVisible()
    await switchGoal('Больше сладости')
    await expect(verdict).toHaveCount(0)
    await switchGoal(goal)
    await noNextStep()
    await expect(verdict).toHaveCount(0)
    await confirm.click()
    await expect(verdict.getByRole('button', { pressed: true })).toHaveCount(0)
    expect(await snapshot()).toEqual(after)
    // Refusal stays manual-only; a fresh confirmation is required after reopening.
    await button('Условия подтверждены · Изменить').click()
    await button('Не могу подтвердить условия').click()
    await expect(verdict).toHaveCount(0)
    await noNextStep()
    expect(await snapshot()).toEqual(after)
    await confirm.click()
    await expect(verdict.getByRole('button', { pressed: true })).toHaveCount(0)
    // Same-tab source linkage disappears after affirmation. Clicking a result
    // must re-read the real link; exact reversion does not release a stale choice.
    const key='brewmate.trial-source.v1.'+cup.recipeId
    await page.evaluate(k=>localStorage.removeItem(k),key)
    const removed=await snapshot()
    expect(removed).toEqual(Object.fromEntries(Object.entries(after).filter(([k])=>k!==key)))
    await verdict.getByRole('button',{name:'Меньше',exact:true}).click()
    await expect(panel.getByRole('alert')).toContainText('Сравнение изменилось')
    await expect(verdict).toHaveCount(0)
    await noNextStep()
    await expect(manual).toBeVisible()
    expect(await snapshot()).toEqual(removed)
    await page.evaluate(({key,value})=>localStorage.setItem(key,value),{key,value:after[key]})
    await noNextStep()
    await expect(verdict).toHaveCount(0)
    expect(await snapshot()).toEqual(after)
    await switchGoal('Больше сладости')
    await switchGoal(goal)
    await noNextStep()
    await confirm.click()
    await expect(verdict.getByRole('button',{pressed:true})).toHaveCount(0)
    expect(await snapshot()).toEqual(after)
  })
}
