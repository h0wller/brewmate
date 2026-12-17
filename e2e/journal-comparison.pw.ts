import { expect, test } from '@playwright/test'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from '../src/brewlog/provenance'
import type { BrewLog } from '../src/types'

test.use({ viewport: { width: 320, height: 720 } })

test('compares two saved journal cups offline without writing their data', async ({ page, context, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const first: BrewLog = {
    id: 'compare-first', title: 'Первая проба', recipeId: 'base', beanId: 'a', beanName: 'Синтетическое зерно A',
    method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 250 }], startedAt: 1, createdAt: 100001,
    grind: { grinder: { id: 'comandante-c40' }, setting: '24 клика' },
    durationS: 100, finalG: 223, curve: [{ t: 99, g: 223 }],
  }
  const rated = updateBrewLogWithProvenance(
    { ...first, provenance: createBrewLogProvenance(first, 100001) }, { rating: 4, taste: 'balanced' }, 100002,
  )
  const legacy = {
    ...first, id: 'compare-second', title: 'Старая проба', method: 'french', beanId: 'b', beanName: 'Синтетическое зерно B',
    grind: { grinder: { id: 'timemore-c3' }, setting: '18 кликов' },
    doseG: 16, finalG: 220, rating: 5, taste: 'bitter',
    steps: [{ duration: 45, pourTo: 60 }, { duration: 60, pourTo: 250 }],
  }
  const journal = JSON.stringify([rated, legacy])
  await context.addInitScript(journal => {
    localStorage.setItem('brewmate.logs.v1', journal)
  }, journal)
  await page.goto('/#/journal')
  await expect(page.getByRole('heading', { name: /Журнал/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Первая проба/ })).toBeVisible()
  const before = await page.evaluate(() => {
    const methods = ['setItem', 'removeItem', 'clear'] as const
    const calls: string[] = []
    Object.assign(window, { __journalCompareWrites: calls })
    for (const key of methods) {
      const original = Storage.prototype[key]
      Object.defineProperty(Storage.prototype, key, {
        configurable: true,
        value(this: Storage, ...args: string[]) {
          if (this === localStorage) calls.push(key)
          return Reflect.apply(original, this, args)
        },
      })
    }
    return JSON.stringify(Object.entries(localStorage))
  })

  await context.setOffline(true)
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).press('Enter')
  const panel = page.getByRole('region', { name: 'Сравнение чашек' })
  const left = panel.getByRole('combobox', { name: 'Первая чашка', exact: true })
  const right = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
  await left.selectOption(first.id)
  await expect(right.getByRole('option', { name: /Первая проба/ })).toBeDisabled()
  await right.selectOption(legacy.id)
  await expect(left.getByRole('option', { name: /Старая проба/ })).toBeDisabled()
  await expect(panel.getByText(/разные методы; разные записи о зерне/)).toBeVisible()
  const changes = panel.getByRole('region', { name: 'Что изменилось в плане' })
  await expect(changes.getByRole('listitem')).toHaveText(['Доза по плану: 15 г → 16 г'])
  await expect(changes).not.toContainText(/Температура|Оценка|Последняя точка/)
  await right.selectOption('')
  await left.selectOption(legacy.id)
  await right.selectOption(first.id)
  await expect(changes.getByRole('listitem')).toHaveText(['Доза по плану: 16 г → 15 г'])
  await right.selectOption('')
  await left.selectOption(first.id)
  await right.selectOption(legacy.id)
  await expect(panel.getByRole('row', { name: /Помол по плану/ }).getByRole('cell'))
    .toHaveText(['24 клика', '18 кликов'])
  const rating = panel.getByRole('row').filter({ hasText: 'Оценка чашки' }).getByRole('cell')
  await expect(rating).toHaveText(['4 / 5', 'Нет данных'])
  const weight = panel.getByRole('row').filter({ hasText: 'Последняя точка кривой' }).getByRole('cell')
  await expect(weight).toHaveText(['223 г', 'Нет данных'])
  const dose = panel.getByRole('row').filter({ hasText: 'Доза по плану' })
  await expect(dose.getByText('Различается')).toBeVisible()
  await expect(dose.getByRole('cell')).toHaveText(['15 г', '16 г'])
  const pours = panel.getByRole('row').filter({ hasText: 'Шаги по плану (длительность / вода накопительно)' })
  await expect(pours.getByText('Различается')).toBeVisible()
  await expect(pours.getByRole('cell')).toHaveText(['1: 30 с / 45 г; 2: 60 с / 250 г', '1: 45 с / 60 г; 2: 60 с / 250 г'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await page.getByRole('button', { name: 'Закрыть сравнение', exact: true }).press('Enter')
  await expect(panel).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Первая проба/ })).toBeVisible()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).press('Enter')
  await left.selectOption(legacy.id)
  await right.selectOption(first.id)
  await panel.getByRole('button', { name: 'Открыть вторую чашку', exact: true }).press('Enter')
  await expect(page).toHaveURL(/#\/journal\/compare-first$/)
  await expect(page.getByRole('heading', { name: first.title, exact: true })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Создать рецепт по плану записи' })).toBeVisible()
  const after = await page.evaluate(() => ({
    state: JSON.stringify(Object.entries(localStorage)),
    writes: (window as unknown as { __journalCompareWrites: string[] }).__journalCompareWrites,
  }))
  expect(after).toEqual({ state: before, writes: [] })
})

