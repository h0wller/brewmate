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
    const keys: string[] = []
    Object.assign(window, { __journalCompareWrites: calls, __journalCompareKeys: keys })
    for (const key of methods) {
      const original = Storage.prototype[key]
      Object.defineProperty(Storage.prototype, key, {
        configurable: true,
        value(this: Storage, ...args: string[]) {
          if (this === localStorage) {
            calls.push(key)
            keys.push(key === 'clear' ? '' : args[0] ?? '')
          }
          return Reflect.apply(original, this, args)
        },
      })
    }
    return JSON.stringify(Object.entries(localStorage).sort())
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
  const details = panel.locator('details.journal-comparison-details')
  await expect(details).not.toHaveAttribute('open')
  await expect(details.getByRole('table', { includeHidden: true })).toBeHidden()
  await details.locator('summary').press('Enter')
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
  await panel.getByText('Подробнее', { exact: true }).click()
  await panel.getByRole('button', { name: 'Открыть вторую чашку', exact: true }).press('Enter')
  await expect(page).toHaveURL(/#\/journal\/compare-first$/)
  await expect(page.getByRole('heading', { name: first.title, exact: true })).toBeFocused()
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  await expect(decision.getByRole('heading', { name: 'Хочется ли что-то изменить?' })).toBeVisible()
  await expect(decision.getByRole('button', { name: 'Создать рецепт', exact: true })).toBeVisible()
  const size = await decision.boundingBox()
  expect(size?.height).toBeLessThan(300)
  await expect(decision.getByRole('button',{name:'Да',exact:true})).toBeVisible()
  await expect(decision.getByRole('combobox',{name:'Что изменить'})).toBeHidden()
  for (const choice of ['Не повторять', 'Доработать', 'Повторить']) {
    const button = decision.getByRole('button', { name: choice, exact: true })
    await expect(button).toBeVisible()
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  const after = await page.evaluate(() => ({
    state: JSON.stringify(Object.entries(localStorage).sort()),
    writes: (window as unknown as { __journalCompareWrites: string[] }).__journalCompareWrites,
    keys: (window as unknown as { __journalCompareKeys: string[] }).__journalCompareKeys,
  }))
  const withoutSelection = (state: string) => JSON.stringify(
    JSON.parse(state).filter(([key]: [string, string]) => key !== 'brewmate.comparison.v1'),
  )
  expect(withoutSelection(after.state)).toBe(before)
  expect(after.writes.length).toBeGreaterThan(0)
  expect(after.writes.every((method, i) => method !== 'clear' && after.keys[i] === 'brewmate.comparison.v1')).toBe(true)

  // Personal choices stay local, independent of both evidence and the trial plan.
  const backToPair = async () => {
    await page.getByRole('button', { name: '← Журнал', exact: true }).click()
    await expect(panel).toBeVisible()
    await expect(left).toHaveValue(legacy.id)
    await expect(right).toHaveValue(first.id)
  }
  await decision.getByRole('button', { name: 'Повторить', exact: true }).click()
  await backToPair()
  await expect(details).toHaveAttribute('open', '')
  const choices = panel.getByText(/^Решение:/)
  await expect(choices).toHaveText(['Решение: Нет отметки', 'Решение: Повторить'])
  await panel.getByRole('button', { name: 'Открыть первую чашку', exact: true }).click()
  await decision.getByRole('button', { name: 'Не повторять', exact: true }).click()
  await backToPair()
  await expect(choices).toHaveText(['Решение: Не повторять', 'Решение: Повторить'])
  await expect(rating).toHaveText(['Нет данных', '4 / 5'])
  await expect(changes.getByRole('listitem')).toHaveText(['Доза по плану: 16 г → 15 г'])
  expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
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
  const details = panel.getByText('Подробнее', { exact: true })
  await expect(panel.locator("details.journal-comparison-details")).toHaveCount(1)
  await details.click()
  const plan = panel.getByRole('row', { name: /Шаги по плану/ })
  await expect(plan.getByText('Различается')).toHaveCount(0)
  const first = panel.getByRole('row', { name: /Шаг 1: прирост веса/ })
  await expect(first.getByRole('cell')).toHaveText(['45 г', '55 г'])
  await expect(first.getByText('Различается')).toBeVisible()
  const second = panel.getByRole('row', { name: /Шаг 2: прирост веса/ })
  await expect(second.getByRole('cell')).toHaveText(['205 г', 'Нет замера'])
  await expect(second.getByText('Различается')).toHaveCount(0)
  await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('trace-gap')
  await details.click()
  await expect(second.getByRole('cell')).toHaveText(['205 г', 'Нет замера'])
  await expect(second.getByText('Различается')).toHaveCount(0)
  await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('trace-new-target')
  await details.click()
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
  // Three saved cups with the same title in the same minute, including two identical plans.
  cups[298] = { ...cups[298], title: 'V60 299', beanName: 'Кения', doseG: 16 }
  cups[297] = { ...cups[297], title: 'V60 299', beanName: 'Кения', doseG: 16 }
  cups[299].beanName = 'Руанда'
  for (const cup of cups.slice(1, 32)) cup.title = 'Одинаковая проба'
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

  await search.fill('Одинаковая проба')
  await expect(first.getByRole('option')).toHaveCount(31)
  await expect(first.getByRole('option', { name: /№2 ·/ })).toHaveCount(0)
  await search.fill('#2')
  await expect(first.getByRole('option', { name: /№2 ·/ })).toHaveCount(1)
  await search.fill('№2')
  await expect(first.getByRole('option')).toHaveCount(2)
  await first.press('ArrowDown')
  await expect(first).toHaveValue('rank-1')
  await first.selectOption('')
  await search.clear()
  await search.focus()
  await page.keyboard.type('старое зерно')
  await expect(search).toBeFocused()
  await expect(panel.getByRole('status')).toHaveText('Найдено чашек: 1.')
  await first.press('ArrowDown')
  await expect(first).toHaveValue('rank-0')
  await search.fill('V60 299')
  await expect(second.getByRole('option', { name: /V60 299/ })).toHaveCount(3)
  const names = await second.getByRole('option', { name: /V60 299/ }).allTextContents()
  expect(new Set(names).size).toBe(3)
  expect(names[0]).toMatch(/Руанда.*15 г/)
  expect(names[1]).toMatch(/Кения.*16 г/)
  await expect(page.getByRole('button', { name: /^V60 299 · №299.*Кения/ })).toHaveCount(1)
  await second.selectOption({ label: names[1] })
  await expect(second).toHaveValue('rank-298')
  await search.fill('Руанда')
  await expect(second.locator('option:checked')).toHaveText(names[1])
  await second.selectOption({ label: names[0] })
  await expect(first).toHaveValue('rank-0')
  await expect(second.getByRole('option', { name: /Старая проба/ })).toBeDisabled()

  await search.fill('нет такой чашки')
  await expect(panel.getByRole('status')).toHaveText('Чашки не найдены.')
  await expect(first).toHaveValue('rank-0')
  await expect(second).toHaveValue('rank-299')
  await panel.getByText('Подробнее', { exact: true }).click()
  await expect(panel.getByRole('table', { name: 'Параметры и наблюдения' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(before)
})

for (const temperature of [false, true]) test(`starts a ${temperature ? 'temperature' : 'dose'}-only V60 trial directly from comparison, without changing ratings or auto-starting`, async ({ context, page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const first: BrewLog = {
    id: 'base-a', title: 'V60 A', recipeId: 'recipe-a', method: 'v60',
    beanId: 'bean-a', beanRoastDate: '2026-12-01',
    doseG: 15, waterG: 240, tempC: 92, startedAt: 1, createdAt: 100001, durationS: 90,
    steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 240 }], curve: [],
  }
  const second: BrewLog = {
    ...first, id: 'base/b', title: 'V60 B', recipeId: 'recipe-b', createdAt: 100002,
    beanId: 'bean-b', beanRoastDate: '2026-12-02', doseG: 16, waterG: 250, tempC: 94,
    grind: { grinder: { id: 'comandante-c40' }, setting: '24 клика' },
    steps: [{ duration: 30, pourTo: 50 }, { duration: 60, pourTo: 250, note: 'Долить' }],
  }
  const key = 'brewmate.decision.v1.' + JSON.stringify([second.id, second.createdAt])
  const journal = JSON.stringify([first, second])
  // Supply the fixture before App reads the journal, not during startup.
  await context.addInitScript(journal => {
    const key = 'brewmate.logs.v1'
    if (localStorage.getItem(key) === null) localStorage.setItem(key, journal)
  }, journal)
  await page.goto('/#/journal')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await context.setOffline(true)

  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  const comparison = page.getByRole('region', { name: 'Сравнение чашек' })
  await comparison.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption(first.id)
  await comparison.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption(second.id)
  await comparison.getByRole('link', { name: 'Изменить один параметр · вторая чашка', exact: true }).click()
  const title = page.getByRole('heading', { name: 'Новая проба V60: один параметр', exact: true })
  await expect(title).toBeFocused()
  await expect(page.getByText('Исходная чашка:', { exact: false }).filter({ hasText: second.title })).toBeVisible()
  const parameter = page.getByRole('combobox', { name: 'Что изменить' })
  const openManual = async () => { if (!(await parameter.isVisible())) await page.getByText('Настроить вручную', { exact:true }).click() }
  await openManual()
  await parameter.selectOption('doseG')
  if (temperature) {
    await page.getByLabel('Новая доза кофе, г').fill('17')
    await openManual()
  await parameter.selectOption('tempC')
  }
  const input = page.getByRole('textbox', { name: temperature ? 'Новая температура воды, °C' : 'Новая доза кофе, г', exact: true })
  const create = page.getByRole('button', { name: temperature ? 'Создать пробу с новой температурой' : 'Создать пробу с новой дозой', exact: true })
  await expect(input).toHaveValue('')
  await input.fill(temperature ? '94' : '16')
  await expect(create).toBeDisabled()
  await input.fill(temperature ? '95,5' : '16,5')
  await expect(create).toBeEnabled()
  const recipeKey = 'brewmate.recipes.v1'
  const originalRecipes = await page.evaluate(key => localStorage.getItem(key), recipeKey)

  // A decision may have changed in another tab since this form opened.
  await page.evaluate(key => localStorage.setItem(key, 'Не повторять'), key)
  await create.click()
  await expect(page.getByRole('alert')).toContainText('Проба не создана')
  await expect(input).toHaveCount(0)
  expect(await page.evaluate(key => localStorage.getItem(key), recipeKey)).toBe(originalRecipes)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('Не повторять')

  // Clear the simulated other-tab decision and reopen the same offline deep link.
  await page.evaluate(key => localStorage.removeItem(key), key)
  await page.reload()
  await openManual()
  await parameter.selectOption(temperature ? 'tempC' : 'doseG')
  await input.fill(temperature ? '95,5' : '16,5')
  await create.click()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
  const recipes = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), recipeKey)
  expect(recipes).toHaveLength(1)
  expect(recipes[0]).toMatchObject({
    method: 'v60', doseG: temperature ? second.doseG : 16.5, waterG: second.waterG, tempC: temperature ? 95.5 : second.tempC,
    beanId: second.beanId, beanRoastDate: second.beanRoastDate, grind: second.grind, steps: second.steps,
  })
  expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull()
  expect(await page.evaluate(id => localStorage.getItem('brewmate.trial-source.v1.' + id), recipes[0].id))
    .toBe(JSON.stringify([second.id, second.createdAt]))
  await page.goto('#/journal/base%2Fb/dose-trial')
  await openManual()
  await parameter.selectOption(temperature ? 'tempC' : 'doseG')
  await input.fill(temperature ? '95.50' : '16.50')
  await expect(create).toBeDisabled()
  await expect(page.getByText(/Такая проба уже есть/)).toBeVisible()
  await input.fill(temperature ? '96' : '17')
  await expect(create).toBeEnabled()
  await page.getByRole('button', { name: temperature ? 'Продолжить пробу · 95.5 °C' : 'Продолжить пробу · 16.5 г', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), recipeKey)).toEqual(recipes)

  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.clock.install()
  await button('Старт').click()
  await page.clock.fastForward(12_000)
  await button('Пауза').click()
  const elapsed = await page.getByRole('timer').innerText()
  await page.getByRole('button', { name: /Изменить рецепт/ }).click()
  await page.getByLabel('Температура, °C').fill('90')
  await button('Сохранить').click()
  await expect(page.getByRole('alert')).toContainText('незавершённое заваривание')
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), recipeKey)).toEqual(recipes)
  // Explicitly discard the refused edit without rewriting the earlier paused trial.
  const pausedKey = 'brewmate.active-brew.v1:' + encodeURIComponent(recipes[0].id)
  const preservedRaw = () => page.evaluate(({ recipeKey, pausedKey }) => ({
    recipes: localStorage.getItem(recipeKey),
    journal: localStorage.getItem('brewmate.logs.v1'),
    paused: localStorage.getItem(pausedKey),
  }), { recipeKey, pausedKey })
  const beforeDiscard = await preservedRaw()
  expect(beforeDiscard.journal).toBe(journal)
  expect(beforeDiscard.paused).not.toBeNull()
  expect(JSON.parse(beforeDiscard.paused!).status).toBe('pause')
  const dialogMessage = 'Есть несохранённые изменения рецепта. Выйти без сохранения?'
  const stay = page.waitForEvent('dialog')
  const firstNavigation = page.goto('/#/journal/base%2Fb/dose-trial')
  const stayDialog = await stay
  expect(stayDialog.message()).toBe(dialogMessage)
  await stayDialog.dismiss()
  await firstNavigation
  await expect(page.getByLabel('Температура, °C')).toHaveValue('90')
  expect(await preservedRaw()).toEqual(beforeDiscard)
  const leave = page.waitForEvent('dialog')
  const secondNavigation = page.goto('/#/journal/base%2Fb/dose-trial')
  const leaveDialog = await leave
  expect(leaveDialog.message()).toBe(dialogMessage)
  await leaveDialog.accept()
  await secondNavigation
  await expect(title).toBeVisible()
  expect(await preservedRaw()).toEqual(beforeDiscard)
  // A different plan must not hide the earlier paused trial.
  await openManual()
  await parameter.selectOption('doseG')
  await page.getByLabel('Новая доза кофе, г').fill('17')
  await button('Создать пробу с новой дозой').click()
  await expect(button('Старт')).toBeEnabled()
  const pending = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), recipeKey)
  expect(pending).toHaveLength(2)
  expect(pending[1]).toEqual(recipes[0])
  await page.goto('/#/journal/base%2Fb')
  await page.reload()
  await page.getByRole('combobox', { name: 'Незавершённая проба' }).selectOption(recipes[0].id)
  const resume = button(temperature ? 'Продолжить пробу · 95.5 °C' : 'Продолжить пробу · 16.5 г')
  await expect(resume).toBeVisible()
  await resume.click()
  await expect(button('Продолжить')).toBeEnabled()
  await page.clock.fastForward(5_000)
  await expect(page.getByRole('timer')).toHaveText(elapsed)
  expect(page.url()).toContain(recipes[0].id)
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), recipeKey)).toEqual(pending)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
  await button('Продолжить').click()
  await page.clock.fastForward(91_000)
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await page.getByText('Сравнить с исходной чашкой').click()
  const changes = page.getByRole('list', { name: 'Что изменилось в плане' }).getByRole('listitem')
  await expect(changes).toHaveText([temperature ? 'Температура по плану: 94 °C → 95.5 °C' : 'Доза по плану: 16 г → 16.5 г'])
  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
  expect(logs.slice(1)).toEqual([first, second])
  expect(logs[0]).toMatchObject({
    recipeId: recipes[0].id, beanId: second.beanId, grind: second.grind, waterG: second.waterG,
    steps: second.steps, doseG: recipes[0].doseG, tempC: recipes[0].tempC,
  })
  await page.goto('/#/journal/base%2Fb/dose-trial')
  await expect(title).toBeVisible()
  await expect(resume).toHaveCount(0)
  await expect(button('Продолжить пробу · 17 г')).toBeVisible()
})

