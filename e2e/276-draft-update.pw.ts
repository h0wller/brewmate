import { openSoloCupping } from '../qa/fixtures/open-solo-cupping'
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
      await expect.soft(page.getByRole('button', { name: 'Создать рецепт' })).toBeDisabled({ timeout: 2000 })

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
      await expect(page.getByRole('button', { name: 'Создать рецепт' })).toBeEnabled()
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
  const recipes = page.getByRole('region', { name: 'Только рецепты (CoffeeJSON)', exact: true })
  const cloud = page.getByRole('region', { name: 'Ручная синхронизация', exact: true })
  await expect(backup.getByRole('button', { name: /Скачать копию/ })).toBeVisible()
  await expect(backup.getByRole('button', { name: 'Скачать копию' })).toHaveAccessibleDescription('Где есть записи')
  await expect(backup.getByRole('button', { name: 'Загрузить из файла' })).toHaveAccessibleDescription('Куда перенести')
  await expect(cloud).toContainText('Только вручную, через свой сервер.')
  await expect(recipes.getByRole('button', { name: /Рецепты из CoffeeJSON/ })).toBeHidden()
  await expect(cloud.getByLabel('Адрес проекта Supabase')).toBeHidden()
  await expect(cloud.getByRole('link')).toHaveCount(0)
  await expect(cloud.getByRole('button', { name: 'Обновить журнал' })).toBeHidden()
  await backup.getByText('Как перенести и что в копии', { exact: true }).press('Enter')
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
  await page.getByText('Только рецепты (CoffeeJSON)', { exact: true }).press('Enter')
  await expect(recipes.getByRole('button', { name: /Рецепты из CoffeeJSON/ })).toBeVisible()
  await expect(recipes.getByRole('status')).toBeEmpty()
  await cloud.getByText('Настроить свой сервер', { exact: true }).press('Enter')
  await expect(cloud.getByLabel('Адрес проекта Supabase')).toBeVisible()
})

test('settings choices fit above the bottom navigation on a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/#/settings', { waitUntil: 'domcontentloaded' })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true)
  await expect(page.getByText('BrewMate готов работать офлайн', { exact: true })).toBeHidden()
  for (const action of [
    page.getByRole('button', { name: 'Скачать копию', exact: true }),
    page.getByRole('button', { name: 'Загрузить из файла', exact: true }),
    page.getByText('Настроить свой сервер', { exact: true }),
  ]) {
    await expect(action).toBeInViewport({ ratio: 1 })
    const hit = await action.evaluate(el => {
      const r = el.getBoundingClientRect()
      const target = document.elementFromPoint(r.x + r.width / 2, r.bottom - 5)
      return { label: el.textContent, height: r.height, reachable: el.contains(target), coveredBy: target?.className }
    })
    expect(hit.height, hit.label ?? '').toBeGreaterThanOrEqual(44)
    expect(hit.reachable, JSON.stringify(hit)).toBe(true)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('mobile cloud setup saves without network and shows a failed exchange separately', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const cloudRequests: string[] = []
  await page.route('https://test-project.supabase.co/**', route => {
    cloudRequests.push(route.request().url())
    return route.fulfill({ status: 400, json: { code: 'QA_OFFLINE', message: 'Synthetic exchange failure' } })
  })
  await page.goto('/#/settings', { waitUntil: 'domcontentloaded' })
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const cloud = page.getByRole('region', { name: 'Ручная синхронизация', exact: true })
  await cloud.getByText('Настроить свой сервер', { exact: true }).press('Enter')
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
  await expect(cloud.getByRole('status')).toContainText('Сервер ещё не проверен')
  const sync = cloud.getByRole('button', { name: 'Обновить журнал' })
  await expect(sync).toBeEnabled()
  await code.fill('BM-OTHER-CODE-TEST')
  await expect(sync).toBeDisabled()
  await code.fill('BM-ABCD-EFGH-JKLM')
  await expect(sync).toBeEnabled()
  expect(cloudRequests).toEqual([])
  await sync.click()
  await expect(cloud.getByRole('status')).toContainText('Не удалось синхронизировать')
  await expect(cloud.getByText('Настройки сохранены. Последний успешный обмен не записан.')).toBeVisible()
  expect(cloudRequests.length).toBeGreaterThan(0)
  const requestsAfterSync = cloudRequests.length
  await page.reload()
  await cloud.getByText('Настройки своего сервера', { exact: true }).press('Enter')
  await expect(code).toHaveValue('BM-ABCD-EFGH-JKLM')
  expect(cloudRequests).toHaveLength(requestsAfterSync)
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
    const report = next.getByRole('region', { name: 'Резервная копия' }).getByRole('status')
    await expect(report).toContainText('добавлено 1, обновлено 0, удалено 0')
    const input = next.getByRole('region', { name: 'Резервная копия' }).locator('input[type=file]')
    await input.setInputFiles(savedCopy)
    await expect(report).toContainText('добавлено 0, обновлено 0, удалено 0')
    await expect(report).toContainText('В файле: рецептов 0, зерна 1')
    expect(JSON.parse((await next.evaluate(key => localStorage.getItem(key), key))!)).toHaveLength(1)
    await expect(next.getByLabel('Адрес проекта Supabase')).toBeHidden()
  } finally { await target.close() }
})

