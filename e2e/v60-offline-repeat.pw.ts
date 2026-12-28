import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test, webkit } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const study = process.env.VITE_BM_RECIPE_STUDY === '1'

// The study build folds the rating and the stored cup mark into <details>.
async function reveal(page: Page, block: 'guided-stored-decision' | 'study-rating') {
  if (!study) return
  const frame = page.locator('details.' + block)
  await expect(frame).toBeVisible()
  if ((await frame.getAttribute('open')) === null) await frame.locator('> summary').click()
}

async function openManual(page: Page) {
  const field = page.getByRole('combobox', { name: 'Что изменить' })
  if (!(await field.isVisible())) await page.getByText('Настроить вручную', { exact: true }).click()
  return field
}

test('two actual journal writes and a cold offline V60 repeat', async ({ request }) => {
  test.setTimeout(60_000)
  const roots = await Promise.all(['known', 'fresh'].map(s => mkdtemp(join(tmpdir(), 'bm272-' + s))))
  const launch = (dir: string, offline = false) => chromium.launchPersistentContext(dir, {
    executablePath: process.env.BREWMATE_E2E_CHROMIUM_PATH || undefined,
    baseURL: 'http://127.0.0.1:4173', viewport: { width: 390, height: 844 }, offline,
  })
  let context = await launch(roots[0])
  try {
    let page = context.pages()[0]
    const raw = () => page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    const records = async () => JSON.parse((await raw()) ?? '[]') as BrewLog[]
    const recipes = async () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[])
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.goto('/#/')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await page.evaluate(() => localStorage.setItem('brewmate.beans.v1', JSON.stringify([
      { id: 'lot', name: 'Эфиопия', roastDate: '2026-05-01', createdAt: 1 },
    ])))
    await context.setOffline(true)
    await page.reload()
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    expect(await records()).toEqual([])
    await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
    await page.getByRole('button', { name: 'Начать с V60', exact: true }).click()
    await page.getByLabel('Зерно', { exact: true }).selectOption('lot')
    await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('v60')
    // The production look keeps optional sections collapsed.
    for (const more of await page.getByRole('button', { name: 'Изменить помол', exact: true }).all()) await more.click()
    await page.getByLabel('Настройка', { exact: true }).fill('24 клика')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    const initial = (await recipes())[0]
    expect(initial.doseG).toBe(15)
    await page.getByText(initial.title, { exact: true }).click()
    await page.clock.install()
    const brew = async () => {
      await page.getByRole('button', { name: 'Старт', exact: true }).click()
      await page.clock.fastForward(181_000)
      await page.getByRole('button', { name: /Записать в журнал/ }).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    }
    await brew()
    const [first] = await records()
    expect(first.doseG).toBe(15)
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByText('Рецепты', { exact: true }).click()
    await page.getByText(initial.title, { exact: true }).click()
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    await page.getByRole('button', { name: /связаны/ }).click()
    await page.getByRole('textbox', { name: 'Кофе, г', exact: true }).fill('15,8')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    const edited = (await recipes()).find(r => r.id === initial.id)!
    expect(edited).toMatchObject({ doseG: 15.8, waterG: initial.waterG, tempC: initial.tempC, steps: initial.steps })
    await page.getByText(edited.title, { exact: true }).click()
    await brew()
    const [second, unchanged] = await records()
    expect(await records()).toHaveLength(2)
    expect(unchanged).toEqual(first)
    expect(second).toMatchObject({ doseG: 15.8, waterG: first.waterG, tempC: first.tempC, steps: first.steps })
    for (const log of [first, second]) for (const k of ['finalG', 'curve', 'tds']) expect(log).not.toHaveProperty(k)
    expect(second).toMatchObject({
      beanId: 'lot', beanRoastDate: '2026-05-01', method: 'v60', grind: { setting: '24 клика' },
    })
    const saved = await raw()
    await reveal(page, 'guided-stored-decision')
    await page.getByRole('button', { name: 'Повторить', exact: true }).click()
    await page.getByRole('button', { name: 'Сохранить удачный план', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    const [winner] = await recipes()
    expect(winner.id).not.toBe(initial.id)
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByText('Журнал', { exact: true }).click()
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    await panel.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption(first.id)
    await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption(second.id)
    await panel.getByText('Подробнее', { exact: true }).click()
    await expect(panel.getByRole('row', { name: /Доза по плану/ }).getByRole('cell')).toHaveText(['15 г', '15.8 г'])
    expect(await raw()).toBe(saved)
    console.log('Offline journal: 2 cups, dose 15 → 15.8 g; water, temperature, pours unchanged')
    await context.close()
    const fresh = await launch(roots[1], true)
    try { await expect(fresh.pages()[0].goto('/#/journal')).rejects.toThrow('ERR_INTERNET_DISCONNECTED') }
    finally { await fresh.close() }
    context = await launch(roots[0], true)
    // A restored tab can already be on /#/journal. A hash-only navigation
    // returns null, so request the cold document from a new blank tab.
    page = await context.newPage()
    await page.clock.install({ time: winner.createdAt + 86_400_000 })
    const response = await page.goto('/#/')
    expect(response?.fromServiceWorker()).toBe(true)
    await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
    const card = page.locator('.card').filter({ hasText: winner.title })
    await expect(card).toContainText('V60 · Эфиопия')
    await card.getByText(winner.title, { exact: true }).click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    await expect(page.locator('.timer-page')).toContainText('V60 · Эфиопия')
    await expect(page.locator('.timer-page')).toContainText('Помол · Настройка из исходного плана · 24 клика')
    expect(page.url()).toContain(winner.id)
    expect((await recipes()).find(r => r.id === winner.id)).toMatchObject({
      method: 'v60', beanId: second.beanId, beanRoastDate: second.beanRoastDate, grind: second.grind,
      waterG: second.waterG, doseG: second.doseG, tempC: second.tempC, steps: second.steps,
    })
    await page.goto('/#/journal/' + second.id)
    await reveal(page, 'guided-stored-decision')
    await expect(page.getByRole('button', { name: 'Повторить', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await reveal(page, 'guided-stored-decision')
    await page.getByRole('button', { name: 'Повторить', exact: true }).click()
    expect(await raw()).toBe(saved)
    await reveal(page, 'guided-stored-decision')
    await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    const repeatId = decodeURIComponent(new URL(page.url()).hash.split('/').at(-1)!)
    const repeat = (await recipes()).find(r => r.id === repeatId)!
    expect(repeat).toMatchObject({ doseG: 15.8, waterG: second.waterG, tempC: second.tempC, steps: second.steps })
    expect(await raw()).toBe(saved)
    console.log('Cold offline repeat: title=%j, dose=%d, timer idle; journal bytes unchanged', repeat.title, repeat.doseG)
    expect(repeat.title).toBe('Повтор · Стартовый V60')
  } finally {
    await context.close()
    await Promise.all(roots.map(dir => rm(dir, { recursive: true, force: true })))
  }
})

test('quick local decision → manual dose trial → compare → save plan offline', async ({ page, context, request }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await request.post('/__e2e/switch', { data: { version: 'v1' } })
  await page.goto('/#/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]') as BrewLog[])
  const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[])
  if (await button('Понятно').isVisible()) await button('Понятно').click()
  await button('Рецепты').click()
  await button('Начать с V60').click()
  await button('Сохранить').click()
  const [initial] = await recipes()
  await page.getByText(initial.title, { exact: true }).click()
  await page.clock.install()
  const brew = async () => {
    await button('Старт').click()
    await page.clock.fastForward(181000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page.getByRole('region', { name: 'Быстрая оценка' })).toBeVisible()
  }
  await brew()
  const [first] = await logs()
  await reveal(page, 'guided-stored-decision')
  await button('Не повторять').click()
  await expect(button('Не повторять')).toHaveAttribute('aria-pressed', 'true')
  await button('Доработать').click()
  const field = await openManual(page)
  await field.selectOption('doseG')
  const dose = page.getByLabel('Новая доза кофе, г')
  const trial = button('Создать пробу с новой дозой')
  await dose.fill('15')
  await expect(trial).toBeDisabled()
  await dose.fill('15,8')
  await trial.click()
  await expect(button('Старт')).toBeEnabled()
  expect(await logs()).toEqual([first])
  const [candidate, original] = await recipes()
  expect(original).toEqual(initial)
  expect(candidate).toMatchObject({ doseG: 15.8, waterG: initial.waterG, tempC: initial.tempC, steps: initial.steps })
  expect(candidate.grind).toEqual(initial.grind)
  expect(candidate.id).not.toBe(initial.id)
  await brew()
  const both = await logs()
  expect(both).toHaveLength(2)
  expect(both[1]).toEqual(first)
  for (const key of ['taste', 'rating', 'finalG', 'curve', 'decision']) expect(both[0]).not.toHaveProperty(key)
  await reveal(page, 'guided-stored-decision')
  await button('Повторить').click()
  await page.reload()
  await reveal(page, 'guided-stored-decision')
  await expect(button('Повторить')).toHaveAttribute('aria-pressed', 'true')
  const compareNow=page.getByText(study?'Сравнение с исходной чашкой':'Сравнить с исходной чашкой')
  if(!study && await compareNow.locator('..').getAttribute('open')===null) await compareNow.press('Enter')
    const allCupParameters=page.getByText('Подробнее · все параметры чашек',{exact:true})
    if (await allCupParameters.isVisible() && await allCupParameters.locator('..').getAttribute('open') === null) await allCupParameters.click()
  await expect(page.getByRole('row', { name: /Доза по плану/ }).getByRole('cell')).toHaveText(['15 г', '15.8 г'])
  await expect(page.getByRole('row', { name: /Мой выбор/ }).getByRole('cell')).toHaveText(['Доработать', 'Повторить'])
  const form = page.getByRole('form', { name: 'Сравнить экстракцию по ручным замерам' })
  await expect(form).toBeHidden()
  await page.getByText('Сравнить экстракцию по ручным замерам', { exact: true }).press('Enter')
  const beforeCalculation = await recipes()
  for (const [label, tds, actualDose, beverage] of [
    ['Первая чашка:', '1,20', '15', '225'],
    ['Вторая чашка:', '1,40', '15,8', '237'],
  ]) {
    const group = form.getByRole('group', { name: new RegExp(label) })
    await expect(group.getByLabel('Фактическая доза сухого кофе, г')).toHaveValue('')
    await group.getByLabel('TDS напитка, %').fill(tds)
    await group.getByLabel('Фактическая доза сухого кофе, г').fill(actualDose)
    await group.getByLabel('Масса напитка без тары, г').fill(beverage)
  }
  await button('Рассчитать и сравнить').click()
  await expect(page.getByRole('row', { name: /Расчётный выход экстракции/ }).getByRole('cell')).toHaveText(['18', '21'])
  await expect(page.getByText(/EY \+3 п\. п\./)).toBeVisible()
  expect(await logs()).toEqual(both)
  expect(await recipes()).toEqual(beforeCalculation)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await reveal(page, 'guided-stored-decision')
  await button('Сохранить удачный план').click()
  await expect(button('Старт')).toBeEnabled()
  const [saved] = await recipes()
  expect(saved).toMatchObject({ doseG: 15.8, waterG: initial.waterG, steps: initial.steps })
  expect(saved.id).not.toBe(candidate.id)
  const savedRecipes = await recipes()
  await page.goto('/#/journal/' + both[0].id)
  await reveal(page, 'guided-stored-decision')
  await button('Сохранить удачный план').click()
  await expect(button('Старт')).toBeEnabled()
  expect(page.url()).toContain(saved.id)
  expect(await recipes()).toEqual(savedRecipes)
  expect(await logs()).toEqual(both)
})

test('trial checks fresh source, markers and recipe write before retaining a link', async ({ context, page, request }) => {
  await request.post('/__e2e/switch', { data: { version: 'v1' } })
  await page.goto('/#/')
  // Settle the first installation before opening the second app tab. The
  // auto-updating worker can reload a client during its initial activation.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const source: BrewLog = {
    id: 'test-source', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 94,
    steps: [{ duration: 90, pourTo: 250 }], startedAt: 10, createdAt: 10, updatedAt: 10, durationS: 90,
  }
  const other = await context.newPage()
  await other.goto('/#/')
  await expect(other.getByRole('navigation', { name: 'Основная навигация' })).toBeVisible()
  await expect.poll(() => other.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await other.evaluate(cup => localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup])), source)
  await page.goto('/#/journal/test-source')
  await page.reload()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  if (await button('Понятно').isVisible()) await button('Понятно').click()
  await reveal(page, 'guided-stored-decision')
  await button('Доработать').click()
  const field = await openManual(page)
  await field.selectOption('doseG')
  await page.getByLabel('Новая доза кофе, г').fill('16')
  const create = button('Создать пробу с новой дозой')
  const panel = page.getByRole('region', { name: 'Быстрая оценка' })
  const links = () => other.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('brewmate.trial-source.')))
  const before = await other.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
  await other.evaluate(() => localStorage.setItem('brewmate.deleted.v1', '{"test-source":12}'))
  await create.click()
  await expect(panel.getByRole('alert')).toContainText('чашка изменилась или удалена')
  expect(await links()).toEqual([])
  await other.evaluate(cup => {
    localStorage.setItem('brewmate.deleted.v1', '{}')
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([{ ...cup, doseG: 17 }]))
  }, source)
  await create.click()
  expect(await other.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(before)
  expect(await links()).toEqual([])
  await other.evaluate(cup => {
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
    localStorage.setItem('brewmate.recipes.v1', '[{"id":"other","opaque":42}]')
  }, source)
  await create.click()
  await expect(panel.getByRole('alert')).toContainText('Проба не сохранена')
  expect(await links()).toEqual([])
  expect(await other.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe('[{"id":"other","opaque":42}]')
})