test('offline journal and comparison distinguish missing steps from a measured zero', async ({page,context}) => {
  const cup = { id:'sparse', title:'С пропуском', method:'v60', doseG:12, waterG:200,
    tempC:93, startedAt:1, createdAt:40001, durationS:40,
    steps:[50,100,150,200].map(pourTo => ({duration:10,pourTo})),
    curve:[{t:0,g:0},{t:10,g:50},{t:30,g:150},{t:40,g:150}] }
  const full = { ...cup, id:'full',title:'Полная запись', startedAt:50001,createdAt:90001,
    curve:[0,50,100,150,200].map((g,i) => ({t:i*10,g})) }
  const journal = JSON.stringify([cup,full])
  await page.goto('/')
  await page.evaluate(async data => {
    await navigator.serviceWorker.ready
    localStorage.setItem('brewmate.logs.v1',data)
  },journal)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const notice = page.getByRole('button',{name:'Понятно'})
  if (await notice.isVisible()) await notice.click()
  await page.goto('/#/journal/sparse')
  await page.getByText('Детали заваривания',{exact:true}).click()
  const steps = page.getByRole('table', { name: 'Шаги заваривания' })
  await expect(steps.getByRole('columnheader')).toHaveText(['Шаг', 'План', 'По весам оценка'])
  const stepRows = steps.locator('tbody tr')
  for (const [i, actual] of ['50 г', 'Нет данных', 'Нет данных', '0 г'].entries()) {
    const cells = stepRows.nth(i).getByRole('cell')
    await expect(cells.nth(0).locator('span')).toHaveText('50 г')
    await expect(cells.nth(0).locator('small')).toHaveText('5.0 г/с')
    await expect(cells.nth(1).locator('span')).toHaveText(actual)
    if (actual === 'Нет данных') await expect(cells.nth(1).locator('small')).toHaveCount(0)
    else await expect(cells.nth(1).locator('small')).toHaveText(i === 0 ? '5.0 г/с' : '0.0 г/с')
  }
  await page.goto('/#/journal')
  await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
  await page.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(cup.id)
  await page.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(full.id)
  await page.getByText('Подробнее', { exact: true }).click()
  for (const [i,value] of ['50 г','Нет замера','Нет замера','0 г'].entries()) {
    await expect(page.getByRole('row',{name:new RegExp('Шаг '+(i+1)+': прирост')}).getByRole('cell')).toHaveText([value,'50 г'])
  }
  expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
})

