import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

for (const mode of ['automatic', 'manual']) {
  test(mode + ' service worker update must not silently discard a rejected Bean draft', async ({ context, page, request, baseURL }) => {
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
        if (this === localStorage && name === key && !sessionStorage.getItem('qa276-retry')) throw new DOMException('QA quota failure', 'QuotaExceededError')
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
    if (mode === 'manual') {
      await page.evaluate(() => { location.hash = '#/settings' })
      await page.getByRole('button', { name: 'Проверить обновления' }).click()
    } else await page.evaluate(async () => { const registration = await navigator.serviceWorker.ready; await registration.update() }).catch(e => {
      if (!String(e).includes('Execution context was destroyed')) throw e
    })
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa276-controller-changed')).catch(() => null), { timeout: 15000 }).toBe('yes')
    await expect(page.getByText('Обновление отложено')).toBeVisible()
    if (mode === 'manual') await page.evaluate(() => { location.hash = '#/beans/qa276-x' })
    await expect(field).toBeVisible()
    const after = await page.evaluate(key => ({
      raw: localStorage.getItem(key), documents: sessionStorage.getItem('qa276-documents'),
      changed: sessionStorage.getItem('qa276-controller-changed')
    }), key)
    const shown = await field.inputValue()
    console.log('QA276 draft update', JSON.stringify({ before, after, shown }))
    expect(shown, 'a visible unsaved draft must survive automatic update or prevent it').toBe('Unsaved draft X')
    expect(after.documents).toBe(before.documents)
    expect(after.raw).toBe(original)
    const downloadBeans = async () => {
      await page.evaluate(() => { location.hash = '#/settings' })
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /Скачать копию$/ }).click(),
      ])
      return JSON.parse(await readFile((await file.path())!, 'utf8')).beans
    }
    if (mode === 'automatic') {
      const downloaded = await downloadBeans()
      console.log('QA276 draft export before retry', JSON.stringify(downloaded))
      expect.soft(downloaded).toEqual(JSON.parse(original))
      await page.evaluate(() => { location.hash = '#/beans/qa276-x' })
      await page.getByRole('button', { name: 'V60', exact: true }).click()
      await page.getByRole('button', { name: '15 г', exact: true }).click()
      await expect.soft(page.getByRole('button', { name: 'Сделать рецепт → в таймер' })).toBeDisabled({ timeout: 2000 })

      await page.evaluate(() => sessionStorage.setItem('qa276-retry', '1'))
      await page.getByRole('button', { name: 'Повторить сохранение' }).click()
    } else {
      await page.getByRole('button', { name: 'Отменить правку: Unsaved draft X' }).click()
    }
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('qa276-documents'))).catch(() => 0))
      .toBe(Number(before.documents) + 1)
    const expected = mode === 'automatic' ? 'Unsaved draft X' : 'Confirmed X'
    await expect(field).toHaveValue(expected)
    const raw = await page.evaluate(key => localStorage.getItem(key), key)
    expect(JSON.parse(raw!)[0].name).toBe(expected)
    if (mode === 'manual') expect(raw).toBe(original)
    else {
      const saved = await downloadBeans()
      console.log('QA276 draft export after retry', JSON.stringify(saved))
      expect(saved).toEqual(JSON.parse(raw!))
      await page.evaluate(() => { location.hash = '#/beans/qa276-x' })
      const v60 = page.getByRole('button', { name: 'V60', exact: true })
      const dose = page.getByRole('button', { name: '15 г', exact: true })
      if (!(await v60.getAttribute('class'))?.split(' ').includes('on')) await v60.click()
      if (!(await dose.getAttribute('class'))?.split(' ').includes('on')) await dose.click()
      await expect(page.getByRole('button', { name: 'Сделать рецепт → в таймер' })).toBeEnabled()
    }
  })
}

test('service worker update reloads an idle document without a bean draft', async ({ page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  expect((await request.post('/__e2e/switch', { data: { version: 'v2' } })).ok()).toBe(true)
  await Promise.all([
    page.waitForEvent('load'),
    page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() }),
  ])
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
})

