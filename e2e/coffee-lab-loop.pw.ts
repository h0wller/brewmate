import { openBeanContext } from './bean-disclosures'
import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

/* The daily loop for one real lot, driven only through the UI from empty storage:
   two cups → measurements → comparison → hypothesis → one change → saved plan → next day.
   Numbers are the barista's own readings; the taste of cup B is typed, never derived from EY. */

const WATER = 'GH60 / щёлочность 30'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const stored = <T>(page: Page, key: string) =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]') as T[], key)
const recipes = (page: Page) => stored<Recipe>(page, 'brewmate.recipes.v1')
const cups = (page: Page) => stored<BrewLog>(page, 'brewmate.logs.v1')
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth))
  .toBeLessThanOrEqual(page.viewportSize()!.width)

async function setUp(page: Page) {
  await page.goto('/#/')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
  await page.goto('/#/grinder')
  await page.getByPlaceholder('Comandante, Timemore…').fill('C3 ESP')
  await page.getByRole('button', { name: /C3 ESP/ }).first().click()
  await page.getByLabel('Имя профиля кофемолки').fill('Моя Timemore C3 ESP Pro')
  await button(page, 'Создать профиль').click()
  await page.goto('/#/lab/water')
  await button(page, 'Добавить воду').click()
  await page.getByLabel('Название воды').fill(WATER)
  await page.getByText('Состав', { exact: true }).click()
  await page.getByLabel(/Общая жёсткость/).fill('60')
  await page.getByRole('textbox', { name: 'Щёлочность, мг/л в пересчёте на CaCO₃', exact: true }).fill('30')
  await button(page, 'Сохранить').click()
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await bag.getByLabel('Название зерна').fill('Indonesia Wonosalam A')
  await bag.getByText('Ещё о зерне (необязательно)', { exact: true }).click()
  await bag.getByRole('combobox', { name: 'Обработка', exact: true }).selectOption('natural-anaerobic')
  await bag.getByLabel(/Разновидность/).fill('Excelsa')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(page.getByRole('heading', { name: 'Indonesia Wonosalam A', exact: true })).toBeVisible()
  await button(page, 'Все настройки зерна').click()
  await button(page, 'Hario Switch').click()
  await page.getByLabel('Своя доза, г').fill('12')
  await openBeanContext(page)
  await page.getByLabel('Плановая вода', { exact: true }).selectOption({ label: WATER })
  await page.getByLabel('Настройка помола', { exact: true }).fill('48 кликов')
  await button(page, 'Создать рецепт').click()
  await page.getByLabel('Температура, °C', { exact: true }).fill('92')
  await button(page, 'Сохранить').click()
  await page.getByText('Indonesia Wonosalam A · Hario Switch', { exact: true }).click()
}

async function brew(page: Page) {
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await page.getByLabel('Вода для этой чашки (необязательно)').selectOption({ label: WATER })
  await button(page, 'Старт').click()
  await page.clock.fastForward(182_000)
  await button(page, 'Завершить заваривание').click()
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
}

async function measure(page: Page, mass: string, tds: string) {
  await page.getByText('Измерения TDS и EY', { exact: true }).click()
  await page.getByLabel('TDS напитка, %').first().fill(tds)
  await page.getByText(/^Рассчитать EY/).click()
  await page.getByLabel('Масса напитка без тары, г (необязательно)').fill(mass)
  await page.getByLabel(/Я использовал 12 г кофе/).check()
  await button(page, 'Сохранить замер').click()
  await expect(page.getByText('Замер сохранён на устройстве.')).toBeVisible()
}