test('Today preserves opaque timer drafts while showing valid paused sessions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const raw = JSON.stringify({ version: 2, recipeId: 'draft-unknown', status: 'pause', futureField: 42 })
  await page.addInitScript(({ opaque }) => {
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify(['draft-unknown', 'draft-paused'].map(id => ({
      id, title: id, doseG: 15, waterG: 250, tempC: 93, steps: [],
    }))))
    localStorage.setItem('brewmate.active-brew.v1:draft-unknown', opaque)
    localStorage.setItem('brewmate.active-brew.v1:draft-paused',
      JSON.stringify({ version: 1, recipeId: 'draft-paused', status: 'pause', elapsed: 15, savedAt: 1000, samples: [] }))
  }, { opaque: raw })
  await page.goto('/#/')
  await expect(page.getByRole('button', { name: 'Продолжить · draft-paused', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
  await expect(page.getByText('draft-unknown', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.active-brew.v1:draft-unknown'))).toBe(raw)
})

test('WebKit cold offline V60 opens the saved plan in the same profile', async ({ browserName, baseURL, request }, info) => {
  test.skip(browserName !== 'webkit', 'Chromium has its own persistent profile scenario')
  const profile = info.outputPath('profile')
  const launch = (offline: boolean) => webkit.launchPersistentContext(profile, {
    baseURL, offline, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 },
  })
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const online = await launch(false)
  let winner: Recipe
  try {
    const page = await online.newPage()
    await page.addInitScript(() => localStorage.setItem('brewmate.beans.v1', JSON.stringify([
      { id: 'lot', name: 'Эфиопия', roastDate: '2026-05-01', createdAt: 1 },
    ])))
    await page.goto('/')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await button('Рецепты').click()
    await button('Начать с V60').click()
    await page.getByLabel('Зерно', { exact: true }).selectOption('lot')
    await page.getByLabel('Настройка', { exact: true }).fill('24 клика')
    await button('Сохранить').click()
    await page.getByText('Стартовый V60 · 15 г', { exact: true }).click()
    await page.clock.install()
    await button('Старт').click()
    await page.clock.fastForward(181_000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await reveal(page, 'guided-stored-decision')
    await button('Повторить').click()
    await button('Сохранить удачный план').click()
    await expect(button('Старт')).toBeEnabled()
    winner = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
    expect(winner).toMatchObject({
      method: 'v60', beanId: 'lot', beanRoastDate: '2026-05-01', waterG: 250, grind: { setting: '24 клика' },
    })
    expect(page.url()).toContain(winner.id)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await online.setOffline(true)
  } finally {
    await online.close()
  }

  const offline = await launch(true)
  try {
    const page = await offline.newPage()
    await page.clock.install({ time: winner.createdAt + 86_400_000 })
    await page.goto('/')
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
    const card = page.locator('.card').filter({ hasText: winner.title })
    await expect(card).toContainText('V60 · Эфиопия · 2026-05-01')
    await expect(card).toContainText('24 клика')
    await card.getByText(winner.title, { exact: true }).click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    expect(page.url()).toContain(winner.id)
    await expect(page.locator('.timer-page')).toContainText('V60 · Эфиопия')
    await expect(page.locator('.timer-page')).toContainText('Помол · Настройка из исходного плана · 24 клика')
    await expect(page.locator('.timer-facts span')).toHaveText(['15 г кофе', '250 г воды', '93 °C'])
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
    await page.getByRole('button', { name: '← Назад' }).click()
    const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
    const [original] = await logs()
    await page.clock.fastForward(5000)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    await page.clock.fastForward(181_000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    const compareNow=page.getByText(study?'Сравнение с исходной чашкой':'Сравнить с исходной чашкой')
    if(!study && await compareNow.locator('..').getAttribute('open')===null) await compareNow.click()
    const allCupParameters=page.getByText('Подробнее · все параметры чашек',{exact:true})
    if (await allCupParameters.isVisible() && await allCupParameters.locator('..').getAttribute('open') === null) await allCupParameters.click()
    const [repeat, unchanged] = await logs()
    expect(await logs()).toHaveLength(2)
    expect(unchanged).toEqual(original)
    expect(repeat.startedAt - original.createdAt).toBeGreaterThanOrEqual(86_400_000)
    expect(repeat).toMatchObject({
      recipeId: winner.id, beanId: original.beanId, waterG: original.waterG, doseG: original.doseG,
      tempC: original.tempC, grind: original.grind, steps: original.steps,
    })
    await expect(page.getByRole('row', { name: /Мой выбор/ }).getByRole('cell')).toHaveText(['Повторить', '—'])
    await expect(page.getByRole('row', { name: /Помол по плану/ }).getByRole('cell')).toHaveText(['24 клика', '24 клика'])
    await expect(page.getByText(/нет подтверждения, что кофемолка одна и та же/)).toBeVisible()
  } finally {
    await offline.close()
  }
})

test('V60 saved grinder is never inferred from the current profile', async ({ page, context }) => {
  const plan = {
    createdAt: 1, method: 'v60', doseG: 15, waterG: 250, tempC: 93,
    steps: [{ duration: 90, pourTo: 250 }],
  }
  const recipes = [
    { ...plan, id: 'old', title: 'Вчера', grind: { grinder: { id: 'comandante-c40' }, setting: '24 клика' } },
    { ...plan, id: 'unknown', title: 'Без модели', grind: { setting: '15 кликов' } },
    { ...plan, id: 'empty', title: 'Без помола', tempC: 0 },
  ]
  await page.goto('/')
  await page.evaluate(async rows => {
    await navigator.serviceWorker.ready
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify(rows))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: { id: 'timemore-c3' } }))
  }, recipes)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const notice = page.getByRole('button', { name: 'Понятно' })
  if (await notice.isVisible()) await notice.click()
  await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
  for (const [i, message] of ['В профиле другая кофемолка', 'Кофемолка не подтверждена', 'Помол не указан'].entries()) {
    await page.getByText(recipes[i].title, { exact: true }).click()
    await expect(page.locator('.timer-page')).toContainText(message)
    if (!recipes[i].tempC) await expect(page.locator('.timer-facts')).toContainText('Температура не указана')
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(saved[i].grind).toEqual(recipes[i].grind)
  }
  await page.getByText('Без модели', { exact: true }).click()
  await page.clock.install()
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(91_000)
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await reveal(page, 'guided-stored-decision')
  await page.getByRole('button', { name: 'Доработать', exact: true }).click()
  const fields = await openManual(page)
  await expect(fields.locator('option')).toHaveText(['Выберите параметр', 'Дозу кофе', 'Температуру воды', 'Профиль воды'])
  const log = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!)[0])
  expect(log.grind).toEqual(recipes[1].grind)
})

