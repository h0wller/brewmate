import { expect, test } from '@playwright/test'
import { createBrewLogProvenance } from '../src/brewlog/provenance'
import type { BrewLog } from '../src/types'

test('Moccamaster dose comes from this brew, not its live recipe or water amount', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const log: BrewLog = {
    id: 'moccamaster-cup', title: 'Проба Moccamaster', recipeId: 'live-recipe', method: 'moccamaster',
    doseG: 65, waterG: 1002, tempC: 96, durationS: 1, startedAt: 1000, createdAt: 2000,
    steps: [{ duration: 30, pourTo: 50, note: 'Смочить кофе' }, { duration: 270, pourTo: 1002, note: 'Дождаться окончания' }],
  }
  await page.addInitScript(log => {
    if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', JSON.stringify([log]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      id: log.recipeId, title: 'Отредактированный Moccamaster', method: log.method,
      doseG: 55, waterG: log.waterG, tempC: log.tempC, steps: log.steps, createdAt: 3000,
    }]))
  }, { ...log, provenance: createBrewLogProvenance(log, 2000) })
  await page.goto('/#/journal/moccamaster-cup')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()

  const study = await page.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  const question = decision.getByRole('heading', { name: 'Хочешь улучшить?' })
  await expect(question).toBeVisible()
  // The primary question and its answers stay compact; secondary record
  // controls live below them (and are collapsible in the Study layout).
  const questionBox = await question.boundingBox()
  const answersBox = await decision.getByRole('group', { name: 'Хочешь улучшить?' }).boundingBox()
  expect(questionBox && answersBox && answersBox.y + answersBox.height - questionBox.y).toBeLessThan(160)
  const stored = decision.locator('details.guided-stored-decision')
  if (study && await stored.count() && !await stored.evaluate(el => (el as HTMLDetailsElement).open))
    await stored.locator(':scope > summary').click()
  await decision.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(decision.getByRole('button', { name: 'Сохранить удачный план' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Как получилась чашка?' })).toBeVisible()
  await page.getByRole('button', { name: 'Оценка: 4 из 5' }).click()
  const notes = page.getByLabel('Заметка о вкусе или следующей пробе')
  await notes.fill('Карамель. Повторить.')
  const details = page.getByText('Детали заваривания', { exact: true })
  await expect(page.getByLabel('Зерно', { exact: true })).not.toBeVisible()
  await details.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Зерно', { exact: true })).toBeVisible()
  await expect(page.getByText('Температура по плану: 96 °C')).toBeVisible()
  const plan = page.getByRole('region', { name: 'Шаги по плану' })
  await expect(plan.getByText('Показаний весов нет. Ниже только план этой чашки.')).toBeVisible()
  await expect(plan.getByRole('listitem')).toHaveText([
    'Смочить кофе0:00 → 0:30 · 50 г воды к концу шага',
    'Дождаться окончания0:30 → 5:00 · 1002 г воды к концу шага',
  ])
  await details.click()
  await expect(page.getByLabel('Зерно', { exact: true })).not.toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  if (study) await page.getByRole('button', { name: 'Добавить замер', exact: true }).click()
  else await page.getByText('Измерения TDS и EY', { exact: true }).click()
  const panel = page.getByRole('region', { name: study ? 'Замер TDS и EY' : 'Экстракция', exact: true })
  const dose = panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  const mass = panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true })
  await expect(dose).not.toBeVisible()
  const doseSummary = panel.locator('summary').filter({ hasText: 'Рассчитать EY' })
  await expect(doseSummary).toHaveText('Рассчитать EY или записать массы · доза по плану 65 г, не подтверждена')
  await doseSummary.click()
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder','По плану: 65 г')
  await expect(mass).toHaveValue('')
  await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,3')
  await mass.fill('900')
  await panel.getByRole('checkbox', { name: 'Я использовал 65 г кофе' }).check()
  await panel.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(panel.getByRole('listitem')).toContainText('расчётный EY 18%')
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder','По плану: 65 г')
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!)[0])
  expect(saved).toMatchObject({ doseG: 65, rating: 4, notes: 'Карамель. Повторить.' })
  const measurementBytes = await page.evaluate(() => localStorage.getItem('brewmate.extraction-records.v1'))
  await page.reload()
  await expect(notes).toHaveValue('Карамель. Повторить.')
  if (!study) {
    const disclosure = page.getByText('Измерения TDS и EY', { exact: true })
    if (!await disclosure.evaluate(el => el.parentElement?.hasAttribute('open'))) await disclosure.click()
  }
  await expect(panel.getByRole('listitem')).toContainText('расчётный EY 18%')
  expect(await page.evaluate(() => localStorage.getItem('brewmate.extraction-records.v1'))).toBe(measurementBytes)
})