test('manual update explains up-to-date and offline outcomes', async ({ context, page, request }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.goto('/#/')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true)
  await page.goto('/#/settings')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  const card = page.getByRole('region', { name: 'Обновление приложения' })
  const check = card.getByRole('button', { name: 'Проверить обновления' })
  await check.press('Enter')
  await expect(card.getByRole('status')).toHaveText(/Новой версии нет/)
  await expect(check).toBeFocused()
  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  await check.click()
  await expect(card.getByRole('status')).toHaveText(/Нет интернета/)
  await expect(check).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('manual update times out, prevents overlapping clicks and can retry', async ({ page }) => {
  await page.goto('/#/settings')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.evaluate(() => {
    let calls = 0
    Object.defineProperty(navigator.serviceWorker, 'getRegistration', { value: () => {
      calls++
      if (calls === 1) return new Promise(() => {})
      return Promise.reject(new Error('QA failed request'))
    } })
  })
  await page.clock.install()
  const card = page.getByRole('region', { name: 'Обновление приложения' })
  const check = card.getByRole('button', { name: 'Проверить обновления' })
  await check.press('Enter')
  await expect(check).toBeDisabled()
  await check.press('Enter')
  await expect(card.getByRole('status')).toHaveText(/Проверяем/)
  await page.clock.fastForward(10_001)
  await expect(card.getByRole('status')).toHaveText(/Нет ответа/)
  await expect(check).toBeEnabled()
  await check.press('Enter')
  await expect(card.getByRole('status')).toHaveText(/не удалась/)
})

test('manual update confirms the new version after the guarded reload', async ({ page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.goto('/#/')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true)
  await page.goto('/#/settings')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  expect((await request.post('/__e2e/switch', { data: { version: 'v2' } })).ok()).toBe(true)
  const card = page.getByRole('region', { name: 'Обновление приложения' })
  await card.getByRole('button', { name: 'Проверить обновления' }).click()
  await expect(card.getByRole('status')).toHaveText('BrewMate обновлён.', { timeout: 20_000 })
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('brewmate.pwa-reloaded.v1'))).toBeNull()
  await page.reload()
  await expect(card.getByRole('status')).toBeEmpty()
})