test('three paused V60 trials keep separate clocks and plans across cold offline restart', async ({ browserName, baseURL, request }, info) => {
  test.setTimeout(60_000)
  const profile = info.outputPath('paused-profile')
  const browser = browserName === 'webkit' ? webkit : chromium
  const launch = (offline: boolean) => browser.launchPersistentContext(profile, {
    baseURL, offline, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 },
  })
  const source: BrewLog = {
    id: 'source', method: 'v60', title: 'Вчера', createdAt: 100001, startedAt: 1, durationS: 100,
    beanId: 'lot', beanRoastDate: '2026-05-01', doseG: 15, waterG: 250, tempC: 93, grind: { grinder: { id: 'comandante-c40', label: 'Профиль A' }, setting: '24 клика' },
    steps: [{ duration: 100, pourTo: 250 }],
  }
  const trials = [
    { field: 'doseG', label: 'Новая доза кофе, г', value: 16, resume: '16 г', action: 'новой дозой', seconds: 12 },
    { field: 'tempC', label: 'Новая температура воды, °C', value: 95, resume: '95 °C', action: 'новой температурой', seconds: 31 },
    { field: 'grind', label: 'Новая настройка помола', value: '25 кликов', resume: 'помол · 25 кликов', action: 'новым помолом', seconds: 23 },
  ] as const
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  let context = await launch(false)
  try {
    let page = await context.newPage()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    await page.goto('/#/grinder')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await page.getByPlaceholder(/Comandante, Timemore/).fill('Comandante C40')
    await button('Comandante C40').click()
    await page.getByLabel('Имя профиля кофемолки').fill('Профиль A')
    await button('Создать профиль').click()
    source.grind!.grinder = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.grinder.v1')!).grinder)
    expect(source.grind!.grinder?.profileId).toBeTruthy()
    await page.evaluate(cup => {
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([
        { id: cup.beanId, name: 'Кения', roastDate: cup.beanRoastDate, createdAt: 1 },
      ]))
      localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([cup.id, cup.createdAt]), 'Повторить')
    }, source)
    await page.reload()
    const fromBean = async () => {
      await page.goto('/#/beans/lot')
      await page.getByRole('region', { name: 'Удачная чашка V60' }).getByRole('link', { name: 'Изменить один параметр' }).click()
      await reveal(page, 'guided-stored-decision')
      await expect(button('Повторить')).toHaveAttribute('aria-pressed', 'true')
    }
    await fromBean()
    await page.clock.install()
    await context.setOffline(true)
    const elapsedByTrial = new Map<string, string>()
    for (const trial of trials) {
      await openManual(page)
      await page.getByRole('combobox', { name: 'Что изменить' }).selectOption(trial.field)
      await page.getByLabel(trial.label).fill(String(trial.value))
      await button('Создать пробу с ' + trial.action).click()
      await button('Старт').click()
      await page.clock.fastForward(trial.seconds * 1000)
      await button('Пауза').click()
      const elapsed = (await page.getByRole('timer').innerText()).trim()
      expect(elapsed).toMatch(new RegExp('^0:(' + [trial.seconds, trial.seconds + 1, trial.seconds + 2].join('|') + ')$'))
      elapsedByTrial.set(trial.field, elapsed)
      await fromBean()
    }
    const before = await recipes()
    expect(before).toHaveLength(3)
    const grindTrial = before.find(r => r.grind?.setting === '25 кликов')!
    expect(grindTrial).toMatchObject({
      beanId: source.beanId, waterG: source.waterG, doseG: source.doseG, tempC: source.tempC,
      steps: source.steps, grind: { ...source.grind, setting: '25 кликов' },
    })
    await context.close()
    context = await launch(true)
    page = await context.newPage()
    await page.clock.install()
    await fromBean()
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    for (const trial of [...trials, ...trials]) {
      const field = trial.field
      const plan = field === 'grind' ? grindTrial : before.find(r => r[field] === trial.value)!
      await page.getByRole('combobox', { name: 'Незавершённая проба' }).selectOption(plan.id)
      await button(`Продолжить пробу · ${trial.resume}`).click()
      await expect(button('Продолжить')).toBeEnabled()
      expect(page.url()).toContain(plan.id)
      await expect(page.locator('.timer-facts span')).toHaveText([
        trial.field === 'doseG' ? '16 г кофе' : '15 г кофе', '250 г воды', trial.field === 'tempC' ? '95 °C' : '93 °C',
      ])
      await page.clock.fastForward(5000)
      await expect(page.getByRole('timer')).toHaveText(elapsedByTrial.get(field)!)
      await fromBean()
    }
    await openManual(page)
    await page.getByRole('combobox', { name: 'Что изменить' }).selectOption('grind')
    await page.getByLabel('Новая настройка помола').fill('25 КЛИКОВ')
    await expect(button('Создать пробу с новым помолом')).toBeDisabled()
    await expect(page.getByText(/Такая проба уже есть/)).toBeVisible()
    expect(await recipes()).toEqual(before)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([source])
    await button('Продолжить пробу · помол · 25 кликов').click()
    await button('Продолжить').click()
    await page.clock.fastForward(101_000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    const compareNow=page.getByText(study?'Сравнение с исходной чашкой':'Сравнить с исходной чашкой')
    if(!study && await compareNow.locator('..').getAttribute('open')===null) await compareNow.click()
    const allCupParameters=page.getByText('Подробнее · все параметры чашек',{exact:true})
    if (await allCupParameters.isVisible() && await allCupParameters.locator('..').getAttribute('open') === null) await allCupParameters.click()
    await expect(page.getByRole('list', { name: 'Что изменилось в плане' }).getByRole('listitem'))
      .toHaveText(['Помол по плану: 24 клика → 25 кликов'])
    const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
    expect(logs).toHaveLength(2)
    expect(logs[1]).toEqual(source)
    await expect(page.getByRole('row', { name: /Мой выбор/ }).getByRole('cell')).toHaveText(['Повторить', '—'])
    expect(logs[0]).toMatchObject({ recipeId: grindTrial.id, grind: grindTrial.grind,
      beanId: source.beanId, waterG: source.waterG, doseG: source.doseG, tempC: source.tempC, steps: source.steps })
  } finally {
    await context.close()
  }
})

