import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const water = { name: 'Профиль A', gh: 60, alkalinity: 30, tds: 100 }
const changedWater = { name: 'Профиль B', gh: 70, alkalinity: 35, tds: 130 }
const lot = { id: 'mocca-strength-lot', name: 'Кения', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
const plan: Recipe = {
  id: 'mocca-strength-plan', title: 'Moccamaster · сравнение', method: 'moccamaster', doseG: 30, waterG: 500, tempC: 93,
  beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water, grind: { size: 'medium', grinder, setting: '24 клика' },
  steps: [{ duration: 300, pourTo: 500 }], createdAt: 1,
}
const goal = 'Меньше крепости'
const answers = ['Меньше', 'Так же', 'Больше', 'Не знаю']
const scenarios = [
  { scenario: 'same pair', width: 390 }, { scenario: 'same pair', width: 320 },
  { scenario: 'changed goal', width: 390 }, { scenario: 'delayed second', width: 390 },
  { scenario: 'same selected water', width: 390 }, { scenario: 'changed selected water', width: 390 },
]
for (const { scenario, width } of scenarios) {
  test('Moccamaster perceived strength · ' + scenario + ' · ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    // Only the recipe and ingredient/equipment profiles. Neither timer nor plan
    // measures machine flow, physical temperature or actual water.
    const selectedWater = scenario === 'same selected water' || scenario === 'changed selected water'
    await page.addInitScript(({ plan, lot, water, changedWater, selectedWater }) => {
      if (localStorage.getItem('brewmate.recipes.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
      localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...water, id: 'a' }, ...(selectedWater ? [{ ...changedWater, id: 'b' }] : [])]))
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: plan.grind?.grinder, calibration: {} }))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
    }, { plan, lot, water, changedWater, selectedWater })
    const panel = page.getByRole('region', { name: 'Быстрая оценка' })
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    const snapshot = () => page.evaluate(() => Object.fromEntries(
      Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)!]),
    ))
    const values = panel.locator('.guided-values:visible')
    const tryPlan = button('Попробовать этот вариант')
    const verdict = panel.getByRole('group', { name: /крепост.*исходной чашк/i })
    const confirm = button('Подтверждаю условия')
    const noNextStep = async () => {
      await expect(values).toHaveCount(0)
      await expect(tryPlan).toBeHidden()
      await expect(panel.getByRole('button', { name: /^(Продолжить пробу|Попробовать .* г|Повторить удачный план)/i })).toHaveCount(0)
      await expect(panel.getByText('Проверить прямо сейчас · если чашка ещё есть', { exact: true })).toHaveCount(0)
    }
    const brew = async (second: boolean) => {
      // Every cup keeps actual water unknown unless deliberately selected here.
      const picker=page.getByRole('combobox', { name: /Вода для этой чашки/ })
      await expect(picker).toHaveValue('')
      if(selectedWater)await picker.selectOption(second&&scenario==='changed selected water'?'profile:b':'profile:a')
      const seconds = second && scenario === 'delayed second' ? 780 : 300
      await page.clock.fastForward(1_000)
      await page.getByRole('button', { name: 'Старт', exact: true }).click()
      await page.clock.fastForward(seconds * 1000)
      await expect(page.getByRole('timer')).toHaveText(seconds === 780 ? '13:00' : '5:00')
      const finish = page.getByRole('button', { name: 'Завершить заваривание', exact: true })
      if (await finish.isVisible()) await finish.click()
      await page.getByRole('button', { name: /Записать в журнал/ }).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      await expect(button('Да')).toBeVisible()
      const before = await snapshot()
      const logs = JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
      expect(logs).toHaveLength(second ? 2 : 1)
      const cup = logs[0]
      expect(cup).toMatchObject({
        method: 'moccamaster', doseG: second ? 28.5 : 30, waterG: 500, tempC: 93, steps: plan.steps,
        beanId: lot.id, beanRoastDate: lot.roastDate, grind: plan.grind, waterPlan: water, durationS: seconds,
        provenance: { fields: { durationS: { kind: 'timer', clock: 'app_wall_clock' } } },
      })
      if(selectedWater){
        expect(cup.waterSnapshot).toEqual(second&&scenario==='changed selected water'?changedWater:water)
        expect(cup.provenance?.fields?.waterSnapshot).toMatchObject({kind:'user_selected',context:'brew_context'})
      }else expect(cup.waterSnapshot).toBeUndefined()
      expect(cup.createdAt - cup.startedAt!).toBe(seconds * 1_000)
      await button('Да').click()
      const chosenGoal = second && scenario === 'changed goal' ? 'Больше сладости' : goal
      await button(chosenGoal).click()
      await expect(panel.locator('.guided-goal-choice > summary')).toContainText(chosenGoal)
      expect(await snapshot()).toEqual(before)
      return { logs, cup, before }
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
    await expect(values.locator('strong')).toHaveText(['30 г', /28[.,]5 г/])
    await expect(tryPlan).toBeVisible()
    await panel.screenshot({ path: info.outputPath('source.png') })
    expect(await snapshot()).toEqual(source.before)
    await tryPlan.click()
    const { logs, cup, before } = await brew(true)
    const recipes = JSON.parse(before['brewmate.recipes.v1']) as Recipe[]
    expect(recipes).toHaveLength(2)
    expect(recipes.find(r => r.id === plan.id)).toEqual(JSON.parse(source.before['brewmate.recipes.v1'])[0])
    expect(recipes.find(r => r.id === cup.recipeId)).toMatchObject({
      doseG: 28.5, waterG: 500, tempC: plan.tempC, grind: plan.grind, steps: plan.steps, waterPlan: water,
    })
    expect(logs[1]).toEqual(source.cup)
    expect(cup.id).not.toBe(source.cup.id)
    expect(cup.startedAt).toBeGreaterThan(source.cup.createdAt)
    const link = 'brewmate.trial-source.v1.' + cup.recipeId
    expect(before[link]).toBe(JSON.stringify([source.cup.id, source.cup.createdAt]))
    expect(before).toEqual({ ...source.before, [link]: before[link],
      'brewmate.recipes.v1': before['brewmate.recipes.v1'], 'brewmate.logs.v1': before['brewmate.logs.v1'] })
    if (scenario === 'delayed second') {
      await panel.getByRole('group', { name: 'Что было на самом деле' }).getByRole('button', { name: 'Медленнее', exact: true }).click()
      const phase = panel.getByRole('group', { name: 'Что затянулось в Moccamaster', exact: true })
      await phase.getByRole('button', { name: 'Вода медленно стекала после подачи', exact: true }).click()
      await expect(button('Повторить исходный план')).toBeVisible()
    }
    const visible = await panel.innerText()
    const counts = { numeric: await values.count(), trial: await tryPlan.count(), confirm: await confirm.count(), verdict: await verdict.count() }
    console.log(JSON.stringify({ scenario, doses: logs.map(c => c.doseG), actualWater: logs.map(c=>c.waterSnapshot??'unknown'), linked: true,
      timer: logs.map(c => c.durationS), numbers: await values.locator('strong').allTextContents(), counts, visible }))
    await writeFile(info.outputPath('evidence.json'), JSON.stringify({ visible, counts, source: source.before, before }, null, 2))
    await panel.screenshot({ path: info.outputPath('before-comparison.png') })
    expect(await snapshot()).toEqual(before)
    if(scenario==='changed selected water'){
      await noNextStep();await expect(confirm).toBeHidden();await expect(verdict).toHaveCount(0)
      await expect(panel.getByText('Не могу подтвердить сопоставимость чашек. Проверь условия перед новой пробой.',{exact:true})).toBeVisible()
      expect(await snapshot()).toEqual(before);return
    }
    if (scenario !== 'same pair' && scenario !== 'same selected water') {
      await expect(verdict).toHaveCount(0)
      await expect(confirm).toBeHidden()
      if (scenario === 'delayed second') await noNextStep()
      else await expect(panel.getByText(/Проверить сладость при остывании/)).toBeVisible()
      return
    }

    // Treat unknown actual water and conditions as an explicit question before
    // any further directional advice, not as measured equality.
    expect(counts).toEqual({ numeric: 0, trial: 0, confirm: selectedWater?0:1, verdict: 0 })
    if(selectedWater){
      await expect(button('Да, цель была той же')).toBeVisible()
      await expect(verdict).toHaveCount(0)
      await button('Да, цель была той же').click()
      await expect(panel.getByText(/Цель подтверждена.*сопоставим.*вод[аыуеой]/i)).toBeVisible()
      await expect(panel.getByText(/Профили фактической воды совпадают, это не замер её состава/)).toBeVisible()
      expect(await snapshot()).toEqual(before)
    }else{
      await expect(panel.getByText(/исходн.*крепост.*сопоставим/i)).toBeVisible()
      await expect(panel.getByText(/исходн.*крепост.*сопоставим.*вод[аыуеой]/i)).toBeVisible()
    }
    await confirm.click()
    await expect(verdict).toBeVisible()
    await expect(verdict).not.toContainText(/TDS|тело|плотност/i)
    await noNextStep()
    expect(await snapshot()).toEqual(before)
    for (const answer of answers) await expect(verdict.getByRole('button', { name: answer, exact: true })).toBeVisible()
    await button('Не сравнивать сейчас').click()
    await expect(verdict).toHaveCount(0)
    await noNextStep()
    expect(await snapshot()).toEqual(before)
    await button('Сравнить снова').click()
    if(selectedWater)await button('Да, цель была той же').click()
    await confirm.click()
    for (const answer of answers) {
      const choice = verdict.getByRole('button', { name: answer, exact: true })
      await choice.click()
      await expect(choice).toHaveAttribute('aria-pressed', 'true')
      await expect(verdict.getByRole('button', { pressed: true })).toHaveCount(1)
      await noNextStep()
      expect(await snapshot()).toEqual(before)
    }
  })
}
