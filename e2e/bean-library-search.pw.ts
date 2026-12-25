import { openBeanPassport } from './bean-disclosures'
import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 320, height: 640 } })

const beans = [
  { id: 'bm09-one', name: 'Сидамо', origin: 'Эфиопия', process: 'washed', createdAt: 1 },
  { id: 'bm09-two', name: 'Серрадо', origin: 'Бразилия', process: 'natural', createdAt: 2 },
  { id: 'bm09-three', name: 'Декаф', createdAt: 3 },
  { id: 'bm09-four', name: 'Архив', process: 'Экспериментальная', createdAt: 4 },
]

test('searches the real library without changing records, preserving open and delete actions', async ({ page }) => {
  await page.addInitScript(records => localStorage.setItem('brewmate.beans.v1', JSON.stringify(records)), beans)
  await page.goto('/#/beans')
  const search = page.getByRole('searchbox', { name: 'Поиск зерна' })
  await expect(search).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const firstBean = page.getByText('Сидамо', { exact: true })
  const secondBean = page.getByText('Серрадо', { exact: true })
  const thirdBean = page.getByText('Декаф', { exact: true })

  for (const query of [' СИДАМ ', 'фиопия', ' МЫТЫЙ ', 'washed']) {
    await search.fill(query)
    await expect(firstBean).toBeVisible()
    await expect(secondBean).toHaveCount(0)
    await expect(thirdBean).toHaveCount(0)
  }
  await search.fill('натуральный')
  await expect(secondBean).toBeVisible()
  await expect(firstBean).toHaveCount(0)
  await search.fill('экспериментальная')
  await expect(page.getByText('Архив', { exact: true })).toBeVisible()
  await expect(secondBean).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!))).toEqual(beans)

  await search.fill('несуществующее зерно')
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Ничего не найдено')
  await expect(page.getByText('Добавь первое зерно 🫘')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Добавить зерно' })).toBeVisible()

  await search.fill('')
  await expect(firstBean).toBeVisible()
  await expect(secondBean).toBeVisible()
  await expect(thirdBean).toBeVisible()

  await search.fill('Бразилия')
  await page.getByRole('button', { name: 'Удалить: Серрадо', exact: true }).click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Ничего не найдено')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!))).toEqual([beans[0], beans[2], beans[3]])
  await search.fill('декаф')
  await page.getByRole('button', { name: /^Декаф/ }).press('Enter')
  await expect(page).toHaveURL(/#\/beans\/bm09-three$/)
})