for (const width of [320, 390]) test(`rated V60 → choose one change → idle trial at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 760 })
  const plan = {
    method: 'v60', doseG: 15, waterG: 250, tempC: 93, beanId: 'lot', beanRoastDate: '2026-03-01',
    grind: { setting: '24 клика' }, steps: [{ duration: 30, pourTo: 45 }, { duration: 90, pourTo: 250 }],
  }
  const source = {
    ...plan, id: 'cup', title: 'Утро', startedAt: 1, createdAt: 2, durationS: 120,
    // The historical composition is still available without the saved profile.
    waterSnapshot: { name: 'Фильтр', gh: 0, alkalinity: 12.5, tds: 87 },
  }
  await page.addInitScript(cup => {
    if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
  }, source)
  await page.goto('/#/journal/cup')
  await expect(page.getByRole('heading', { name: source.title, exact: true })).toBeVisible()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  if (await button('Понятно').isVisible()) await button('Понятно').click()
  const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
  const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[])
  await reveal(page, 'study-rating')
  await button('Оценка: 4 из 5').click()
  await expect.poll(async () => (await logs())[0].rating).toBe(4)
  const rated = await logs()
  await reveal(page, 'guided-stored-decision')
  await button('Доработать').click()
  await expect(page.locator('.taste-guided')).toContainText('Что понравилось?')
  await expect(page.locator('.taste-guided')).toContainText('Что хочется улучшить?')
  const field = await openManual(page)
  await expect(field).toHaveValue('')
  await expect(page.getByRole('button', { name: /^Создать пробу/ })).toHaveCount(0)
  expect(await recipes()).toHaveLength(0)
  await field.selectOption('tempC')
  await page.getByLabel('Новая температура воды, °C').fill('94')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await page.clock.install()
  await button('Создать пробу с новой температурой').click()
  await expect(button('Старт')).toBeEnabled()
  await expect(page.getByText(/^Исходная чашка · Утро · .*\d{2}:\d{2}/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await expect(page.getByText(/^Вода исходной чашки · Фильтр/))
    .toContainText('GH 0 мг/л CaCO₃ · Щёлочность 12.5 мг/л CaCO₃ · TDS 87 мг/л')
  await expect(page.getByRole('combobox', { name: /Вода для этой чашки/ })).toHaveValue('')
  await page.clock.fastForward(5000)
  await expect(page.getByRole('timer')).toHaveText('0:00')
  const trials = await recipes()
  expect(trials).toHaveLength(1)
  expect(trials[0]).toMatchObject({ ...plan, tempC: 94 })
  expect(new URL(page.url()).hash).toBe('#/brew/' + trials[0].id)
  expect(await logs()).toEqual(rated)
})

for (const width of [320, 390]) test(`custom V60 from the first bag survives a cold offline restart at ${width}px`, async ({ browserName, baseURL }, info) => {
  const browser = browserName === 'webkit' ? webkit : chromium
  const launch = (offline: boolean) => browser.launchPersistentContext(info.outputPath('custom-v60'), {
    baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: width === 320 ? 568 : 844 },
  })
  let context = await launch(false)
  try {
    let page = context.pages()[0]
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[])
    const journal = () => page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    await page.goto('/#/')
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await button('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Эфиопия Сидамо')
    await button('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('v60')
    const lot = page.url()
    const starter = page.getByRole('region', { name: 'Стартовый рецепт' })
    const customize = starter.getByRole('button', { name: 'Создать свой рецепт' })
    await expect(customize).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const temperature = page.getByLabel('Температура, °C', { exact: true })
    for (const exit of ['button', 'browser']) {
      await customize.click()
      await expect(temperature).toHaveValue('93')
      await temperature.fill('89')
      const editor = page.url()
      const raw = () => page.evaluate(() => [
        'brewmate.beans.v1', 'brewmate.recipes.v1', 'brewmate.logs.v1', 'brewmate.extraction-records.v1',
        ...Object.keys(localStorage).filter(key => key.startsWith('brewmate.active-brew.v1:')).sort(),
      ].map(key => [key,localStorage.getItem(key)]))
      const beforeExit = await raw()
      const leave = async (discard: boolean) => {
        const opened = page.waitForEvent('dialog')
        const navigation = exit === 'button' ? button('← Назад').click() : page.goBack()
        const dialog = await opened
        expect(dialog.type()).toBe('confirm')
        expect(dialog.message()).toBe('Есть несохранённые изменения рецепта. Выйти без сохранения?')
        if (discard) await dialog.accept()
        else await dialog.dismiss()
        await navigation
      }
      await leave(false)
      await expect(page).toHaveURL(editor)
      await expect(temperature).toHaveValue('89')
      expect(await raw()).toEqual(beforeExit)
      await expect(customize).toBeHidden()
      await leave(true)
      await expect(page).toHaveURL(lot)
      await expect(customize).toBeVisible()
      expect(await raw()).toEqual(beforeExit)
      await button('Рецепты').click()
      await expect(page).toHaveURL(/#\/recipes$/)
      await expect(page.locator('.recipe-card')).toHaveCount(0)
      expect(await recipes()).toHaveLength(0)
      await page.goto(lot)
    }
    await starter.getByRole('button', { name: 'Заварить', exact: true }).click()
    await expect(button('Старт')).toBeEnabled()
    const [original] = await recipes()
    await page.clock.install()
    await button('Старт').click()
    await page.clock.fastForward(181000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page.getByRole('region', { name: 'Быстрая оценка' })).toBeVisible()
    const before = await journal()
    expect(JSON.parse(before!)).toHaveLength(1)
    await page.goto(lot)
    await customize.click()
    await expect(page.getByText('Зерно · Эфиопия Сидамо', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('15')
    await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('240')
    await expect(button('Удалить рецепт')).toHaveCount(0)
    expect(await recipes()).toEqual([original])
    await expect(temperature).toHaveValue('93')
    await temperature.fill('91')
    expect(await recipes()).toEqual([original])
    await button('Сохранить').click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await context.setOffline(true)
    await context.close()
    context = await launch(true)
    page = await context.newPage()
    await page.goto('/#/')
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await button('Рецепты').click()
    const saved = await recipes()
    expect(saved).toHaveLength(2)
    const [custom, source] = saved
    expect(source).toEqual(original)
    expect(custom.id).not.toBe(source.id)
    expect(custom).toMatchObject({ method: 'v60', beanId: source.beanId, doseG: 15, waterG: 240,
      tempC: 91, steps: source.steps, grind: source.grind })
    await page.getByText(custom.title, { exact: true }).click()
    await expect(page.locator('.timer-facts span')).toHaveText(['15 г кофе', '240 г воды', '91 °C'])
    await expect(button('Старт')).toBeEnabled()
    await page.clock.install()
    await page.clock.fastForward(5000)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    expect(await journal()).toEqual(before)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  } finally {
    await context.close()
  }
})

for (const width of [320,390]) for (const method of ['v60','hario-switch'] as const) {
  test('guided timer focus keeps action, safety and Start in view · '+method+' '+width, async ({page},info) => {
    test.skip(process.env.VITE_BM_RECIPE_STUDY !== '1', 'Production Recipe32 timer presentation')
    const recipe = {id:'focus-ready',title:method==='v60'?'V60':'Hario Switch',method,doseG:15,waterG:250,tempC:93,
      steps:method==='v60'
        ? [{duration:45,pourTo:45,note:'Блюминг'},{duration:45,pourTo:150,note:'Первое вливание'},{duration:90,pourTo:250,note:'Последнее вливание'}]
        : [{duration:80,pourTo:250,note:'Закрой клапан. Залей воду',valve:'closed'},{duration:50,pourTo:250,note:'Открой клапан. Дождись слива',valve:'open'}],
      createdAt:1,updatedAt:1}
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(recipe=>localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe])),recipe)
    await page.goto('/#/brew/focus-ready')
    const start=page.getByRole('button',{name:'Старт',exact:true})
    const action=page.locator('.guided-clock [data-enso-target]')
    const plan=page.locator('.guided-plan-sheet')
    await expect(start).toBeEnabled()
    await expect(action).toBeInViewport({ratio:1})
    await expect(page.getByRole('timer')).toBeInViewport({ratio:1})
    const checkStart=await start.evaluate(el=>{
      const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&(!nav||r.bottom<=nav.top-2)
    })
    expect(checkStart).toBe(true)
    if (method==='hario-switch') {
      await expect(page.getByRole('note',{name:'Вместимость Switch'})).toBeInViewport({ratio:.8})
      await expect(action).toContainText('Клапан: закрой вручную')
      await expect(page.locator('.now p.small')).toHaveText('Залей воду')
      await expect(page.locator('.now').getByText('Клапан: закрой вручную',{exact:true})).toHaveCount(1)
    }
    await expect(plan).not.toHaveAttribute('open','')
    const actor=page.locator('[data-living-enso]')
    await expect(actor.locator('#held-pointer')).toBeVisible()
    await expect.poll(()=>actor.locator('#held-pointer').evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.7)
    await page.screenshot({path:info.outputPath(method+'-'+width+'-ready.png')})
    await plan.locator('> summary').click()
    await expect(plan.getByRole('region',{name:'План рецепта'})).toBeVisible()
    await plan.locator('> summary').click()
    await page.getByLabel('Вода для этой чашки (необязательно)').selectOption('type:filter')
    // The value remains selectable in the secondary pre-start section;
    // no actual water is silently inferred from the plan.
    await page.clock.install()
    await start.click()
    await page.clock.fastForward((method==='v60'?46:81)*1000)
    await expect(action).toContainText(method==='v60'?'Первое вливание':'Клапан: открой вручную')
    if(method==='hario-switch') {
      await expect(page.locator('.now p.small')).toHaveText('Дождись слива')
      await expect(page.locator('.now').getByText('Клапан: открой вручную',{exact:true})).toHaveCount(1)
    }
    await page.screenshot({path:info.outputPath(method+'-'+width+'-next-step.png')})
  })
}

// Production Recipe32 timer: the native live-curve disclosure must stay
// readable on paper without readings and with simulated scale evidence.
for (const width of [320, 390]) {
  test('study live curve disclosure stays readable and native · ' + width, async ({ page }, info) => {
    test.skip(!study, 'Production Recipe32 timer presentation')
    test.setTimeout(60_000)
    const recipe = { id: 'study-live', title: 'V60 · Live', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [
        { duration: 45, pourTo: 45, note: 'Предсмачивание' },
        { duration: 45, pourTo: 150, note: 'Пролив' },
        { duration: 90, pourTo: 250, note: 'Последний пролив' },
      ], createdAt: 1, updatedAt: 1 }
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(recipe => localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe])), recipe)
    await page.addInitScript(() => {
      const canonical = (short: string) => '0000' + short + '-0000-1000-8000-00805f9b34fb'
      const characteristic = (short: string, write: boolean, notify: boolean) => Object.assign(new EventTarget(), {
        uuid: canonical(short), properties: { write, notify }, value: new DataView(new ArrayBuffer(11)),
        startNotifications: async () => {}, stopNotifications: async () => {}, writeValueWithResponse: async () => {},
      })
      let reader = characteristic('fff4', false, true)
      const previous = reader
      const other = characteristic('fff5', true, true)
      const writer = characteristic('fff1', true, false)
      const device = Object.assign(new EventTarget(), {
        name: 'LFSmart Scale',
        gatt: {
          connect: async () => {},
          disconnect: () => {},
          getPrimaryServices: async () => [{ uuid: canonical('fff0'), getCharacteristics: async () => [reader, writer, other] }],
        },
      })
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device } })
      Object.assign(window, { liveScaleWitness: {
        notify(g: number, unit = 0x04, source?: string) {
          const raw = Math.round(Math.abs(g) * 10)
          const packet = [0xca, 0x02, 0x06, raw & 0xff, (raw >> 8) & 0xff, g < 0 ? 1 : 0, 0, 0, unit, 0]
          const data = new Uint8Array([...packet, packet.reduce((a, b) => a ^ b)])
          const target = source === 'previous' ? previous : source === 'other' ? other : reader
          target.value = new DataView(data.buffer)
          target.dispatchEvent(new Event('characteristicvaluechanged'))
        },
      } })
    })
    await page.goto('/#/brew/study-live')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const start = button('Старт'), pause = button('Пауза'), resume = button('Продолжить')
    const disclosure = page.locator('details.study-live-chart')
    const summary = disclosure.locator('> summary')
    const chart = page.getByRole('region', { name: 'Живая кривая' })
    await expect(start).toBeEnabled()
    await expect(disclosure).toHaveCount(0)
    await page.clock.install()
    await start.click()
    await page.clock.runFor(3000)
    await expect(disclosure).toBeVisible()
    await expect(summary).toHaveText('Кривая пролива · нет показаний')
    await expect(disclosure).not.toHaveAttribute('open', '')

    const clearOfNav = async (target: typeof start) => await target.evaluate(el => {
      const r = el.getBoundingClientRect(), nav = document.querySelector('.tabs')?.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        && (!nav || r.bottom <= nav.top - 2)
    })
    expect(await clearOfNav(pause)).toBe(true)

    const curveStyles = () => page.evaluate(() => {
      type Color = { r: number; g: number; b: number; a: number }
      const parse = (css: string): Color => {
        const m = css.match(/rgba?\(([^)]+)\)/)
        if (!m) throw new Error('Expected an RGB color, got: ' + css)
        const p = m[1].split(/[, /]+/).filter(Boolean).map(Number)
        return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }
      }
      const blend = (top: Color, bottom: Color): Color => ({
        r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a), a: 1,
      })
      const effectiveBg = (node: Element) => {
        const layers: Color[] = []
        for (let n: Element | null = node; n; n = n.parentElement) {
          const c = parse(getComputedStyle(n).backgroundColor)
          if (c.a > 0) { layers.push(c); if (c.a >= 1) break }
        }
        return layers.reduceRight((base, layer) => blend(layer, base), { r: 255, g: 255, b: 255, a: 1 })
      }
      const luminance = (c: Color) => [c.r, c.g, c.b].map(v => v / 255)
        .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
      const ratio = (fg: Color, bg: Color) => {
        const a = luminance(fg), b = luminance(bg)
        return +((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(2)
      }
      const details = document.querySelector('.study-live-chart')!
      const head = details.querySelector(':scope > summary')!
      const panel = details.querySelector('.live-brew-chart')!
      const headBg = effectiveBg(head), panelBg = effectiveBg(panel)
      const headStyle = getComputedStyle(head), after = getComputedStyle(head, '::after')
      const fact = panel.querySelector('.live-fact'), dot = panel.querySelector('.live-dot')
      const heading = panel.querySelector('h2')!, legend = panel.querySelector('.live-legend')!
      return {
        summaryText: ratio(parse(headStyle.color), headBg),
        marker: ratio(parse(after.backgroundImage || after.backgroundColor), headBg),
        focus: ratio(parse(headStyle.outlineColor), headBg),
        heading: ratio(parse(getComputedStyle(heading).color), panelBg),
        legend: ratio(parse(getComputedStyle(legend).color), panelBg),
        fact: fact ? ratio(parse(getComputedStyle(fact).stroke), panelBg) : null,
        dot: dot ? ratio(parse(getComputedStyle(dot).fill), panelBg) : null,
      }
    })

    await expect(chart).toBeHidden()
    await expect(page.getByTestId('live-mass-fact')).toHaveCount(0)
    await expect(page.getByTestId('live-flow-fact')).toHaveCount(0)
    // Keyboard focus reaches the real summary and keeps a visible outline.
    await summary.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(summary).toBeFocused()
    await expect(summary).toHaveCSS('outline-style', 'solid')
    let styles = await curveStyles()
    expect(styles.summaryText, 'no-readings summary text contrast').toBeGreaterThanOrEqual(4.5)
    expect(styles.marker, 'no-readings summary marker contrast').toBeGreaterThanOrEqual(4.5)
    expect(styles.focus, 'summary focus outline contrast').toBeGreaterThanOrEqual(4.5)
    await page.keyboard.press('Enter')
    await expect(disclosure).toHaveAttribute('open', '')
    await expect(chart).toBeVisible()
    await expect(summary).toBeFocused()
    await expect(chart).toContainText('Масса: —')
    await expect(chart).toContainText('Изменение массы: —')
    await expect(chart.getByTestId('live-mass-fact')).toHaveCount(0)
    await expect(chart.getByTestId('live-flow-fact')).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect(disclosure).not.toHaveAttribute('open', '')
    // Real pointer open/close keeps the native disclosure.
    await summary.click()
    await expect(disclosure).toHaveAttribute('open', '')
    styles = await curveStyles()
    expect(styles.heading, 'chart heading contrast').toBeGreaterThanOrEqual(4.5)
    expect(styles.legend, 'chart legend contrast').toBeGreaterThanOrEqual(4.5)
    await page.screenshot({ path: info.outputPath('study-live-nodata-' + width + '.png'), fullPage: true })
    await summary.click()
    await expect(disclosure).not.toHaveAttribute('open', '')

    // Paused without readings remains honest and readable.
    await pause.click()
    await expect(summary).toHaveText('Кривая пролива · нет показаний')
    expect(await clearOfNav(resume)).toBe(true)
    styles = await curveStyles()
    expect(styles.summaryText, 'paused no-readings summary contrast').toBeGreaterThanOrEqual(4.5)
    await summary.click()
    await expect(disclosure).toHaveAttribute('open', '')
    await expect(chart).toContainText('На паузе: кривая не записывается')
    await expect(chart.getByTestId('live-mass-fact')).toHaveCount(0)
    await summary.click()

    // Existing LFSmart protocol fixture; this is simulated transport, not BLE hardware.
    await page.getByRole('button', { name: /Подключить весы/ }).click()
    await expect(page.locator('.scale-inline > summary')).toContainText('нет данных')
    await resume.click()
    const notify = (g: number) => page.evaluate(g => {
      (window as unknown as { liveScaleWitness: { notify(g: number): void } }).liveScaleWitness.notify(g)
    }, g)
    await page.clock.runFor(550)
    await notify(5)
    await page.clock.runFor(250)
    await expect(disclosure).toHaveAttribute('open', '')
    await expect(summary).toHaveText('Кривая пролива · показания весов')
    await expect(page.locator('.now')).toContainText('Сейчас 5.0 г')
    const scaleSummary = page.locator('.scale-inline > summary')
    await expect(scaleSummary).toContainText('на связи')
    await expect(scaleSummary).not.toContainText('5.0 г')
    await expect(chart.getByTestId('live-mass-fact')).toHaveCount(1)
    styles = await curveStyles()
    expect(styles.fact, 'measured curve contrast').toBeGreaterThanOrEqual(3)
    expect(styles.dot, 'single reading dot contrast').toBeGreaterThanOrEqual(3)
    for (const g of [10, 15, 20, 25]) {
      await page.clock.runFor(550)
      await notify(g)
    }
    await page.clock.runFor(250)
    await expect(chart.getByTestId('live-mass-fact')).toHaveAttribute('d', /L/)
    expect(await chart.getByTestId('live-flow-fact').getAttribute('d')).toContain('L')
    styles = await curveStyles()
    expect(styles.summaryText, 'readings summary text contrast').toBeGreaterThanOrEqual(4.5)
    expect(styles.fact, 'measured curve contrast').toBeGreaterThanOrEqual(3)
    await summary.click()
    await expect(disclosure).not.toHaveAttribute('open', '')
    const scaleAccess = page.locator('.scale-inline')
    await expect(scaleAccess).not.toHaveAttribute('open', '')
    await page.evaluate(() => window.scrollTo(0, 0))
    const inlineGeometry = await scaleAccess.evaluate(scale => {
      const r=scale.getBoundingClientRect(), nav=document.querySelector('.tabs')?.getBoundingClientRect()
      const primary=document.querySelector('.guided-timer-controls > .btn')?.getBoundingClientRect()
      return !!primary && Math.abs(r.top-primary.top)<1 && r.top>=0 && r.left>=primary.right && r.height>=44
        && (!nav || Math.max(r.bottom,primary.bottom)<=nav.top-4)
    })
    expect(inlineGeometry).toBe(true)
    await scaleSummary.click()
    await expect(scaleAccess.getByText('LFSmart Scale',{ exact: true })).toBeVisible()
    await expect(scaleAccess.getByRole('button',{name:/Обнулить|Tare/i})).toHaveCount(1)
    await expect(scaleAccess.getByRole('button',{name:'Обнулить',exact:true})).toBeVisible()
    await scaleAccess.getByRole('button',{name:'Диагностика весов',exact:true}).click()
    await expect(scaleAccess.getByRole('button',{name:/Обнулить|Tare/i})).toHaveCount(1)
    await scaleAccess.getByRole('button',{name:'Скрыть диагностику',exact:true}).click()
    await expect(scaleAccess.getByRole('button',{name:'Отключить весы',exact:true})).toBeVisible()
    await scaleSummary.click()
    await expect(scaleAccess).not.toHaveAttribute('open', '')
    await expect(scaleSummary).toContainText('на связи')
    await summary.click()
    await expect(disclosure).toHaveAttribute('open', '')
    await page.screenshot({ path: info.outputPath('study-live-readings-' + width + '.png'), fullPage: true })
    // Pausing already ends the live receipt window: the disclosure returns to
    // its closed, honest no-readings state and stays readable.
    await pause.click()
    await expect(summary).toHaveText('Кривая пролива · нет показаний')
    await expect(disclosure).not.toHaveAttribute('open', '')
    styles = await curveStyles()
    expect(styles.summaryText, 'paused readings summary contrast').toBeGreaterThanOrEqual(4.5)
    await summary.click()
    await expect(disclosure).toHaveAttribute('open', '')
    await expect(chart).toContainText('На паузе: кривая не записывается')
    await summary.click()
    await resume.click()
    await page.clock.fastForward(200_000)
    const save = page.getByRole('button', { name: /Записать в журнал/ })
    await expect(save).toBeVisible()
    await save.click()
    await expect(page).toHaveURL(/#\/journal\//)
    await expect(page.locator('.study-live-chart')).toHaveCount(0)
  })
}
