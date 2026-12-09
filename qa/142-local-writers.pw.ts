import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const cuppingKey = 'brewmate.cupping.v1'
const checksKey = 'brewmate.grindchecks.v1'
const deletedKey = 'brewmate.deleted.v1'
const makeSession = (id: string) => ({
  id, title: id, form: 'sca', createdAt: 100, updatedAt: 110,
  lots: [{
    id: `${id}-lot`, name: 'Лот 1', assessmentVersion: 2,
    quality: { aroma: null, flavor: 7, aftertaste: null, acidity: null, body: null, balance: null, overall: null },
    cups: { sweetness: Array(5).fill(null), uniformity: Array(5).fill(null), clean: Array(5).fill(null) },
    defects: [], defectsReviewed: false, notes: '',
  }],
})
const check = (setting: number) => ({ id: `check-${setting}`, at: setting, setting, size: 'medium', d10: 200, d50: 500, d90: 900, n: 30 })

async function seed(context: BrowserContext, baseURL: string, key: string, rows: unknown[]) {
  const origin = new URL(baseURL).origin
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.addInitScript(({ origin, key, rows, deletedKey }) => {
    if (location.origin !== origin || localStorage.getItem('__qa142_local_writers')) return
    localStorage.setItem('__qa142_local_writers', 'yes')
    localStorage.setItem(key, JSON.stringify(rows))
    localStorage.setItem(deletedKey, '{}')
  }, { origin, key, rows, deletedKey })
}

async function cupScores(page: Page) {
  return page.evaluate(key => (JSON.parse(localStorage.getItem(key) ?? '[]') as ReturnType<typeof makeSession>[])
    .map(c => [c.id, c.lots[0].quality.flavor]), cuppingKey)
}

async function checksAndMarkers(page: Page) {
  return page.evaluate(({ checksKey, deletedKey }) => ({
    rows: (JSON.parse(localStorage.getItem(checksKey) ?? '[]') as ReturnType<typeof check>[]).map(c => c.setting),
    markers: Object.keys(JSON.parse(localStorage.getItem(deletedKey) ?? '{}')).sort(),
  }), { checksKey, deletedKey })
}

test('editing two distinct cuppings in stale sibling tabs keeps both committed edits (#142)', async ({ context, page, baseURL }) => {
  const first = makeSession('cup-a')
  const second = makeSession('cup-b')
  await seed(context, baseURL!, cuppingKey, [first, second])
  const sibling = await context.newPage()
  for (const [tab, target] of [[page, first], [sibling, second]] as const) {
    await tab.goto('/#/cupping')
    await tab.getByText(target.title, { exact: true }).click()
    await expect(tab.getByRole('button', { name: 'Вкус: больше', exact: true })).toBeEnabled()
  }
  const before = await cupScores(page)
  expect(before).toEqual([[first.id, 7], [second.id, 7]])
  await page.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
  await expect.poll(() => cupScores(sibling)).toEqual([[first.id, 7.25], [second.id, 7]])
  const afterFirst = await cupScores(sibling)
  await sibling.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
  await expect.poll(async () => (await cupScores(sibling)).find(([id]) => id === second.id)?.[1]).toBe(7.25)
  await page.close()
  await sibling.close()
  const reopen = await context.newPage()
  await reopen.goto('/#/cupping')
  await expect(reopen.getByText(first.title, { exact: true })).toBeVisible()
  const after = await cupScores(reopen)
  console.log('CUPPING_LOCAL_WRITERS', JSON.stringify({ before, afterFirst, after }))
  expect(after).toEqual([[first.id, 7.25], [second.id, 7.25]])
})

test('deleting distinct grind checks in stale sibling tabs does not resurrect a deleted row (#142)', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, checksKey, [check(12), check(15), check(18)])
  const sibling = await context.newPage()
  const deleteButton = (tab: Page, setting: number) =>
    tab.getByRole('button', { name: `Удалить замер: настройка ${setting}`, exact: true })
  for (const tab of [page, sibling]) {
    tab.on('dialog', dialog => dialog.accept())
    await tab.goto('/#/grind')
    await expect(deleteButton(tab, 12)).toBeVisible()
    await expect(deleteButton(tab, 15)).toBeVisible()
  }
  const before = await checksAndMarkers(page)
  expect(before).toEqual({ rows: [12, 15, 18], markers: [] })
  await deleteButton(page, 12).click()
  await expect.poll(() => checksAndMarkers(sibling)).toEqual({ rows: [15, 18], markers: ['check-12'] })
  const afterFirst = await checksAndMarkers(sibling)
  await deleteButton(sibling, 15).click()
  await expect.poll(async () => (await checksAndMarkers(sibling)).markers).toEqual(['check-12', 'check-15'])
  await page.close()
  await sibling.close()
  const reopen = await context.newPage()
  await reopen.goto('/#/grind')
  await expect(deleteButton(reopen, 18)).toBeVisible()
  const after = await checksAndMarkers(reopen)
  console.log('GRIND_LOCAL_WRITERS', JSON.stringify({ before, afterFirst, after }))
  expect(after).toEqual({ rows: [18], markers: ['check-12', 'check-15'] })
  await expect(deleteButton(reopen, 12)).toHaveCount(0)
})

test('Bean draft discard refuses a malformed saved row and keeps the draft downloadable (#142)', async ({ context, page, baseURL }, info) => {
  const key = 'brewmate.beans.v1'
  const bean = { id: 'test-bean', name: 'Original bean', createdAt: 100, updatedAt: 110 }
  await seed(context, baseURL!, key, [bean])
  await page.goto(`/#/beans/${bean.id}`)
  const nameField = (tab: Page) => tab.getByPlaceholder('Эфиопия Иргачефф')
  const sibling = await context.newPage()
  await sibling.goto(`/#/beans/${bean.id}`)
  await nameField(sibling).fill('Sibling committed')
  const read = () => sibling.evaluate(k => localStorage.getItem(k), key)
  await expect.poll(read).toContain('Sibling committed')
  await nameField(page).fill('Only usable draft')
  const discard = page.getByRole('button', { name: /Отбросить черновик: Only usable draft/ })
  await expect(discard).toBeVisible()
  const malformed = JSON.stringify([{ ...bean, name: { invalid: true }, updatedAt: 120 }])
  await sibling.evaluate(({ key, malformed }) => localStorage.setItem(key, malformed), { key, malformed })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.once('dialog', dialog => dialog.accept())
  await discard.click()
  await page.evaluate(async () => {
    await navigator.locks.request('brewmate:journal-mutation:v1', () => undefined)
    await new Promise(requestAnimationFrame)
  })
  const retained = await read()
  const drafts = await page.getByRole('button', { name: /Скачать черновик: Only usable draft/ }).count()
  console.log('BEAN_MALFORMED_DISCARD', JSON.stringify({ retained, drafts, errors }))
  expect(retained).toBe(malformed)
  expect(errors).toEqual([])
  expect(drafts).toBe(1)
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать черновик: Only usable draft/ }).click(),
  ])
  const path = info.outputPath('retained-draft.json')
  await file.saveAs(path)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
    kind: 'brewmate-bean-draft', version: 1, expected: bean, desired: { ...bean, name: 'Only usable draft' },
  })
  expect(await read()).toBe(malformed)
})
