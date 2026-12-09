import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
const key = 'brewmate.cupping.v1'
const marker = 'brewmate.deleted.v1'
const make = (id: string) => ({
  id, title: id, form: 'sca', createdAt: 100, updatedAt: 110,
  lots: [{ id: id + '-lot', name: 'Lot', assessmentVersion: 2, quality: { flavor: 7, aroma: null },
    cups: { sweetness: Array(5).fill(null), uniformity: Array(5).fill(null), clean: Array(5).fill(null) },
    defects: [], defectsReviewed: false, notes: '' }],
})
const first = make('QA First')
const second = make('QA Second')
const raw = (page: Page, slot = key) => page.evaluate(k => localStorage.getItem(k), slot)
const rows = async (page: Page) => JSON.parse(await raw(page) ?? '[]') as ReturnType<typeof make>[]
const open = (page: Page, id: string) => page.goto('/#/cupping/' + encodeURIComponent(id))
test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await context.addInitScript(({ origin, key, marker, first, second }) => {
    if (location.origin !== origin || localStorage.getItem('__qaCupWriterSeed')) return
    localStorage.setItem('__qaCupWriterSeed', 'yes')
    localStorage.setItem(key, JSON.stringify([first, second]))
    localStorage.setItem(marker, '{}')
  }, { origin, key, marker, first, second })
})
test('independent stale tabs preserve both real cupping edits after reopen', async ({ page, context }) => {
  await open(page, first.id)
  const sibling = await context.newPage()
  await open(sibling, second.id)
  await page.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
  await expect.poll(async () => (await rows(page))[0].lots[0].quality.flavor).toBe(7.25)
  await sibling.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
  await expect.poll(async () => (await rows(page)).map(s => s.lots[0].quality.flavor)).toEqual([7.25, 7.25])
  await page.close()
  await sibling.close()
  const reopened = await context.newPage()
  await reopened.goto('/#/cupping')
  expect((await rows(reopened)).map(s => s.lots[0].quality)).toEqual([{ flavor: 7.25, aroma: null }, { flavor: 7.25, aroma: null }])
})
test('rapid nested edits under a held journal lock persist without filling null ratings', async ({ page, context }) => {
  await open(page, first.id)
  const holder = await context.newPage()
  await holder.goto('/#/settings')
  await holder.evaluate(async () => {
    await new Promise<void>(resolve => {
      void navigator.locks.request('brewmate:journal-mutation:v1', async () => {
        await new Promise<void>(release => {
          Object.assign(window, { __releaseCup: release })
          resolve()
        })
      })
    })
  })
  try {
    await page.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
    await page.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
    await page.getByPlaceholder('Заметки по лоту…').fill('Sweet')
    await expect(page.getByText('Сохранение каппинга…')).toBeVisible()
    expect(await rows(holder)).toEqual([first, second])
  } finally {
    await holder.evaluate(() => (window as unknown as { __releaseCup: () => void }).__releaseCup())
  }
  await expect.poll(async () => (await rows(holder))[0].lots[0]).toMatchObject({ notes: 'Sweet', quality: { flavor: 7.5, aroma: null } })
  expect((await rows(holder))[1]).toEqual(second)
})
test('failed cupping row removal preserves marker and supports retry', async ({ page }) => {
  await page.goto('/#/cupping')
  await page.evaluate(k => {
    const original = Storage.prototype.setItem
    Object.assign(window, { __failCup: true })
    Storage.prototype.setItem = function(key, value) {
      if (key === k && (window as unknown as { __failCup: boolean }).__failCup) throw new Error('QA quota')
      return original.call(this, key, value)
    }
  }, key)
  const remove = page.getByRole('button', { name: 'Удалить: ' + first.title, exact: true })
  await remove.click()
  await expect(page.getByText(/Метка удаления каппинга сохранена/)).toBeVisible()
  expect(await rows(page)).toEqual([first, second])
  const saved = JSON.parse(await raw(page, marker) ?? '{}')[first.id]
  expect(saved).toBeGreaterThanOrEqual(first.updatedAt)
  await page.evaluate(() => Object.assign(window, { __failCup: false }))
  await remove.click()
  await expect.poll(async () => await rows(page)).toEqual([second])
  expect(JSON.parse(await raw(page, marker) ?? '{}')[first.id]).toBe(saved)
  await page.reload()
  expect(await rows(page)).toEqual([second])
})
test('incompatible mounted session is not rewritten and original bytes are downloadable', async ({ page }) => {
  await page.goto('/#/settings')
  const broken = ' { "unknownVersion": 9, "opaque": [1,2] } '
  await page.evaluate(({ key, broken }) => localStorage.setItem(key, broken), { key, broken })
  await page.goto('/#/cupping')
  await page.reload()
  await expect(page.getByText('Список каппингов недоступен до восстановления исходных данных.')).toBeVisible()
  expect(await raw(page)).toBe(broken)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать исходные каппинги' }).click()])
  const file = await download.path()
  expect(file).not.toBeNull()
  expect(await readFile(file!, 'utf8')).toBe(broken)
  expect(await raw(page)).toBe(broken)
})
test('create new cupping through the UI retains incomplete values and deletion marker', async ({ page }) => {
  await page.goto('/#/cupping')
  await page.getByRole('button', { name: 'Новый каппинг' }).click()
  await page.getByPlaceholder('Эфиопия vs Кения').fill('Created cupping')
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await expect(page.getByRole('heading', { name: /Created cupping/ })).toBeVisible()
  const created = (await rows(page)).find(row => row.title === 'Created cupping')!
  expect(created.lots.every(lot => Object.values(lot.quality).every(value => value === null))).toBe(true)
  await page.getByRole('button', { name: '← Каппинги', exact: true }).click()
  await page.getByRole('button', { name: 'Удалить: Created cupping', exact: true }).click()
  await expect.poll(async () => await rows(page)).toEqual([first, second])
  expect(JSON.parse(await raw(page, marker) ?? '{}')[created.id]).toBeGreaterThanOrEqual(created.updatedAt)
})