for (const width of [320, 390]) for (const theme of ['light', 'dark']) {
  test(`repeats B manually from the compact comparison at ${width}px / ${theme}`, async ({ page, context, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: 568 })
    const a: BrewLog = {
      id: 'compact-a', title: 'Проба А', recipeId: 'recipe-a', method: 'v60',
      doseG: 15, waterG: 250, tempC: 92, startedAt: 1, createdAt: 100001, durationS: 90,
      steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 250 }],
    }
    const note = width === 320 ? 'Длинная заметка с описанием вкуса и послевкусия. '.repeat(5).trim() : 'Мягкий вкус.'
    const b = { ...a, id: 'compact-b', title: 'Проба Б', tempC: 94, notes: note }
    const original = JSON.stringify([a, b])
    await context.addInitScript(journal => localStorage.setItem('brewmate.logs.v1', journal), original)
    await page.goto('/#/journal')
    const notice = page.getByRole('button', { name: 'Понятно' })
    if (await notice.isVisible()) await notice.click()
    await page.locator('html').evaluate((el, theme) => el.setAttribute('data-theme', theme), theme)
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    await panel.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption(a.id)
    await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption(b.id)
    await expect(panel.getByText('Температура по плану: 92 °C → 94 °C')).toBeVisible()
    await expect(panel.getByRole('region', { name: 'Чашка Б' }).getByText(note)).toBeVisible()
    const repeat = panel.getByRole('button', { name: 'Повторить план Б' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(await repeat.evaluate(el => getComputedStyle(el).position)).toBe('static')
    await repeat.scrollIntoViewIfNeeded()
    const box = await repeat.boundingBox()
    expect(box).not.toBeNull()
    if (box) {
      expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.journal-repeat-b')),
        { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true)
    }
    await repeat.click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(original)
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes[0]).toMatchObject({ method: 'v60', doseG: 15, waterG: 250, tempC: 94, steps: b.steps })
  })
}

