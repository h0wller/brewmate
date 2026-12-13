import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 390, height: 844 } })

test.beforeEach(async ({ page, request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
  await page.goto('/#/cupping')
  await page.getByRole('button', { name: 'Новый каппинг' }).press('Enter')
})

test('the cupping title has a visible label that focuses its input', async ({ page }) => {
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await expect(title).toBeVisible()
  await page.getByText('Название', { exact: true }).click()
  await expect(title).toBeFocused()
})

test('the selected cupping form is exposed and can be changed with the keyboard', async ({ page }) => {
  const sca = page.getByRole('button', { name: 'SCA', exact: true })
  const coe = page.getByRole('button', { name: 'CoE', exact: true })
  await expect(sca).toHaveAttribute('aria-pressed', 'true')
  await expect(coe).toHaveAttribute('aria-pressed', 'false')

  await coe.press('Space')
  await expect(coe).toBeFocused()
  await expect(sca).toHaveAttribute('aria-pressed', 'false')
  await expect(coe).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /· COE$/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: /· COE$/ })).toBeVisible()
})

test('CVA saves modern descriptive and affective assessments offline without changing classic sessions', async ({ context, page }) => {
  await page.setViewportSize({ width: 320, height: 780 })
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /· SCA$/ })).toBeVisible()
  await page.getByRole('button', { name: '← Каппинги' }).click()
  const classicBefore = await page.evaluate(() => localStorage.getItem('brewmate.cupping.v1'))
  expect(JSON.parse(classicBefore ?? '[]')).toHaveLength(1)
  await page.getByRole('button', { name: 'Новая проба CVA', exact: true }).press('Enter')
  await page.getByRole('textbox', { name: 'Название пробы', exact: true }).fill('Кения CVA')
  await page.getByText('Аромат сухого кофе', { exact: true }).click()
  await page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true }).selectOption('0')
  await page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе', exact: true }).fill('Чёрная смородина')
  await page.getByRole('button', { name: 'Качество · SCA-104', exact: true }).press('Enter')
  const scales = page.getByRole('combobox', { name: /^Качество:/ })
  await expect(scales).toHaveCount(8)
  for (const scale of await scales.all()) await scale.selectOption('5')
  await expect(page.getByText(/Итог пока не рассчитан/)).toBeVisible()
  await page.getByRole('checkbox', { name: 'Я проверил все пять чашек' }).check()
  await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Сохранить пробу CVA' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.cva.103-104.v1'))).toBeNull()
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Проба сохранена в этом браузере.' })).toBeVisible()
  await context.setOffline(false)
  await page.reload()
  await page.getByRole('button', { name: 'Кения CVA', exact: true }).click()
  await page.getByText('Аромат сухого кофе · 0', { exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true })).toHaveValue('0')
  await expect(page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе', exact: true })).toHaveValue('Чёрная смородина')
  await page.getByRole('button', { name: 'Качество · SCA-104', exact: true }).press('Enter')
  await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.cupping.v1'))).toBe(classicBefore)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('CVA never overwrites distinct concurrent probes or ambiguous stored IDs', async ({ context, page }) => {
  const key = 'brewmate.cva.103-104.v1'
  const other = await context.newPage()
  await other.goto('/#/cupping')
  for (const [tab, title] of [[page, 'Первая'], [other, 'Вторая']] as const) {
    await tab.getByRole('button', { name: 'Новая проба CVA' }).click()
    await tab.getByRole('textbox', { name: 'Название пробы' }).fill(title)
  }
  await Promise.all([page, other].map(tab => tab.getByRole('button', { name: 'Сохранить пробу CVA' }).click()))
  for (const tab of [page, other]) await expect(tab.getByText('Проба сохранена в этом браузере.')).toBeVisible()
  const records = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)
  expect(records.map((x: { name: string }) => x.name).sort()).toEqual(['Вторая', 'Первая'])
  const ambiguous = JSON.stringify([records[0], records[0]])
  await page.evaluate(([k, raw]) => localStorage.setItem(k, raw), [key, ambiguous])
  await page.reload()
  await expect(page.getByRole('alert').filter({ hasText: 'Сохранённые пробы CVA' })).toBeVisible()
  await page.getByRole('button', { name: 'Новая проба CVA' }).click()
  await page.getByRole('textbox', { name: 'Название пробы' }).fill('Не перезаписать')
  await expect(page.getByRole('button', { name: 'Сохранить пробу CVA' })).toBeDisabled()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(ambiguous)
})

test('CVA downloads only the saved probe offline without rewriting data', async ({ context, page }) => {
  const snapshot = () => page.evaluate(() => ({
    cva: localStorage.getItem('brewmate.cva.103-104.v1'),
    classic: localStorage.getItem('brewmate.cupping.v1'),
  }))
  await page.setViewportSize({ width: 320, height: 780 })
  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await page.getByRole('button', { name: '← Каппинги' }).click()
  expect((await snapshot()).classic).not.toBeNull()
  await context.setOffline(true)

  await page.getByRole('button', { name: 'Новая проба CVA' }).press('Enter')
  const name = page.getByRole('textbox', { name: 'Название пробы', exact: true })
  const downloadButton = page.getByRole('button', { name: 'Скачать пробу CVA (JSON)', exact: true })
  await name.fill('Кения для экспорта')
  await expect(downloadButton).toBeDisabled()
  await page.getByText('Аромат сухого кофе', { exact: true }).click()
  await page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе' }).selectOption('0')
  await page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе' }).fill('Смородина')
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).press('Enter')
  await expect(downloadButton).toBeEnabled()
  const before = await snapshot()
  const [record] = JSON.parse(before.cva ?? '[]')
  expect(record.name).toBe('Кения для экспорта')
  expect(record.intensity.slice(0, 2)).toEqual([0, null])

  const [file] = await Promise.all([page.waitForEvent('download'), downloadButton.press('Enter')])
  expect(file.suggestedFilename()).toBe('brewmate-cva-probe.json')
  const path = await file.path()
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
    format: 'brewmate-cva-probe',
    version: 1,
    standards: ['SCA-103-2024', 'SCA-104-2024'],
    record,
    calculatedAffectiveScore: null,
  })
  expect(await snapshot()).toEqual(before)
  await name.fill('Несохранённое название')
  await expect(downloadButton).toBeDisabled()
  expect(await snapshot()).toEqual(before)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('CVA refuses to download an open probe changed elsewhere', async ({ context, page }) => {
  const other = await context.newPage()
  await other.goto('/#/cupping')
  await page.getByRole('button', { name: 'Новая проба CVA' }).click()
  await page.getByRole('textbox', { name: 'Название пробы' }).fill('Старая версия')
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).click()
  await expect(page.getByText('Проба сохранена в этом браузере.')).toBeVisible()
  await other.reload()
  await other.getByRole('button', { name: 'Старая версия', exact: true }).click()
  await other.getByRole('textbox', { name: 'Название пробы' }).fill('Новая версия')
  await other.getByRole('button', { name: 'Сохранить пробу CVA' }).click()
  await expect(other.getByText('Проба сохранена в этом браузере.')).toBeVisible()

  const downloads: string[] = []
  page.on('download', file => { downloads.push(file.suggestedFilename()) })
  await page.getByRole('button', { name: 'Скачать пробу CVA (JSON)', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Обновите страницу перед выгрузкой.' })).toBeVisible()
  expect(downloads).toEqual([])
})
