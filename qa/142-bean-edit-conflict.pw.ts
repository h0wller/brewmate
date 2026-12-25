import { openBeanPassport } from '../e2e/bean-disclosures'
import { expect, test } from '@playwright/test'

const key = 'brewmate.beans.v1'
const initial = [
  { id: 'conflict-x', name: 'Synthetic X', createdAt: 100, updatedAt: 110, futureMeta: { untouched: true } },
  { id: 'conflict-z', name: 'Synthetic Z', createdAt: 200, updatedAt: 210, origin: 'Demo' },
]

test('a stale bean edit stays a draft, retry does not overwrite the winner, and discard reloads the latest record', async ({ context, page, request, baseURL }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const origin = new URL(baseURL!).origin
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
  })
  await context.addInitScript(({ origin, key, initial }) => {
    if (location.origin !== origin || localStorage.getItem('__qa142ConflictSeed')) return
    localStorage.setItem('__qa142ConflictSeed', '1')
    localStorage.setItem(key, JSON.stringify(initial))
  }, { origin, key, initial })
  const other = await context.newPage()
  const route = '/#/beans/conflict-x'
  await page.goto(route)
  await other.goto(route)
  await openBeanPassport(page)
  await openBeanPassport(other)
  const first = page.getByPlaceholder('Эфиопия Иргачефф')
  const stale = other.getByPlaceholder('Эфиопия Иргачефф')
  const raw = () => other.evaluate(key => localStorage.getItem(key)!, key)
  const error = other.getByRole('alert').filter({ hasText: 'Запись изменилась' })
  await expect(first).toHaveValue('Synthetic X')
  await expect(stale).toHaveValue('Synthetic X')

  await first.fill('First tab winner')
  await expect.poll(raw).toContain('First tab winner')
  const saved = await raw()
  const [winner, sibling] = JSON.parse(saved)
  expect(winner).toMatchObject({ ...initial[0], name: 'First tab winner', updatedAt: expect.any(Number) })
  expect(sibling).toEqual(initial[1])

  await stale.fill('Second tab draft')
  await expect(error).toBeVisible()
  await expect(stale).toHaveValue('Second tab draft')
  expect(await raw()).toBe(saved)
  const retry = other.getByRole('button', { name: 'Повторить сохранение' })
  await retry.click()
  // The disabled-during-save buttons are visible again only after the lock settles.
  await expect(retry).toBeVisible()
  await expect(error).toBeVisible()
  expect(await raw()).toBe(saved)
  await other.getByRole('button', { name: 'Отменить правку: Second tab draft' }).click()
  await expect(stale).toHaveValue('First tab winner')
  expect(await raw()).toBe(saved)

  await stale.fill('New confirmed edit')
  await expect.poll(raw).toContain('New confirmed edit')
  const [confirmed, afterSibling] = JSON.parse(await raw())
  expect(confirmed).toMatchObject({ ...winner, name: 'New confirmed edit', updatedAt: expect.any(Number) })
  expect(confirmed.updatedAt).toBeGreaterThan(winner.updatedAt)
  expect(afterSibling).toEqual(initial[1])
  await other.reload()
  await openBeanPassport(other)
  await expect(stale).toHaveValue('New confirmed edit')
})

test('a storage write failure preserves the draft and retries without losing the sibling bean', async ({ context, page, request, baseURL }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const origin = new URL(baseURL!).origin
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
  })
  await page.addInitScript(({ origin, key, initial }) => {
    if (location.origin !== origin || localStorage.getItem('__qa142StorageSeed')) return
    localStorage.setItem('__qa142StorageSeed', '1')
    localStorage.setItem(key, JSON.stringify(initial))
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key) throw new DOMException('Synthetic storage full', 'QuotaExceededError')
      return setItem.call(this, name, value)
    }
    window.addEventListener('qa142-restore-storage', () => { Storage.prototype.setItem = setItem }, { once: true })
  }, { origin, key, initial })
  await page.goto('/#/beans/conflict-x')
  await openBeanPassport(page)
  const field = page.getByPlaceholder('Эфиопия Иргачефф')
  await expect(field).toHaveValue('Synthetic X')
  const raw = () => page.evaluate(key => localStorage.getItem(key)!, key)
  const before = await raw()
  await field.fill('Saved after retry')
  const error = page.getByRole('alert').filter({ hasText: 'Не удалось сохранить данные: зерно' })
  await expect(error).toBeVisible()
  await expect(field).toHaveValue('Saved after retry')
  expect(await raw()).toBe(before)

  await page.evaluate(() => window.dispatchEvent(new Event('qa142-restore-storage')))
  await page.getByRole('button', { name: 'Повторить сохранение' }).click()
  await expect(error).toBeHidden()
  await expect.poll(raw).toContain('Saved after retry')
  const [bean, sibling] = JSON.parse(await raw())
  expect(bean).toMatchObject({ ...initial[0], name: 'Saved after retry', updatedAt: expect.any(Number) })
  expect(bean.updatedAt).toBeGreaterThan(initial[0].updatedAt)
  expect(sibling).toEqual(initial[1])
  await page.reload()
  await openBeanPassport(page)
  await expect(field).toHaveValue('Saved after retry')
})