test('opening the journal for reading never rewrites an existing local journal', async ({ context, page }) => {
  const key = 'brewmate.logs.v1'
  const cup: BrewLog = {
    id: 'existing', title: 'Сохранённая проба', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, startedAt: 1, createdAt: 100001, durationS: 90,
    steps: [{ duration: 90, pourTo: 250 }],
  }
  const raw = JSON.stringify([cup], null, 2)
  const latest = JSON.stringify([cup, { ...cup, id: 'newer', title: 'Проба из другой вкладки' }], null, 2)
  await context.addInitScript(({ key, raw, latest }) => {
    const write = Storage.prototype.setItem
    if (localStorage.getItem(key) === null) write.call(localStorage, key, raw)
    const read = Storage.prototype.getItem
    let simulatedWrite = false
    Storage.prototype.getItem = function (k) {
      const current = read.call(this, k)
      if (this === localStorage && k === key && current === raw && !simulatedWrite) {
        simulatedWrite = true
        // Model another tab saving just after this tab obtained its snapshot.
        write.call(this, key, latest)
      }
      return current
    }
    let journalWrites = 0
    Object.defineProperty(globalThis, '__journalWrites', { get: () => journalWrites })
    Storage.prototype.setItem = function (k, v) {
      if (this === localStorage && k === key) journalWrites++
      return write.call(this, k, v)
    }
  }, { key, raw, latest })
  await page.goto('/#/journal')
  await expect(page.getByRole('button', { name: /Сохранённая проба/ })).toBeVisible()
  // Let passive effects run, then assert byte preservation, not only the UI projection.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect.soft(await page.evaluate(() => Reflect.get(globalThis, '__journalWrites'))).toBe(0)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(latest)
  await page.reload()
  await expect(page.getByRole('button', { name: /Проба из другой вкладки/ })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(latest)
})

test('journal distinguishes timer duration from the saved plan at 320px', async ({ page }) => {
  const plan = { recipeId: 'live-plan', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
    steps: [{ duration: 180, pourTo: 250 }] }
  const timedCup = (id: string, title: string, durationS: number, createdAt: number, steps = plan.steps): BrewLog => {
    const cup: BrewLog = { ...plan, id, title, durationS, createdAt, startedAt: createdAt, steps }
    return { ...cup, provenance: createBrewLogProvenance(cup, createdAt) }
  }
  const first = timedCup('time-first', 'Ровный V60', 180, 1)
  const second = timedCup('time-second', 'Длинный V60', 300, 2)
  const legacy = timedCup('time-legacy', 'V60 без плана', 240, 3, [])
  const journal = JSON.stringify([first, second, legacy])
  await page.addInitScript(({ journal, plan }) => {
    localStorage.setItem('brewmate.logs.v1', journal)
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      ...plan, id: plan.recipeId, title: 'План после правки', createdAt: 4, steps: [{ duration: 420, pourTo: 250 }],
    }]))
  }, { journal, plan })
  await page.goto('/#/journal')
  const firstCard = page.getByRole('button', { name: /Ровный V60/ })
  const secondCard = page.getByRole('button', { name: /Длинный V60/ })
  await expect(firstCard).toContainText('По таймеру: 3:00')
  await expect(secondCard).toContainText('По таймеру: 5:00')
  await secondCard.click()
  await expect(page).toHaveURL(/#\/journal\/time-second$/)
  const field = (label: string) => page.getByText(label, { exact: true }).locator('..').locator('dd')
  await expect(field('Время по таймеру')).toHaveText('5:00')
  await expect(field('Время по плану')).toHaveText('3:00')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.getByRole('button', { name: '← Журнал', exact: true }).click()
  await page.getByRole('button', { name: /V60 без плана/ }).click()
  await expect(field('Время по таймеру')).toHaveText('4:00')
  await expect(field('Время по плану')).toHaveCount(0)

  await page.getByRole('button', { name: '← Журнал', exact: true }).click()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  const comparison = page.getByRole('region', { name: 'Сравнение чашек' })
  await comparison.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption(first.id)
  await comparison.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption(second.id)
  await expect(comparison.getByText(/Одной пробы мало/)).toBeVisible()
  await expect(comparison.getByRole('region', { name: 'Что изменилось в плане' })).toHaveCount(0)
  await comparison.locator('details.journal-comparison-details > summary').click()
  await expect(comparison.getByRole('row', { name: /Длительность по таймеру/ }).getByRole('cell')).toHaveText(['180 с', '300 с'])
  await expect(comparison.getByRole('row', { name: /Шаги по плану/ }).getByRole('cell')).toHaveText(['1: 180 с / 250 г', '1: 180 с / 250 г'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
})


for (const width of [320, 390]) {
  test('rapidly toggled comparison details survive opening a cup at ' + width, async ({ context, page, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: 720 })
    const a: BrewLog = {
      id: 'rapid-a', title: 'QA быстрая чашка А', method: 'v60',
      doseG: 15, waterG: 250, tempC: 93, startedAt: 1, createdAt: 100001, durationS: 90,
      steps: [{ duration: 90, pourTo: 250 }],
    }
    const b = { ...a, id: 'rapid-b', title: 'QA быстрая чашка Б', doseG: 16 }
    const journal = JSON.stringify([a, b])
    await context.addInitScript(journal => localStorage.setItem('brewmate.logs.v1', journal), journal)
    await page.goto('/#/journal')
    await context.setOffline(true)
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    const left = panel.getByRole('combobox', { name: 'Первая чашка', exact: true })
    const right = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
    await left.selectOption(a.id)
    await right.selectOption(b.id)
    const details = panel.locator('details.journal-comparison-details')
    const summary = details.locator('summary')
    await expect(details).not.toHaveAttribute('open')
    // Native keyboard activation remains available for either direction.
    await summary.press('Enter')
    await expect(details).toHaveAttribute('open', '')
    await expect(summary).toBeFocused()
    await summary.press('Space')
    await expect(details).not.toHaveAttribute('open')
    await expect(summary).toBeFocused()

    // These are real DOM activations, without mutating React or dispatching a
    // synthetic toggle event. Keep both activations in one turn to avoid
    // accidentally waiting for the native, queued toggle event before leaving.
    for (const open of [true, false]) {
      const wasOpen = await panel.evaluate(async (root, open) => {
        const details = root.querySelector<HTMLDetailsElement>('details.journal-comparison-details')!
        const openCup = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Открыть вторую чашку')!
        if (!details || !openCup || details.open === open) throw new Error('Unexpected disclosure setup')
        details.querySelector('summary')!.click()
        await Promise.resolve()
        const state = details.open
        openCup.click()
        return state
      }, open)
      expect(wasOpen).toBe(open)
      await expect(page.getByRole('heading', { name: b.title, exact: true })).toBeFocused()
      await page.getByRole('button', { name: '← Журнал', exact: true }).click()
      await expect(left).toHaveValue(a.id)
      await expect(right).toHaveValue(b.id)
      if (open) await expect(details).toHaveAttribute('open', '')
      else await expect(details).not.toHaveAttribute('open')
      expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
    }
    // Changing a cup resets expanded details; it never leaks to a different pair.
    await summary.press('Enter')
    await expect(details).toHaveAttribute('open', '')
    await right.selectOption('')
    await right.selectOption(b.id)
    await expect(details).not.toHaveAttribute('open')
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
  })
}


