import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

test.use({ viewport: { width: 320, height: 720 } })

test('compares actual extraction offline and clears inputs when the selected cups change', async ({ context, page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const a: BrewLog = {
    id: 'extraction-a', title: 'V60 A', recipeId: 'v60-plan', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, startedAt: 1, createdAt: 100001, durationS: 90,
    steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 250 }],
    curve: [{ t: 0, g: 0 }, { t: 30, g: 45 }, { t: 90, g: 250 }],
  }
  const journal = JSON.stringify([a, { ...a, id: 'extraction-b', title: 'V60 B' }, { ...a, id: 'extraction-c', title: 'V60 C' }])
  await context.addInitScript(journal => localStorage.setItem('brewmate.logs.v1', journal), journal)
  await page.goto('/#/journal')
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).press('Enter')
  const before = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))
  await context.setOffline(true)

  const comparison = page.getByRole('region', { name: 'Сравнение чашек' })
  await comparison.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('extraction-a')
  const second = comparison.getByRole('combobox', { name: 'Вторая чашка', exact: true })
  await second.selectOption('extraction-b')
  await comparison.getByText('Сравнить экстракцию по ручным замерам', { exact: true }).click()
  const form = comparison.getByRole('form', { name: 'Сравнить экстракцию по ручным замерам' })
  await expect(form.getByRole('textbox').first()).toHaveValue('')
  for (const [title, tds] of [['Первая чашка: V60 A', '1,20'], ['Вторая чашка: V60 B', '1.40']]) {
    const group = form.getByRole('group', { name: title })
    await group.getByLabel('TDS напитка, %').fill(tds)
    await group.getByLabel('Фактическая доза сухого кофе, г').fill('15')
    await group.getByLabel('Масса напитка без тары, г').fill('225')
  }
  await form.getByRole('button', { name: 'Рассчитать и сравнить' }).click()
  await expect(comparison.getByRole('row', { name: /Расчётный выход экстракции/ }).getByRole('cell')).toHaveText(['18', '21'])
  await expect(comparison.getByText(/EY \+3 п\. п\./)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await second.selectOption('extraction-c')
  await comparison.getByText('Сравнить экстракцию по ручным замерам', { exact: true }).click()
  await expect(form.getByRole('textbox').first()).toHaveValue('')
  await expect(comparison.getByRole('table', { name: 'Экстракция по введённым замерам' })).toHaveCount(0)
  const after = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))
  expect(JSON.stringify(JSON.parse(after).filter(
    ([key]: [string, string]) => key !== 'brewmate.comparison.v1',
  ))).toBe(before)
})