test('mobile settings separates local backup, recipe transfer and optional cloud settings', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/settings', { waitUntil: 'domcontentloaded' })
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const backup = page.getByRole('region', { name: 'Резервная копия', exact: true })
  const recipes = page.getByRole('region', { name: 'Перенос рецептов', exact: true })
  const cloud = page.getByRole('region', { name: 'Один журнал на двух устройствах', exact: true })
  await expect(backup.getByRole('button', { name: /Скачать копию/ })).toBeVisible()
  await expect(recipes.getByRole('button', { name: /Рецепты из CoffeeJSON/ })).toBeVisible()
  await expect(cloud.getByLabel('Адрес проекта Supabase')).toBeHidden()
  await expect(cloud.getByRole('link')).toHaveCount(0)
  await expect(cloud.getByRole('button', { name: 'Обновить журнал' })).toBeHidden()
  await expect(backup.getByRole('listitem')).toHaveText([
    /На старом устройстве.*Скачать копию/, /На новом.*Загрузить из файла/,
  ])
  const [download] = await Promise.all([
    page.waitForEvent('download'), backup.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.json$/)
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), backup.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await chooser.setFiles({ name: 'not-a-backup.json', mimeType: 'application/json', buffer: Buffer.from('{') })
  await expect(backup.getByRole('status')).toContainText('Импорт:')
  await expect(cloud.getByRole('status')).toBeEmpty()
  await expect(recipes.getByRole('status')).toBeEmpty()
  await cloud.getByText('Подключить свой сервер (необязательно)', { exact: true }).press('Enter')
  await expect(cloud.getByLabel('Адрес проекта Supabase')).toBeVisible()
})

test('mobile cloud setup explains the three inputs and saves without contacting Supabase', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const cloudRequests: string[] = []
  await page.route('https://test-project.supabase.co/**', route => {
    cloudRequests.push(route.request().url())
    return route.abort()
  })
  await page.goto('/#/settings', { waitUntil: 'domcontentloaded' })
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const cloud = page.getByRole('region', { name: 'Один журнал на двух устройствах', exact: true })
  await cloud.getByText('Подключить свой сервер (необязательно)', { exact: true }).press('Enter')
  const url = cloud.getByLabel('Адрес проекта Supabase')
  const key = cloud.getByLabel('Публичный ключ Supabase')
  const code = cloud.getByLabel('Код подключения', { exact: true })
  await expect(url).toHaveAccessibleDescription(/Project URL/)
  await expect(key).toHaveAccessibleDescription(/Publishable key.*service_role/)
  await expect(code).toHaveAccessibleDescription(/На втором введите тот же код/)
  await cloud.getByRole('button', { name: 'Создать код подключения' }).press('Enter')
  await expect(code).toBeFocused()
  await expect(code).toHaveValue(/^BM-[A-Z2-9]{4}(?:-[A-Z2-9]{4}){2}$/)
  await expect(cloud.getByRole('button', { name: 'Создать код подключения' })).toHaveCount(0)
  await url.fill('https://test-project.supabase.co')
  await key.fill('sb_publishable_test_fixture')
  await code.fill('BM-ABCD-EFGH-JKLM')
  await cloud.getByRole('button', { name: 'Сохранить настройки' }).click()
  await expect(cloud.getByRole('status')).toContainText('Настройки сохранены')
  await page.reload()
  await cloud.getByText('Настройки своего сервера', { exact: true }).press('Enter')
  await expect(code).toHaveValue('BM-ABCD-EFGH-JKLM')
  expect(cloudRequests).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('move a copy to a separate mobile profile without cloud setup', async ({ browser, page }, testInfo) => {
  const key = 'brewmate.beans.v1'
  await page.addInitScript(key => {
    localStorage.setItem(key, JSON.stringify([{ id: 'qa-transfer-bean', name: 'Перенесённое зерно', createdAt: 100, updatedAt: 110 }]))
  }, key)
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click(),
  ])
  const savedCopy = testInfo.outputPath('brewmate-transfer.json')
  await file.saveAs(savedCopy)
  const target = await browser.newContext({ viewport: { width: 320, height: 800 }, baseURL: new URL(page.url()).origin })
  try {
    const next = await target.newPage()
    await next.goto('/#/settings')
    const notice = next.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    expect(await next.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual([])
    const [chooser] = await Promise.all([
      next.waitForEvent('filechooser'), next.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer: await readFile(savedCopy) })
    await expect.poll(() => next.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual([
      expect.objectContaining({ id: 'qa-transfer-bean', name: 'Перенесённое зерно' }),
    ])
    await expect(next.getByLabel('Адрес проекта Supabase')).toBeHidden()
  } finally { await target.close() }
})
