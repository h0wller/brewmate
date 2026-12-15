import { expect, test } from '@playwright/test'

test('service worker update must not silently discard a rejected Bean draft', async ({ context, page, request, baseURL }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const origin = new URL(baseURL!).origin
  const key = 'brewmate.beans.v1'
  const original = JSON.stringify([{ id: 'qa276-x', name: 'Confirmed X', createdAt: 100, updatedAt: 110 }])
  await context.addInitScript(({ origin, key, original }) => {
    if (location.origin !== origin) return
    if (!sessionStorage.getItem('qa276-seeded')) {
      localStorage.setItem(key, original)
      sessionStorage.setItem('qa276-seeded', '1')
    }
    const count = Number(sessionStorage.getItem('qa276-documents') ?? '0')
    sessionStorage.setItem('qa276-documents', String(count + 1))
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      sessionStorage.setItem('qa276-controller-changed', 'yes')
    })
  }, { origin, key, original })
  await page.goto('/#/beans/qa276-x')
  const field = page.getByPlaceholder('Эфиопия Иргачефф')
  await expect(field).toHaveValue('Confirmed X')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.evaluate(key => {
    const originalSet = Storage.prototype.setItem
    Storage.prototype.setItem = function(name, value) {
      if (this === localStorage && name === key) throw new DOMException('QA quota failure', 'QuotaExceededError')
      return originalSet.call(this, name, value)
    }
  }, key)
  await field.fill('Unsaved draft X')
  await expect(page.getByRole('alert').filter({ hasText: 'Не удалось сохранить данные: зерно' })).toBeVisible()
  await expect(field).toHaveValue('Unsaved draft X')
  const before = await page.evaluate(key => ({
    raw: localStorage.getItem(key), documents: sessionStorage.getItem('qa276-documents')
  }), key)
  expect(before.raw).toBe(original)
  await page.evaluate(() => sessionStorage.removeItem('qa276-controller-changed'))
  const update = await request.post('/__e2e/switch', { data: { version: 'v2' } })
  expect(update.ok()).toBe(true)
  await page.evaluate(async () => { const registration = await navigator.serviceWorker.ready; await registration.update() }).catch(e => {
    if (!String(e).includes('Execution context was destroyed')) throw e
  })
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa276-controller-changed')).catch(() => null), { timeout: 15000 }).toBe('yes')
  // An actual controller change has occurred. Observe the reload window;
  // allow either deferred reload or a durable recovery of the draft.
  await page.waitForTimeout(1500)
  await expect(field).toBeVisible()
  const after = await page.evaluate(key => ({
    raw: localStorage.getItem(key), documents: sessionStorage.getItem('qa276-documents'),
    changed: sessionStorage.getItem('qa276-controller-changed')
  }), key)
  const shown = await field.inputValue()
  console.log('QA276 draft update', JSON.stringify({ before, after, shown }))
  expect(shown, 'a visible unsaved draft must survive automatic update or prevent it').toBe('Unsaved draft X')
})