test('empty library offers the existing add action rather than a no-match state', async ({ page }) => {
  await page.goto('/#/beans')
  await expect(page.getByText('Добавь первое зерно 🫘')).toBeVisible()
  await expect(page.getByText('Ничего не найдено')).toHaveCount(0)
  await expect(page.getByRole('searchbox', { name: 'Поиск зерна' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Добавить зерно' }).press('Enter')
  await expect(page.getByRole('region', { name: 'Новая пачка кофе' })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') ?? '[]'))).toEqual([])
})

test('sorts filtered beans by recorded roast date without changing the saved library', async ({ context, page, request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
  await page.clock.setFixedTime(new Date('2026-12-11T12:00:00Z'))
  const recorded = [
    { ...beans[0], name: 'Эфиопия — дата неизвестна', futureField: { keep: true } },
    { ...beans[0], id: 'old', name: 'Эфиопия — старая', roastDate: '2026-10-25' },
    { ...beans[1], name: 'Бразилия', roastDate: '2026-12-11' },
    { ...beans[0], id: 'new', name: 'Эфиопия — новая', roastDate: '2026-11-25' },
    { ...beans[0], id: 'bad-date', name: 'Эфиопия — ошибочная дата', roastDate: '2026-11-31' },
    { ...beans[0], id: 'future', name: 'Эфиопия — будущая дата', roastDate: '2026-12-15' },
    { ...beans[0], id: 'same-date', name: 'Эфиопия — равная дата', roastDate: '2026-11-25' },
  ]
  const bytes = JSON.stringify(recorded, null, 2)
  await page.addInitScript(raw => {
    const key = 'brewmate.beans.v1'
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw)
  }, bytes)
  await page.goto('/#/beans')
  const search = page.getByRole('searchbox', { name: 'Поиск зерна' })
  await expect(search).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await prompt.isVisible()) await prompt.click()
  // The existing application may normalize the JSON on mount. Measure subsequent writes only.
  const key = 'brewmate.beans.v1'
  const snapshot = () => page.evaluate(key => localStorage.getItem(key), key)
  const before = await snapshot()
  expect(JSON.parse(before!)).toEqual(recorded)
  const writes: string[] = []
  await page.exposeFunction('trackBeanLibraryWrite', (operation: string) => { writes.push(operation) })
  await page.evaluate(key => {
    const track = (window as unknown as { trackBeanLibraryWrite: (operation: string) => void }).trackBeanLibraryWrite
    const set = Storage.prototype.setItem
    const remove = Storage.prototype.removeItem
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key) track('set')
      return set.call(this, name, value)
    }
    Storage.prototype.removeItem = function (name) {
      if (this === localStorage && name === key) track('remove')
      return remove.call(this, name)
    }
  }, key)
  const sort = page.getByRole('combobox', { name: 'Порядок зерна' })
  const titles = page.getByText(/^Эфиопия —/)
  await expect(sort).toHaveValue('default')
  await search.fill('мытый')
  await expect(page.getByText('Бразилия', { exact: true })).toHaveCount(0)
  const [missing, old, , newer, invalid, future, tie] = recorded.map(b => b.name)
  await expect(titles).toHaveText([missing, old, newer, invalid, future, tie])
  await sort.press('ArrowDown')
  await expect(sort).toHaveValue('newest')
  await expect(titles).toHaveText([newer, tie, old, missing, invalid, future])
  await sort.press('ArrowDown')
  await expect(sort).toHaveValue('oldest')
  await expect(titles).toHaveText([old, newer, tie, missing, invalid, future])
  await expect(page.getByText('Обжарка: 25.11.2026', { exact: true })).toHaveCount(2)
  await expect(page.getByText('Нет корректной даты обжарки', { exact: true })).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(await snapshot()).toBe(before)
  await page.getByRole('button', { name: /^Эфиопия — старая/ }).press('Enter')
  await expect(page).toHaveURL(/#\/beans\/old$/)
  expect(await snapshot()).toBe(before)
  expect(writes).toEqual([])
})

test.describe('local roast dates', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })

  test('bean card uses local midnight and rejects future or impossible dates offline', async ({ page, context, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.clock.setFixedTime(new Date('2026-03-08T00:05:00+09:00'))
    await page.goto('/')
    const rows = JSON.stringify(['2026-03-01', '2026-03-09', '2026-02-29', '2026-03-08']
      .map((roastDate, i) => ({ ...beans[i], roastDate })))
    await page.evaluate(async rows => {
      localStorage.setItem('brewmate.beans.v1', rows)
      await navigator.serviceWorker.ready
    }, rows)
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await context.setOffline(true)
    await page.reload()
    for (const [index, expected] of ['Обжарке: 7 дн.', 'Проверь дату обжарки.', 'Проверь дату обжарки.', 'Обжарке: 0 дн.'].entries()) {
      await page.goto('/#/beans/' + beans[index].id)
      await openBeanPassport(page)
      await expect(page.getByLabel('Дата обжарки', { exact: true })).toHaveAccessibleDescription(expected)
    }
    expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toBe(rows)
  })
})

test('offers local CoffeeJSON varietals without rewriting a custom value or an alias', async ({ context, page }) => {
  const original = 'Локальная смесь, серия 3'
  await page.addInitScript(variety => {
    const key = 'brewmate.beans.v1'
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify([{ id: 'coffeejson', name: 'Тестовый лот', createdAt: 1, variety }]))
    }
  }, original)
  await page.goto('/#/beans/coffeejson')
  await openBeanPassport(page)
  const field = page.getByLabel('Разновидность', { exact: true })
  await expect(field).toHaveValue(original)
  const options = () => field.evaluate((input: HTMLInputElement) => [...(input.list?.options ?? [])].map(option => option.value))
  expect(await options()).toEqual(expect.arrayContaining(['Bourbon', 'Gesha', 'Geisha', 'SL28']))
  expect((await options()).length).toBe(new Set(await options()).size)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!)[0].variety)).toBe(original)
  await context.setOffline(true)
  await field.fill('Geisha')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!)[0].variety)).toBe('Geisha')
  await field.fill(original)
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!)[0].variety)).toBe(original)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