test('compares weight traces for identical V60 plans without filling missing steps', async ({ context, page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const cup: BrewLog = {
    id: 'trace-first', title: 'V60 A', recipeId: 'v60-plan', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, startedAt: 1, createdAt: 100001, durationS: 90,
    steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 250 }],
    curve: [{ t: 0, g: 0 }, { t: 30, g: 45 }, { t: 90, g: 250 }],
  }
  const cups = [
    cup,
    { ...cup, id: 'trace-second', title: 'V60 B', curve: [{ t: 0, g: 0 }, { t: 30, g: 55 }] },
    { ...cup, id: 'trace-gap', title: 'V60 C', curve: [{ t: 0, g: 0 }, { t: 70, g: 190 }, { t: 90, g: 250 }] },
    { ...cup, id: 'trace-new-target', title: 'V60 D', steps: [{ duration: 30, pourTo: 60 }, { duration: 60, pourTo: 250 }],
      curve: [{ t: 0, g: 0 }, { t: 30, g: 55 }] },
  ]
  const journal = JSON.stringify(cups)
  await context.addInitScript(journal => localStorage.setItem('brewmate.logs.v1', journal), journal)
  await page.goto('/#/journal')
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).press('Enter')
  await context.setOffline(true)
  const panel = page.getByRole('region', { name: 'Сравнение чашек' })
  await panel.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('trace-first')
  await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('trace-second')
  await expect(panel.getByRole('region', { name: 'Что изменилось в плане' })).toHaveCount(0)
  const plan = panel.getByRole('row', { name: /Шаги по плану/ })
  await expect(plan.getByText('Различается')).toHaveCount(0)
  const first = panel.getByRole('row', { name: /Шаг 1: прирост веса/ })
  await expect(first.getByRole('cell')).toHaveText(['45 г', '55 г'])
  await expect(first.getByText('Различается')).toBeVisible()
  const second = panel.getByRole('row', { name: /Шаг 2: прирост веса/ })
  await expect(second.getByRole('cell')).toHaveText(['205 г', 'Нет замера'])
  await expect(second.getByText('Различается')).toHaveCount(0)
  await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('trace-gap')
  await expect(second.getByRole('cell')).toHaveText(['205 г', 'Нет замера'])
  await expect(second.getByText('Различается')).toHaveCount(0)
  await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('trace-new-target')
  await expect(plan.getByText('Различается')).toBeVisible()
  await expect(panel.getByText(/цели пролива различаются; данные весов сопоставлены по одинаковым интервалам/)).toBeVisible()
  await expect(first.getByRole('cell')).toHaveText(['45 г', '55 г'])
  await expect(second.getByRole('cell')).toHaveText(['205 г', 'Нет замера'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
})

test('finds older cups offline with bounded pickers and retains the selected pair', async ({ context, page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const cups: BrewLog[] = Array.from({ length: 300 }, (_, i) => ({
    id: 'rank-' + i, title: i === 0 ? 'Старая проба' : 'V60 ' + i,
    beanName: i === 0 ? 'Старое зёрно' : undefined,
    method: 'v60', doseG: 15, waterG: 250, finalG: 225, tempC: 93, steps: [],
    startedAt: i + 1, createdAt: i + 1001, durationS: 90,
  }))
  const key = 'brewmate.logs.v1'
  await context.addInitScript(({ cups, key }) => localStorage.setItem(key, JSON.stringify(cups)), { cups, key })
  await page.goto('/#/journal')
  const before = await page.evaluate(key => localStorage.getItem(key), key)
  await context.setOffline(true)

  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).press('Enter')
  const panel = page.getByRole('region', { name: 'Сравнение чашек' })
  const search = panel.getByRole('searchbox', { name: 'Поиск чашек для сравнения' })
  const first = panel.getByRole('combobox', { name: 'Первая чашка', exact: true })
  const second = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
  await expect(first.getByRole('option')).toHaveCount(31)
  await expect(first.getByRole('option', { name: /Старая проба/ })).toHaveCount(0)

  await search.focus()
  await page.keyboard.type('старое зерно')
  await expect(search).toBeFocused()
  await expect(panel.getByRole('status')).toHaveText('Найдено чашек: 1.')
  await first.press('ArrowDown')
  await expect(first).toHaveValue('rank-0')
  await search.fill('V60 299')
  await second.selectOption('rank-299')
  await expect(first).toHaveValue('rank-0')
  await expect(second.getByRole('option', { name: /Старая проба/ })).toBeDisabled()

  await search.fill('нет такой чашки')
  await expect(panel.getByRole('status')).toHaveText('Чашки не найдены.')
  await expect(first).toHaveValue('rank-0')
  await expect(second).toHaveValue('rank-299')
  await expect(panel.getByRole('table', { name: 'Параметры и наблюдения' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(before)
})