for (const manual of [false, true]) {
  test(`PWA waits for an unsaved cupping draft (${manual ? 'from settings' : 'automatic'}), then reloads after save`, async ({ context, page, request }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({width:320,height:844})
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await context.addInitScript(() => {
      sessionStorage.setItem('test-document', String(Number(sessionStorage.getItem('test-document') ?? '0') + 1))
      navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('test-controller-changed','yes'))
    })
    await page.goto('/#/')
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), {timeout: 15000}).toBe(true)
    await page.goto('/#/cupping')
    await openSoloCupping(page)
    const name = page.getByRole('textbox', {name:'Название пробы', exact:true})
    const notes = page.getByRole('textbox', {name:'Заметки к описанию', exact:true})
    await name.fill('Незавершённый лот')
    await notes.fill('Черновая заметка')
    const doc = await page.evaluate(() => {
      sessionStorage.removeItem('test-controller-changed')
      return sessionStorage.getItem('test-document')
    })
    if (manual) await page.goto('/#/settings')
    expect((await request.post('/__e2e/switch', { data: { version: 'v2' } })).ok()).toBe(true)
    if (manual) await page.getByRole('button', {name:'Проверить обновления', exact:true}).click()
    else await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() }).catch(e => {
      if (!String(e).includes('Execution context was destroyed')) throw e
    })
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test-controller-changed')).catch(() => null), {timeout: 15000}).toBe('yes')
    expect(await page.evaluate(() => sessionStorage.getItem('test-document')), 'App reload before the cup can be saved').toBe(doc)
    await expect(page.getByText('Обновление ожидает сохранения пробы')).toBeVisible()
    if (manual) await page.goto('/#/cupping')
    await expect(notes).toHaveValue('Черновая заметка')
    await page.getByRole('button', {name:'Сохранить пробу CVA'}).click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test-document')).catch(() => doc)).toBe(String(Number(doc) + 1))
    await page.getByRole('button', {name:'Незавершённый лот', exact:true}).click()
    await expect(notes).toHaveValue('Черновая заметка')
  })
}

test('PWA update from another tab waits for the unsaved extraction measurement', async ({ context, page, request }) => {
  test.setTimeout(60_000)
  const cup = {
    id: 'qa-tds-cup', title: 'Тестовая чашка', method: 'v60', doseG: 15, waterG: 250,
    tempC: 93, steps: [{duration: 180, pourTo: 250}], startedAt: 1, durationS: 180, createdAt: 2,
  }
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await context.addInitScript(cup => {
    if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
    sessionStorage.setItem('qa-tds-doc', String(Number(sessionStorage.getItem('qa-tds-doc') ?? 0) + 1))
    navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('qa-tds-sw','yes'))
  }, cup)
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/#/journal/qa-tds-cup')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), {timeout: 15_000}).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText('Измерения TDS и EY', {exact:true}).click()
  const tds = page.getByLabel('TDS напитка, %')
  const mass = page.getByLabel('Масса напитка без тары, г')
  await tds.fill('1.45')
  await page.getByText(/^Рассчитать EY/).click()
  await mass.fill('250')
  const before = await page.evaluate(() => {
    sessionStorage.removeItem('qa-tds-sw')
    return sessionStorage.getItem('qa-tds-doc')
  })
  const other = await context.newPage()
  await other.goto('/#/settings')
  const otherNotice = other.getByRole('button', { name: 'Понятно', exact: true })
  if (await otherNotice.isVisible()) await otherNotice.click()
  // The second tab must already be controlled by v1 before switching the server.
  await expect.poll(() => other.evaluate(() => !!navigator.serviceWorker.controller), {timeout: 15_000}).toBe(true)
  expect((await request.post('/__e2e/switch', { data: { version: 'v2' } })).ok()).toBe(true)
  const update = other.getByRole('region', {name:'Обновление приложения'})
  await update.getByRole('button', {name:'Проверить обновления'}).click()
  await expect(update.getByRole('status')).toHaveText('BrewMate обновлён.', {timeout: 20_000})
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa-tds-sw')).catch(() => null), {timeout: 15_000}).toBe('yes')
  await expect(page.getByText('Обновление ожидает сохранения замера')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('qa-tds-doc'))).toBe(before)
  await expect(tds).toHaveValue('1.45')
  await expect(mass).toHaveValue('250')
  await page.getByRole('checkbox', {name:'Я использовал 15 г кофе'}).check()
  await page.getByRole('button', {name:'Сохранить замер'}).click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa-tds-doc')).catch(() => null)).toBe(String(Number(before) + 1))
  await page.getByText('Измерения TDS и EY', {exact:true}).click()
  await expect(page.getByText(/1,45/)).toBeVisible()
})