for (const width of [320, 390]) {
  test(`two measured Switch cups, one grind change and a next-day repeat at ${width}px`, async ({ page, context, request }, info) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 844 })
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.clock.install({ time: new Date('2026-12-23T08:00:00') })
    await setUp(page)
    await brew(page)

    // Cup A
    await measure(page, '171', '1.55')
    await expect(page.getByRole('list', { name: 'Сохранённые замеры' })).toContainText('расчётный EY 22,09%')
    await page.getByLabel('Заметка о вкусе или следующей пробе').fill('Сладкая, но вяжет.')
    const [a] = await cups(page)
    const [original] = await recipes(page)
    await button(page, 'Доработать').click()
    const guided = page.locator('.taste-guided')
    await guided.locator('details.taste-liked > summary').click()
    await guided.getByRole('button', { name: 'Сладость', exact: true }).click()
    await guided.locator('details.taste-liked > summary').click()
    await expect(guided.locator('details.taste-liked > summary')).toContainText('выбрано: 1')
    await guided.getByRole('button', { name: 'Меньше сухости', exact: true }).click()
    await guided.getByLabel('Настройка для пробного помола').fill('50 кликов')
    await button(page, 'Попробовать более крупный помол').click()
    await expect(page.getByRole('timer')).toHaveText('0:00')

    // Cup B: offline, after a reload
    await context.setOffline(true)
    await page.reload()
    await brew(page)
    // Already open when the reading arrives: it must not stay stale.
    await page.getByText('Сравнить с исходной чашкой', { exact: true }).click()
    await measure(page, '170', '1.26')
    await expect(page.locator('.cup-decision').getByRole('row', { name: /^TDS напитка/ }).getByRole('cell'))
      .toHaveText(['1,55%', '1,26%'])
    await page.getByLabel('Заметка о вкусе или следующей пробе').fill('Мягче, сладости меньше.')
    const [b] = await cups(page)
    expect(b.taste).toBeUndefined()
    expect(b.rating).toBeUndefined()

    // Comparison on cup B itself
    await page.reload()
    await page.getByText('Сравнить с исходной чашкой', { exact: true }).click()
    const comparison = page.locator('.cup-decision details.journal-comparison')
    await expect(comparison.getByRole('list', { name: 'Что изменилось в плане' }).getByRole('listitem'))
      .toHaveText([/48 кликов.*50 кликов/])
    await expect(comparison).toContainText(/Одна проба не доказывает/)
    await expect(comparison).not.toContainText(/лучш/i)
    const row = (name: RegExp) => comparison.getByRole('row', { name }).getByRole('cell')
    await expect(row(/^TDS напитка/)).toHaveText(['1,55%', '1,26%'])
    await expect(row(/^Расчётный EY/)).toHaveText(['22,09%', '17,85%'])
    await expect(row(/^Фактическая доза/)).toHaveText(['12 г', '12 г'])
    await expect(row(/^Масса напитка/)).toHaveText(['171 г', '170 г'])
    await noOverflow(page)
    await comparison.screenshot({ path: info.outputPath('compare.png') })

    // Keep B, then repeat it the next day
    await button(page, 'Повторить').click()
    await button(page, 'Сохранить удачный план').click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await page.clock.setSystemTime(new Date('2026-12-24T08:00:00'))
    await page.goto('/#/journal/' + b.id)
    await page.reload()
    await button(page, 'Сохранить удачный план').click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expect(page.locator('.timer-summary')).toContainText('50 кликов')
    await expect(page.locator('.timer-summary')).toContainText(WATER)
    const saved = await recipes(page)
    expect(saved).toHaveLength(2)
    expect(saved.find(r => r.id === original.id)).toEqual(original)
    expect(saved.find(r => page.url().endsWith(r.id))).toMatchObject({
      method: 'hario-switch', doseG: 12, waterG: 200, tempC: 92, waterPlan: { name: WATER, gh: 60, alkalinity: 30 },
      grind: { setting: '50 кликов' },
    })
    await brew(page)
    const all = await cups(page)
    expect(all).toHaveLength(3)
    expect(all.find(c => c.id === a.id)).toEqual(a)
    expect(all[0]).toMatchObject({ grind: { setting: '50 кликов' }, waterSnapshot: { name: WATER } })
  })

  test(`a second tab cannot duplicate the trial or revive a deleted cup at ${width}px`, async ({ page, context, request }, info) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 844 })
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.clock.install({ time: new Date('2026-12-23T08:00:00') })
    await setUp(page)
    await brew(page)
    const cupUrl = page.url()
    const propose = async (tab: Page) => {
      await tab.locator('.taste-guided').getByRole('button', { name: 'Меньше сухости', exact: true }).click()
      await tab.getByLabel('Настройка для пробного помола').fill('50 кликов')
    }
    await button(page, 'Доработать').click()
    await propose(page)
    const other = await context.newPage()
    await other.setViewportSize({ width, height: 844 })
    await other.goto(cupUrl)
    await propose(other)
    await button(other, 'Попробовать более крупный помол').click()
    await expect(other.getByRole('timer')).toHaveText('0:00')
    const saved = await recipes(page)

    await button(page, 'Попробовать более крупный помол').click()
    await expect(page.getByRole('alert')).toHaveText(/уже создана в другой вкладке/)
    await expect(page.getByText(/память браузера заполнена/)).toHaveCount(0)
    await expect(page.getByLabel('Настройка для пробного помола')).toHaveValue('50 кликов')
    expect(await recipes(page)).toEqual(saved)
    await page.reload()
    await expect(page.getByRole('button', { name: /Продолжить пробу · помол/ })).toBeVisible()
    await expect(page.getByText('Такая проба уже есть. Продолжи её.')).toBeVisible()

    // Unsaved reading in one tab, the cup is deleted in the other.
    await page.getByText('Измерения TDS и EY', { exact: true }).click()
    await page.getByLabel('TDS напитка, %').first().fill('1.55')
    await other.goto(cupUrl)
    other.once('dialog', dialog => dialog.accept())
    await button(other, 'Удалить запись').click()
    await expect.poll(() => cups(other)).toEqual([])
    await button(page, 'Сохранить замер').click()
    await expect(page.getByRole('alert')).toContainText('изменилась или удалена')
    await expect(page.getByRole('status').filter({ hasText: 'Исходная чашка изменилась. Обнови журнал перед пробой.' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('deleted-cup.png'), fullPage: true })
    await expect(page.getByLabel('TDS напитка, %').first()).toHaveValue('1.55')
    expect(await cups(page)).toEqual([])
    expect(await page.evaluate(() => localStorage.getItem('brewmate.extraction-records.v1'))).toBeNull()
  })
}
