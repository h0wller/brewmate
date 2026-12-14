import { expect, test } from '@playwright/test'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from '../src/brewlog/provenance'
import type { BrewLog } from '../src/types'

test('filters by confirmed ratings without losing historical notes or excluding cups from comparison', async ({ context, page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 844 })
  const raw: BrewLog = {
    id: 'plain', title: 'Чашка без оценки', recipeId: 'recipe', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 45, pourTo: 250 }],
    startedAt: 1, createdAt: 100001, durationS: 45,
  }
  const old = { ...raw, id: 'historic', title: 'Историческая чашка', rating: 5, beanName: 'Кения', notes: 'Мёд и ягоды' }
  const ratedDraft = { ...raw, id: 'rated', title: 'Оценённая чашка' }
  const rated = updateBrewLogWithProvenance(
    { ...ratedDraft, provenance: createBrewLogProvenance(ratedDraft, 100001) }, { rating: 4, taste: 'balanced' }, 100002,
  )
  const seed = JSON.stringify([raw, old, rated])
  await page.addInitScript(seed => {
    if (localStorage.getItem('brewmate.logs.v1') === null) localStorage.setItem('brewmate.logs.v1', seed)
  }, seed)
  await page.goto('/#/journal')
  await expect(page.getByRole('heading', { name: /Журнал/ })).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await prompt.isVisible()) await prompt.click()
  const before = await page.evaluate(() => {
    const calls: string[] = []
    Object.assign(window, { __ratingFilterWrites: calls })
    for (const key of ['setItem', 'removeItem', 'clear'] as const) {
      const original = Storage.prototype[key]
      Object.defineProperty(Storage.prototype, key, {
        configurable: true,
        value(this: Storage, ...args: string[]) {
          if (this === localStorage) calls.push(key)
          return Reflect.apply(original, this, args)
        },
      })
    }
    return localStorage.getItem('brewmate.logs.v1')
  })
  const filter = page.getByRole('combobox', { name: 'Оценка чашки' })
  const plain = page.getByRole('button', { name: /^Чашка без оценки/ })
  const historic = page.getByRole('button', { name: /^Историческая чашка/ })
  const scored = page.getByRole('button', { name: /^Оценённая чашка/ })
  await expect(filter).toHaveValue('all')
  await expect(plain.getByText('Оценка не поставлена')).toBeVisible()
  await expect(historic.getByText('Сохранённая оценка: 5/5, источник не подтверждён')).toBeVisible()
  await expect(historic.locator('.stars')).toHaveCount(0)
  await expect(scored.locator('.stars')).toHaveText('★★★★☆')

  const search = page.getByRole('searchbox', { name: 'Поиск по журналу' })
  await search.fill('  КЕНИЯ   мед историч  ')
  await expect(historic).toBeVisible()
  await expect(plain).toHaveCount(0)
  await expect(scored).toHaveCount(0)
  await filter.selectOption('rated')
  await expect(historic).toHaveCount(0)
  await expect(scored).toHaveCount(0)
  await page.getByRole('button', { name: 'Показать все чашки' }).press('Enter')
  await expect(search).toHaveValue('')
  await expect(filter).toHaveValue('all')

  await filter.press('ArrowDown')
  await expect(filter).toHaveValue('rated')
  await expect(plain).toHaveCount(0)
  await expect(historic).toHaveCount(0)
  await expect(scored).toBeVisible()
  await filter.press('ArrowDown')
  await expect(filter).toHaveValue('unconfirmed')
  await expect(scored).toHaveCount(0)
  await expect(plain).toBeVisible()
  await expect(historic).toBeVisible()

  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).press('Enter')
  const comparison = page.getByRole('region', { name: 'Сравнение чашек' })
  await comparison.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption(rated.id)
  await comparison.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption(old.id)
  const rating = comparison.getByRole('row').filter({ hasText: 'Оценка чашки' }).getByRole('cell')
  await expect(rating).toHaveText(['4 / 5', 'Нет данных'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await historic.press('Enter')
  await expect(page).toHaveURL(/#\/journal\/historic$/)
  const after = await page.evaluate(() => ({
    bytes: localStorage.getItem('brewmate.logs.v1'),
    writes: (window as unknown as { __ratingFilterWrites: string[] }).__ratingFilterWrites,
  }))
  expect(after).toEqual({ bytes: before, writes: [] })
})