for (const width of [320, 390]) {
  test('grouped trial actions keep exact cup identity, readable controls and offline pair at ' + width, async ({ page, context, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: 844 })
    const a: BrewLog = {
      id: 'ux-action-a', title: 'Проба A', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      startedAt: 1, createdAt: 100001, durationS: 90, steps: [{ duration: 90, pourTo: 250 }],
    }
    const b = { ...a, id: 'ux-action-b', title: 'Проба Б', doseG: 16 }
    const raw = JSON.stringify([a,b])
    await context.addInitScript(raw => localStorage.setItem('brewmate.logs.v1', raw), raw)
    await page.goto('/#/journal')
    await context.setOffline(true)
    const before = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const pair = page.getByRole('region', { name: 'Сравнение чашек' })
    const left = pair.getByRole('combobox', { name: 'Первая чашка', exact: true })
    const right = pair.getByRole('combobox', { name: 'Вторая чашка', exact: true })
    await left.selectOption(a.id); await right.selectOption(b.id)
    const actions = pair.getByRole('region', { name: 'Новая проба: выбери исходную чашку' })
    const links = actions.getByRole('link')
    await expect(links).toHaveCount(2)
    for (const theme of ['light','dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      const ratio = await left.evaluate(el => {
        const style = getComputedStyle(el)
        const luminance = (colour: string) => {
          const rgb = colour.match(/\d+(?:\.\d+)?/g)!.slice(0,3).map(Number).map(n => {
            const x = n / 255
            return x <= 0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4
          })
          return rgb[0]*0.2126 + rgb[1]*0.7152 + rgb[2]*0.0722
        }
        const a = luminance(style.color), b = luminance(style.backgroundColor)
        return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)
      })
      expect(ratio).toBeGreaterThanOrEqual(4.5)
    }
    for (const [index,cup] of [a,b].entries()) {
      const link = links.nth(index)
      await expect(link).toHaveAccessibleName('Изменить один параметр · ' + (index === 0 ? 'первая чашка' : 'вторая чашка'))
      await expect(link).toHaveAttribute('href', '#/journal/' + cup.id + '/dose-trial')
      const box = await link.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await link.press('Enter')
      await expect(page.getByRole('heading', { name: 'Новая проба V60: один параметр', exact: true })).toBeFocused()
      await expect(page.getByText('Исходная чашка:', { exact: false }).filter({ hasText: cup.title })).toBeVisible()
      await page.getByRole('button', { name: '← Журнал', exact: true }).click()
      await expect(left).toHaveValue(a.id); await expect(right).toHaveValue(b.id)
    }
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(raw)
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(before)
  })
}
