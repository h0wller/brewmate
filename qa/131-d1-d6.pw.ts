import { openBeanPassport } from '../e2e/bean-disclosures'
import { expect, test, type Page } from '@playwright/test'

const KEY = 'brewmate.beans.v1'
const MARKER = 'brewmate.deleted.v1'
const X = { id: 'qa-d1-x', name: 'Synthetic X', createdAt: 100, updatedAt: 110 }
const Z = { id: 'qa-d6-z', name: 'Synthetic Z', createdAt: 200, updatedAt: 210 }
const rows = async (page: Page) => JSON.parse(await page.evaluate(key => localStorage.getItem(key), KEY) ?? '[]') as typeof X[]
const markers = async (page: Page) => JSON.parse(await page.evaluate(key => localStorage.getItem(key), MARKER) ?? '{}') as Record<string, number>
const name = (page: Page) => page.getByPlaceholder('Эфиопия Иргачефф')

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
  })
  await context.addInitScript(({ origin, key, initial }) => {
    if (location.origin !== origin || localStorage.getItem('__qa131D1D6Seed')) return
    localStorage.setItem('__qa131D1D6Seed', '1')
    localStorage.setItem(key, JSON.stringify(initial))
  }, { origin, key: KEY, initial: [X, Z] })
})

async function createY(page: Page) {
  await page.getByRole('button', { name: 'Добавить зерно' }).click()
  await page.getByRole('button', { name: 'Ввести вручную' }).click()
  await page.getByLabel('Название зерна').fill('Synthetic Y')
  await page.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect.poll(async () => (await rows(page)).find(r => r.name === 'Synthetic Y')?.id).toBeTruthy()
  return (await rows(page)).find(r => r.name === 'Synthetic Y')!
}

test('D1 sibling create Y and stale edit X both survive close and reopen', async ({ context, page }) => {
  await page.goto('/#/beans')
  const stale = await context.newPage()
  await stale.goto('/#/beans/' + X.id)
  await openBeanPassport(stale)
  await expect(name(stale)).toHaveValue(X.name)
  const y = await createY(page)
  expect(await rows(page)).toContainEqual(X)
  await name(stale).fill('Edited X')
  await expect.poll(async () => (await rows(stale)).find(r => r.id === X.id)?.name).toBe('Edited X')
  const before = await rows(stale)
  await page.close()
  await stale.close()
  const reopened = await context.newPage()
  await reopened.goto('/#/beans')
  await expect(reopened.getByText('Edited X', { exact: true })).toBeVisible()
  const after = await rows(reopened)
  console.log('D1 persisted/reopened', JSON.stringify({ y, before, after }))
  expect(before).toContainEqual(y)
  expect(after).toContainEqual(y)
  expect(after).toContainEqual(Z)
  expect(after.filter(r => r.id === X.id)).toHaveLength(1)
})

test('D6 sibling delete X and stale edit Z cannot resurrect deleted X', async ({ context, page }) => {
  await page.goto('/#/beans')
  const stale = await context.newPage()
  await stale.goto('/#/beans/' + Z.id)
  await openBeanPassport(stale)
  await expect(name(stale)).toHaveValue(Z.name)
  await page.getByRole('button', { name: 'Удалить: Synthetic X', exact: true }).click()
  await expect.poll(async () => (await rows(page)).some(r => r.id === X.id)).toBe(false)
  const deletion = (await markers(page))[X.id]
  expect(deletion).toBeGreaterThanOrEqual(X.updatedAt)
  await name(stale).fill('Edited Z')
  await expect.poll(async () => (await rows(stale)).find(r => r.id === Z.id)?.name).toBe('Edited Z')
  const before = await rows(stale)
  const markerBefore = (await markers(stale))[X.id]
  await page.close()
  await stale.close()
  const reopened = await context.newPage()
  await reopened.goto('/#/beans')
  await expect(reopened.getByText('Edited Z', { exact: true })).toBeVisible()
  const after = await rows(reopened)
  const markerAfter = (await markers(reopened))[X.id]
  console.log('D6 persisted/reopened', JSON.stringify({ deletion, markerBefore, markerAfter, before, after }))
  expect(before.some(r => r.id === X.id)).toBe(false)
  expect(after.some(r => r.id === X.id)).toBe(false)
  expect(markerBefore).toBeGreaterThanOrEqual(deletion)
  expect(markerAfter).toBeGreaterThanOrEqual(deletion)
})

test('positive control fresh sequential create, edit and delete preserve unrelated rows', async ({ page }) => {
  await page.goto('/#/beans')
  const y = await createY(page)
  await page.goto('/#/beans/' + X.id)
  await openBeanPassport(page)
  await name(page).fill('Sequential X')
  await expect.poll(async () => (await rows(page)).find(r => r.id === X.id)?.name).toBe('Sequential X')
  await page.getByRole('button', { name: '← Зерно', exact: true }).click()
  await page.getByRole('button', { name: 'Удалить: Synthetic Z', exact: true }).click()
  await expect.poll(async () => (await rows(page)).some(r => r.id === Z.id)).toBe(false)
  await page.reload()
  await expect(page.getByText('Sequential X', { exact: true })).toBeVisible()
  expect(await rows(page)).toContainEqual(y)
  expect((await markers(page))[Z.id]).toBeGreaterThanOrEqual(Z.updatedAt)
})
