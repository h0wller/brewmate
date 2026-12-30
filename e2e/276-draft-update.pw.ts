import { acceptPaddleSuggestions, expectPaddleReview } from './paddle-fixture'
import { installSimulatedR2 } from '../qa/fixtures/simulated-r2'
import { openBeanPassport } from './bean-disclosures'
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
    await openBeanPassport(page)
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
      // The export overlapped the already deferred update. Acknowledge its
      // actual result while the failed bean draft still independently blocks
      // reload; the old recovery assertions below remain unchanged.
      const operation = page.getByRole('region', { name: 'Операции с данными' })
      await expect(operation).toContainText('Резервная копия скачана.')
      await operation.getByRole('button', { name: 'Понятно, результат операции' }).click()
      await expect(operation).toHaveCount(0)
      expect(await page.evaluate(() => sessionStorage.getItem('qa276-documents'))).toBe(before.documents)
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
    await openBeanPassport(page)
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
  await expect(backup.getByRole('button', { name: 'Загрузить из файла' })).toHaveAccessibleDescription(/Куда перенести.*объединяет.*удаления из файла/i)
  await expect(cloud).toContainText('Нужен свой Supabase. Нет сервера? Используйте копию файлом.')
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

test.describe('mocked cloud exchange without service worker interception',()=>{
  test.use({serviceWorkers:'block'})
test('mobile cloud setup saves without network and shows a failed exchange separately', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const cloudRequests: string[] = []
  await page.route('https://sync.example/**', route => {
    const req = route.request()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,OPTIONS',
      'access-control-allow-headers': req.headers()['access-control-request-headers'] ?? '*',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    cloudRequests.push(req.url())
    return route.fulfill({ status: 400, headers, json: { code: 'QA_OFFLINE', message: 'Synthetic exchange failure' } })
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
  await url.fill('https://sync.example')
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
  const study = await page.locator('html').getAttribute('data-recipe-study') === 'recipe32'
  const measurements = page.getByRole('region', {name:'Замер TDS и EY', exact:true})
  const disclosure = page.getByText('Измерения TDS и EY', {exact:true})
  if (study) await measurements.getByRole('button', {name:'Добавить замер', exact:true}).click()
  else await disclosure.click()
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
  if (!study) await disclosure.click()
  await expect((study ? measurements : page).getByText(/1,45/)).toBeVisible()
})

test('manual two-device sync refuses a mistyped join code before creating another server journal',async ({browser,baseURL},info)=>{
  const serverUrl='https://sync.example.invalid'
  const publicKey='sb_publishable_synthetic_fixture'
  type Row={data:Record<string,unknown>;updated_at:string}
  const rows=new Map<string,Row>()
  const requests:{method:string;code:string}[]=[]
  let failNext: string|undefined
  let conflictNext=false
  let vanishNext=false
  let postGate:Promise<void>|undefined
  const origin=new URL(baseURL!).origin
  const createProfile=async()=>{
    const context=await browser.newContext({baseURL,viewport:{width:390,height:844},serviceWorkers:'block'})
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url()), request=route.request()
      if (url.origin===origin) return route.continue()
      if (url.origin!==serverUrl || url.pathname!=='/rest/v1/sync') return route.abort()
      const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':'*'}
      const method=request.method(), requestHeaders=request.headers()
      if (method==='OPTIONS') return route.fulfill({status:204,headers})
      const code=requestHeaders['x-sync-code']
      requests.push({method,code})
      const response=(json:unknown,status=200)=>route.fulfill({status,headers,json})
      if (failNext) {const error=failNext;failNext=undefined;return response({code:error,message:'Injected synthetic connection failure'},error==='42501'?403:400)}
      if (method==='GET') {
        expect(url.searchParams.get('id')).toBe('eq.'+code)
        const row=rows.get(code)
        return response(row?[row]:[])
      }
      if (method==='POST') {
        const body=request.postDataJSON()
        expect(body.id).toBe(code)
        // Hold the first app-level POST before publishing the row: a duplicate
        // handler's GET still sees no row and cannot hide behind an early insert.
        if(postGate)await postGate
        if (rows.has(code)) return response({code:'23505',message:'duplicate'},409)
        rows.set(code,{data:body.data,updated_at:body.updated_at})
        return response({id:code},201)
      }
      if (method==='PATCH') {
        const previous=rows.get(code)
        expect(url.searchParams.get('id')).toBe('eq.'+code)
        if (!previous || requestHeaders['x-sync-expected-updated-at']!==previous.updated_at) return response({code:'PGRST',message:'SYNC_CAS_CONFLICT'},409)
        if(vanishNext){
          vanishNext=false
          rows.delete(code)
          return response({code:'P0001',message:'SYNC_CAS_CONFLICT: synthetic row vanished'},409)
        }
        if(conflictNext){
          conflictNext=false
          const concurrent={...previous.data,logs:[...(Array.isArray(previous.data.logs)?previous.data.logs:[]),cup('race','Чашка третьей записи',30)]}
          rows.set(code,{data:concurrent,updated_at:new Date(Date.parse(previous.updated_at)+1).toISOString()})
          return response({code:'P0001',message:'SYNC_CAS_CONFLICT: synthetic concurrent write'},409)
        }
        const body=request.postDataJSON()
        rows.set(code,{data:body.data,updated_at:body.updated_at})
        return response({id:code})
      }
      return route.abort()
    })
    return {context,page:await context.newPage()}
  }
  const a=await createProfile(),b=await createProfile()
  const logs='brewmate.logs.v1',deleted='brewmate.deleted.v1'
  const cup=(id:string,title:string,updatedAt:number)=>({id,title,method:'v60',doseG:15,waterG:250,tempC:93,steps:[],startedAt:1,durationS:150,createdAt:1,updatedAt})
  const seed=async(page:typeof a.page,records:unknown[],tombstones:Record<string,number>)=>{
    await page.goto('/#/settings')
    await page.evaluate(({logs,deleted,records,tombstones})=>{localStorage.setItem(logs,JSON.stringify(records));localStorage.setItem(deleted,JSON.stringify(tombstones))},{logs,deleted,records,tombstones})
    await page.reload()
    const consent=page.getByRole('button',{name:'Понятно',exact:true});if(await consent.isVisible())await consent.click()
    await expect(page.getByText('Нужен свой Supabase. Нет сервера? Используйте копию файлом.')).toBeVisible()
    await expect(page.getByRole('button',{name:'Создать QR для подключения'})).toHaveCount(0)
  }
  const cloud=(page:typeof a.page)=>page.getByRole('region',{name:'Ручная синхронизация',exact:true})
  const codeField=(page:typeof a.page)=>cloud(page).getByLabel('Код подключения',{exact:true})
  const setup=async(page:typeof a.page,code:string|undefined)=>{
    await cloud(page).getByText('Настроить свой сервер',{exact:true}).click()
    await cloud(page).getByLabel('Адрес проекта Supabase').fill(serverUrl)
    await cloud(page).getByLabel('Публичный ключ Supabase').fill(publicKey)
    if(code===undefined)await cloud(page).getByRole('button',{name:'Создать код подключения'}).click()
    else await codeField(page).fill(code)
    const actual=await codeField(page).inputValue()
    await cloud(page).getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(cloud(page).getByRole('status')).toContainText('Сервер ещё не проверен')
    return actual
  }
  const update=(page:typeof a.page)=>cloud(page).getByRole('button',{name:'Обновить журнал'})
  const read=(page:typeof a.page,key:string)=>page.evaluate(k=>localStorage.getItem(k),key)
  const doubleCreate=async (page:typeof a.page,mode:'native'|'same-tick')=>{
    const button=cloud(page).getByRole('button',{name:'Создать новый журнал на сервере'})
    const start=requests.length
    const beforeSyncAt=JSON.parse((await read(page,'brewmate.sync.v1'))!).lastSyncAt
    const beforeUrl=page.url()
    let release!:()=>void
    postGate=new Promise<void>(resolve=>{release=resolve})
    try {
      if(mode==='native')await button.dblclick({delay:0})
      else await button.evaluate(el=>{
        el.dispatchEvent(new MouseEvent('click',{bubbles:true}))
        el.dispatchEvent(new MouseEvent('click',{bubbles:true}))
      })
      await expect.poll(()=>requests.slice(start).filter(x=>x.method==='POST').length).toBeGreaterThan(0)
      await expect(button).toBeVisible()
      await expect(button).toBeDisabled()
      // Let both dispatched events run while the first POST is still uncommitted.
      // The short observation window is a test harness, not a production lock guarantee.
      await page.waitForTimeout(200)
    } finally {release();postGate=undefined}
    await expect.poll(async()=>JSON.parse((await read(page,'brewmate.sync.v1'))!).lastSyncAt).not.toBe(beforeSyncAt)
    await page.waitForTimeout(200)
    expect(requests.slice(start).filter(x=>x.method==='POST')).toHaveLength(1)
    expect(requests.slice(start).map(x=>x.method)).toEqual(['GET','POST'])
    await expect(page).toHaveURL(beforeUrl) // no native click fall-through to another control/route
    await expect(cloud(page).getByText(/Последний успешный обмен:/)).toBeVisible()
    await expect(update(page)).toBeEnabled()
  }
  try {
    await seed(a.page,[cup('a','Чашка A',10),cup('shared','Старая версия',10)],{gone:100})
    await seed(b.page,[cup('b','Чашка B',20),cup('shared','Новая версия',20),cup('gone','Удалённая чашка',5)],{})
    const code=await setup(a.page,undefined)
    expect(code).toMatch(/^BM-[A-Z2-9]{4}(?:-[A-Z2-9]{4}){2}$/)
    expect(requests).toEqual([])
    // First-device creation requires an explicit second action, cancel and retry.
    const aBefore=await read(a.page,logs)
    await update(a.page).click()
    const create=cloud(a.page).getByRole('button',{name:'Создать новый журнал на сервере'})
    await expect(create).toBeVisible()
    expect(rows.size).toBe(0)
    expect(requests.map(x=>x.method)).toEqual(['GET'])
    await cloud(a.page).getByRole('button',{name:'Не создавать'}).click()
    await expect(create).toHaveCount(0)
    expect(await read(a.page,logs)).toBe(aBefore)
    expect(rows.size).toBe(0)
    // Re-enter Settings after cancelling; no background update or creation.
    const beforeRefresh=requests.length
    await a.page.reload()
    await expect(update(a.page)).toBeEnabled()
    expect(requests).toHaveLength(beforeRefresh)
    await update(a.page).click()
    await expect(create).toBeVisible()
    expect(rows.size).toBe(0)
    // Back from the offered action must not create or carry authorization into the next mount.
    const beforeBack=requests.length
    await a.page.getByRole('button',{name:'← Назад',exact:true}).click()
    await expect(a.page.getByRole('heading',{name:'Настройки',exact:true})).toHaveCount(0)
    await a.page.goto('/#/settings')
    await expect(update(a.page)).toBeEnabled()
    await expect(create).toHaveCount(0)
    expect(requests).toHaveLength(beforeBack)
    expect(rows.size).toBe(0)
    await update(a.page).click()
    await expect(create).toBeVisible()
    expect(rows.size).toBe(0)
    // Consent also applies to the actual persisted tuple, not stale React settings.
    const configKey='brewmate.sync.v1'
    const originalConfig=(await read(a.page,configKey))!
    const settingsTab=await a.context.newPage()
    await settingsTab.goto('/#/settings')
    await settingsTab.evaluate(({key,original})=>{
      localStorage.setItem(key,JSON.stringify({...JSON.parse(original),anonKey:'sb_publishable_changed_synthetic'}))
    },{key:configKey,original:originalConfig})
    await expect.poll(()=>read(a.page,configKey)).not.toBe(originalConfig)
    await a.page.bringToFront()
    const beforeStaleCreate=requests.length
    await create.click()
    await expect(cloud(a.page).getByRole('status')).toContainText('Настройки подключения изменились')
    expect(requests).toHaveLength(beforeStaleCreate)
    expect(rows.size).toBe(0)
    expect(await read(a.page,logs)).toBe(aBefore)
    await settingsTab.evaluate(({key,original})=>localStorage.setItem(key,original),{key:configKey,original:originalConfig})
    await settingsTab.close()
    await a.page.reload()
    await update(a.page).click()
    await expect(create).toBeVisible()
    expect(rows.size).toBe(0)
    await doubleCreate(a.page,'same-tick')
    await expect(cloud(a.page).getByRole('status')).toContainText('данные синхронизированы')
    expect(rows.size).toBe(1)
    const typo=code.slice(0,-1)+(code.endsWith('A')?'B':'A')
    await setup(b.page,typo)
    const before=await read(b.page,logs), beforeDeleted=await read(b.page,deleted)
    await update(b.page).click()
    await expect.poll(async()=>rows.has(typo)||await cloud(b.page).getByRole('status').filter({hasText:'Сервер не вернул журнал по этому коду'}).isVisible()).toBe(true)
    await b.page.screenshot({path:info.outputPath('manual-sync-typo.png')})
    expect(rows.has(typo)).toBe(false) // RED: a plausible wrong code silently creates a separate journal
    expect(requests.filter(x=>x.method==='POST'&&x.code===typo)).toEqual([])
    await expect(cloud(b.page).getByRole('status')).toContainText('Сервер не вернул журнал по этому коду')
    expect(await read(b.page,logs)).toBe(before)
    expect(await read(b.page,deleted)).toBe(beforeDeleted)
    await expect(cloud(b.page).getByText('Настройки сохранены. Последний успешный обмен не записан.')).toBeVisible()
    const bCreate=cloud(b.page).getByRole('button',{name:'Создать новый журнал на сервере'})
    await expect(bCreate).toBeVisible()
    await expect(cloud(b.page).getByRole('status')).toContainText('не найден или недоступен')
    await codeField(b.page).fill(code)
    await expect(bCreate).toHaveCount(0) // editing invalidates pending create permission
    await cloud(b.page).getByRole('button',{name:'Сохранить настройки'}).click()
    expect(rows.size).toBe(1)
    failNext='42501'
    await update(b.page).click()
    await expect(cloud(b.page).getByRole('status')).toContainText('Недостаточно прав')
    await expect(bCreate).toHaveCount(0)
    expect(await read(b.page,logs)).toBe(before)
    failNext='QA_RETRY'
    await update(b.page).click()
    await expect(cloud(b.page).getByRole('status')).toContainText('Не удалось синхронизировать')
    await expect(bCreate).toHaveCount(0)
    expect(await read(b.page,logs)).toBe(before)
    conflictNext=true
    const retryStart=requests.length
    await update(b.page).click()
    await expect(cloud(b.page).getByRole('status')).toContainText('данные синхронизированы')
    expect(requests.slice(retryStart).map(x=>x.method)).toEqual(['GET','PATCH','GET','PATCH'])
    await update(a.page).click()
    await expect(cloud(a.page).getByRole('status')).toContainText('данные синхронизированы')
    for(const page of [a.page,b.page]){
      const records=JSON.parse((await read(page,logs))!)
      expect(records.map((row:{id:string})=>row.id).sort()).toEqual(['a','b','race','shared'])
      expect(records.find((row:{id:string})=>row.id==='shared').title).toBe('Новая версия')
      expect(JSON.parse((await read(page,deleted))!)).toEqual({gone:100})
      await expect(cloud(page).getByText(/Последний успешный обмен:/)).toBeVisible()
    }
    // If an observed row disappears during CAS retry, ordinary Update cannot
    // recreate it. The next POST requires a new explicit Create action.
    const beforeVanishing={logs:await read(a.page,logs),deleted:await read(a.page,deleted),config:await read(a.page,'brewmate.sync.v1')}
    const disappearStart=requests.length
    vanishNext=true
    await update(a.page).click()
    await expect(cloud(a.page).getByRole('status')).toContainText('Сервер не вернул журнал по этому коду')
    await expect(create).toBeVisible()
    expect(requests.slice(disappearStart).map(x=>x.method)).toEqual(['GET','PATCH','GET'])
    expect(rows.size).toBe(0)
    expect(await read(a.page,logs)).toBe(beforeVanishing.logs)
    expect(await read(a.page,deleted)).toBe(beforeVanishing.deleted)
    expect(await read(a.page,'brewmate.sync.v1')).toBe(beforeVanishing.config)
    await doubleCreate(a.page,'native')
    expect(rows.size).toBe(1)
    expect(rows.get(code)?.data.logs).toEqual(JSON.parse(beforeVanishing.logs!))
    expect(rows.get(code)?.data.deleted).toEqual(JSON.parse(beforeVanishing.deleted!))
    const count=requests.length
    await b.page.reload()
    await expect(cloud(b.page).getByRole('button',{name:'Обновить журнал'})).toBeEnabled()
    expect(requests).toHaveLength(count)
    expect(rows.size).toBe(1)
    await expect(b.page.getByText('Нужен свой Supabase. Нет сервера? Используйте копию файлом.')).toBeVisible()
    expect(await b.page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390)
  }finally{await Promise.all([a.context.close(),b.context.close()])}
})

// First-bag drafts are in memory until explicit confirmation. An automatic
// worker activation must not destroy the photo or form while it is visible.
for (const action of ['cancel', 'save', 'photo-cancel', 'ocr-save', 'crop-cancel'] as const) {
  test(`first-bag draft survives service worker update until ${action}`, async ({ page, request, context, baseURL }) => {
    test.setTimeout(120_000)
    const origin = new URL(baseURL!).origin
    const outbound: string[] = []
    await context.route('**/*', route => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin !== origin || req.method() !== 'GET' || url.pathname.startsWith('/api/')) {
        outbound.push(req.method() + ' ' + url.pathname)
        return route.abort()
      }
      return route.continue()
    })
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.addInitScript(() => {
      sessionStorage.setItem('qa-bag-docs', String(Number(sessionStorage.getItem('qa-bag-docs') || '0') + 1))
      navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('qa-bag-controller', 'changed'))
    })
    await page.goto('/#/')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
    const name = bag.getByRole('textbox', { name: 'Название зерна', exact: true })
    const photo = bag.getByRole('img', { name: 'Выбранное фото пачки' })
    if (action === 'ocr-save' || action === 'photo-cancel' || action === 'crop-cancel') {
      const raw = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 1000; canvas.height = 650
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.fillStyle = '#111'; ctx.font = '44px sans-serif'
        ;['Coffee name: Amber Hill', 'Country: Rwanda', 'Variety: Bourbon', 'Process: washed']
          .forEach((line, i) => ctx.fillText(line, 40, 80 + 90 * i))
        return canvas.toDataURL('image/png').split(',')[1]!
      })
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        bag.getByRole('button', { name: 'Камера', exact: true }).click(),
      ])
      await chooser.setFiles({ name: 'qa.png', mimeType: 'image/png', buffer: Buffer.from(raw, 'base64') })
      await expect(photo).toHaveJSProperty('naturalWidth', 1000)
      if (action === 'ocr-save') {
        await bag.getByRole('button', { name: 'Прочитать на устройстве', exact: true }).click()
        await expectPaddleReview(bag)
        await expect(name).toHaveValue('')
        await acceptPaddleSuggestions(bag,['Amber Hill'])
        await expect(name).toHaveValue('Amber Hill')
      } else if (action === 'crop-cancel') {
        await bag.getByRole('button',{name:'Обрезать фото',exact:true}).click()
        const stage=bag.getByLabel('Область обрезки фото',{exact:true})
        await expect(stage.locator('img')).toHaveJSProperty('naturalWidth',1000)
        await stage.press('Shift+ArrowLeft')
      }
    } else {
      await bag.getByRole('button', { name: 'Ввести вручную', exact: true }).click()
      await name.fill('QA unsaved local label')
    }
    const cropSelection = bag.locator('.label-crop-selection')
    const cropPhoto=bag.locator('.label-crop-stage img')
    const shown = action === 'photo-cancel' ? await photo.getAttribute('src') : action === 'crop-cancel' ? await cropPhoto.getAttribute('src') : await name.inputValue()
    const selected = action === 'crop-cancel' ? await cropSelection.getAttribute('style') : null
    const readWitness = () => page.evaluate(() => ({ raw: localStorage.getItem('brewmate.beans.v1'), docs: sessionStorage.getItem('qa-bag-docs') }))
    const before = await readWitness()
    await page.evaluate(() => sessionStorage.removeItem('qa-bag-controller'))
    expect((await request.post('/__e2e/switch', { data: { version: 'v2' } })).ok()).toBe(true)
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() }).catch(() => undefined)
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa-bag-controller'))).toBe('changed')
    await expect(page.getByText('Обновление ожидает подтверждения зерна')).toBeVisible()
    if (action === 'photo-cancel') await expect(photo).toHaveAttribute('src', shown!)
    else if(action==='crop-cancel') {
      await expect(cropPhoto).toHaveAttribute('src',shown!)
      await expect(cropSelection).toHaveAttribute('style',selected!)
      await expect(bag.getByRole('button',{name:'Прочитать выделенное',exact:true})).toBeVisible()
    } else await expect(name).toHaveValue(shown!)
    expect(await readWitness()).toEqual(before)
    if(action==='crop-cancel') await bag.getByRole('button',{name:'Назад',exact:true}).click()
    const cancel = action === 'cancel' || action === 'photo-cancel' || action === 'crop-cancel'
    const button = cancel ? bag.getByRole('button', { name: 'Отмена', exact: true }) : bag.locator('button[type=submit]')
    await Promise.all([page.waitForEvent('load'), button.click()])
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('qa-bag-docs'))).catch(() => 0)).toBe(Number(before.docs) + 1)
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))
    expect(saved).toHaveLength(cancel ? 0 : 1)
    if (!cancel) expect(saved[0].name).toBe(shown)
    if (cancel) expect((await readWitness()).raw).toBe(before.raw)
    expect(outbound).toEqual([])
  })
}


test('PWA waits for an unsaved complete R2 reading with no manual masses',async({context,page,request})=>{
  test.setTimeout(60_000)
  const cup={id:'qa-r2-cup',title:'Тестовая чашка R2',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:180,pourTo:250}],startedAt:1,durationS:180,createdAt:2}
  const key='brewmate.extraction-records.v1'
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  await context.addInitScript(cup=>{
    if(!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
    sessionStorage.setItem('qa-r2-doc',String(Number(sessionStorage.getItem('qa-r2-doc')??0)+1))
    navigator.serviceWorker.addEventListener('controllerchange',()=>sessionStorage.setItem('qa-r2-sw','yes'))
  },cup)
  await installSimulatedR2(page)
  await page.setViewportSize({width:320,height:844})
  await page.goto('/#/journal/qa-r2-cup')
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller),{timeout:15_000}).toBe(true)
  const notice=page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true})
  if(await add.isVisible()) await add.click()
  else await page.getByText('Измерения TDS и EY',{exact:true}).click()
  await page.getByText('DiFluid R2 по Bluetooth',{exact:true}).click()
  await page.getByRole('button',{name:'Подключить R2',exact:true}).click()
  await page.getByRole('button',{name:'Принять измерение с R2',exact:true}).click()
  await expect(page.getByText('TDS напитка: 8,11%',{exact:true})).toBeVisible()
  await expect(page.getByLabel('TDS напитка, %',{exact:true})).toHaveValue('')
  const collapse=page.getByRole('button',{name:'Свернуть',exact:true})
  const collapsed=await collapse.isVisible()
  if(collapsed){
    await collapse.click()
    await expect(page.getByText('Замер с R2 готов, не сохранён.',{exact:true})).toBeVisible()
    await expect(page.getByText('TDS напитка: 8,11%',{exact:true})).toBeHidden()
  }
  const before=await page.evaluate(()=>{sessionStorage.removeItem('qa-r2-sw');return sessionStorage.getItem('qa-r2-doc')})
  const other=await context.newPage()
  await other.goto('/#/settings')
  const otherNotice=other.getByRole('button',{name:'Понятно',exact:true})
  if(await otherNotice.isVisible())await otherNotice.click()
  await expect.poll(()=>other.evaluate(()=>!!navigator.serviceWorker.controller),{timeout:15_000}).toBe(true)
  expect((await request.post('/__e2e/switch',{data:{version:'v2'}})).ok()).toBe(true)
  const update=other.getByRole('region',{name:'Обновление приложения'})
  await update.getByRole('button',{name:'Проверить обновления'}).click()
  await expect(update.getByRole('status')).toHaveText('BrewMate обновлён.',{timeout:20_000})
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('qa-r2-sw')).catch(()=>null),{timeout:15_000}).toBe('yes')
  await expect(page.getByText('Обновление ожидает сохранения замера')).toBeVisible({timeout:3000})
  expect(await page.evaluate(()=>sessionStorage.getItem('qa-r2-doc'))).toBe(before)
  if(collapsed)await add.click()
  await expect(page.getByText('TDS напитка: 8,11%',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Прикрепить замер к этой чашке',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('qa-r2-doc')).catch(()=>null)).toBe(String(Number(before)+1))
  const rows=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),key)
  expect(rows).toHaveLength(1)
  expect(rows[0].measurement.readings[0]).toMatchObject({source:'ble',tdsPercent:8.11})
})

for (const outcome of ['save', 'disconnect'] as const) test(`PWA waits for armed R2 reading before the physical measurement button · ${outcome}`,async({context,page,request})=>{
  test.setTimeout(60_000)
  const cup={id:'qa-r2-cup',title:'Тестовая чашка R2',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:180,pourTo:250}],startedAt:1,durationS:180,createdAt:2}
  const key='brewmate.extraction-records.v1'
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  await context.addInitScript(cup=>{
    if(!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
    sessionStorage.setItem('qa-r2-doc',String(Number(sessionStorage.getItem('qa-r2-doc')??0)+1))
    navigator.serviceWorker.addEventListener('controllerchange',()=>sessionStorage.setItem('qa-r2-sw','yes'))
  },cup)
  await installSimulatedR2(page, true)
  await page.setViewportSize({width:320,height:844})
  await page.goto('/#/journal/qa-r2-cup')
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller),{timeout:15_000}).toBe(true)
  const notice=page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  const add=page.getByRole('button',{name:'Добавить замер',exact:true})
  if(await add.isVisible()) await add.click()
  else await page.getByText('Измерения TDS и EY',{exact:true}).click()
  await page.getByText('DiFluid R2 по Bluetooth',{exact:true}).click()
  await page.getByRole('button',{name:'Подключить R2',exact:true}).click()
  await page.getByRole('button',{name:'Принять измерение с R2',exact:true}).click()
  await expect(page.getByText('Нажмите кнопку измерения на R2.',{exact:true})).toBeVisible()
  await expect(page.getByLabel('TDS напитка, %',{exact:true})).toHaveValue('')
  const before=await page.evaluate(()=>{sessionStorage.removeItem('qa-r2-sw');return sessionStorage.getItem('qa-r2-doc')})
  const other=await context.newPage()
  await other.goto('/#/settings')
  const otherNotice=other.getByRole('button',{name:'Понятно',exact:true})
  if(await otherNotice.isVisible())await otherNotice.click()
  await expect.poll(()=>other.evaluate(()=>!!navigator.serviceWorker.controller),{timeout:15_000}).toBe(true)
  expect((await request.post('/__e2e/switch',{data:{version:'v2'}})).ok()).toBe(true)
  const update=other.getByRole('region',{name:'Обновление приложения'})
  await update.getByRole('button',{name:'Проверить обновления'}).click()
  await expect(update.getByRole('status')).toHaveText('BrewMate обновлён.',{timeout:20_000})
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('qa-r2-sw')).catch(()=>null),{timeout:15_000}).toBe('yes')
  expect(await page.evaluate(()=>sessionStorage.getItem('qa-r2-doc')),'controller change must not reload the armed capture').toBe(before)
  await expect(page.getByText('Обновление ожидает сохранения замера')).toBeVisible({timeout:3000})
  await expect(page.getByText('Нажмите кнопку измерения на R2.',{exact:true})).toBeVisible()
  if (outcome === 'save') {
    await page.evaluate(()=>{(window as unknown as {qaPressR2:()=>void}).qaPressR2()})
    await expect(page.getByText('TDS напитка: 8,11%',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'Указать массы для EY',exact:true}).click()
    await page.getByLabel('Фактическая доза, г (необязательно)',{exact:true}).fill('18,5')
    await page.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('35')
    await page.getByRole('button',{name:'Прикрепить замер к этой чашке',exact:true}).click()
  } else await page.evaluate(()=>{(window as unknown as {qaDisconnectR2:()=>void}).qaDisconnectR2()})
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('qa-r2-doc')).catch(()=>null)).toBe(String(Number(before)+1))
  await page.waitForLoadState()
  const rows=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]'),key)
  expect(rows).toHaveLength(outcome === 'save' ? 1 : 0)
  if (outcome === 'save') {
    expect(rows[0].logId).toBe(cup.id)
    expect(rows[0].measurement.readings[0]).toMatchObject({source:'ble',tdsPercent:8.11})
    expect(rows[0].measurement.actualDryDose).toMatchObject({grams:18.5,source:'user_reported'})
    expect(rows[0].measurement.beverageMass).toMatchObject({grams:35,source:'user_reported'})
  }
  expect(await page.evaluate(()=>sessionStorage.getItem('qa-r2-doc'))).toBe(String(Number(before)+1))
})

// A cup may have a failed note or a pending journal mutation without any measurement draft.
// A real controllerchange must use the app's deferred-reload gate, not a native leave dialog.
for (const outcome of ['retry', 'discard-empty', 'two-drafts', 'delete', 'clean'] as const) {
  test(`PWA cup update protects journal activity · ${outcome}`, async ({ context, page, request }, info) => {
    test.setTimeout(60_000)
    const journal = 'brewmate.logs.v1'
    const measurements = 'brewmate.extraction-records.v1'
    const cup = { id: 'qa-cup-update', title: 'Чашка QA', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [{duration: 180, pourTo: 250}], startedAt: 1, durationS: 180, createdAt: 2, notes: 'Сохранённая заметка QA' }
    const another = { ...cup, id: 'qa-other-cup', title: 'Другая чашка QA', startedAt: 3, createdAt: 4 }
    const original = JSON.stringify([cup, another])
    const isNote = outcome === 'retry' || outcome === 'discard-empty' || outcome === 'two-drafts'
    expect((await request.post('/__e2e/switch', {data: {version: 'v1'}})).ok()).toBe(true)
    await context.addInitScript(({journal, measurements, original}) => {
      if (localStorage.getItem(journal) === null) localStorage.setItem(journal, original)
      if (localStorage.getItem(measurements) === null) localStorage.setItem(measurements, '[]')
      sessionStorage.setItem('qa-cup-update-doc', String(Number(sessionStorage.getItem('qa-cup-update-doc') ?? 0) + 1))
      navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('qa-cup-update-sw', 'yes'))
    }, {journal, measurements, original})
    await page.setViewportSize({width: outcome === 'discard-empty' ? 320 : 390, height: 844})
    await page.goto('/#/journal/qa-cup-update')
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), {timeout: 15_000}).toBe(true)
    const notice = page.getByRole('button', {name: 'Понятно', exact: true})
    if (await notice.isVisible()) await notice.click()
    const note = page.locator('#log-notes')
    if (!await note.isVisible()) await page.getByText(/Оценка и заметка|Дополнить запись/).first().click()
    await expect(note).toHaveValue(cup.notes)
    const other = await context.newPage()
    await other.goto('/#/settings')
    const otherNotice = other.getByRole('button', {name: 'Понятно', exact: true})
    if (await otherNotice.isVisible()) await otherNotice.click()
    await expect.poll(() => other.evaluate(() => !!navigator.serviceWorker.controller), {timeout: 15_000}).toBe(true)
    const read = () => page.evaluate(({journal, measurements}) => ({
      docs: Number(sessionStorage.getItem('qa-cup-update-doc')), raw: localStorage.getItem(journal),
      sidecar: localStorage.getItem(measurements), deleted: localStorage.getItem('brewmate.deleted.v1'),
    }), {journal, measurements})
    const before = await read()
    await page.evaluate(() => sessionStorage.removeItem('qa-cup-update-sw'))
    const dialogs: string[] = []
    page.on('dialog', async dialog => {
      dialogs.push(dialog.type())
      if (dialog.type() === 'confirm' && outcome === 'delete') await dialog.accept()
      else await dialog.dismiss()
    })
    const lock = 'brewmate:journal-mutation:v1'
    const release = () => page.evaluate(() => window.dispatchEvent(new Event('qa-release-cup-update-lock'))).catch(() => undefined)
    try {
      if (isNote) {
        await page.evaluate(key => {
          const set = Storage.prototype.setItem
          Storage.prototype.setItem = function(k, v) {
            if (this === localStorage && k === key && !sessionStorage.getItem('qa-cup-note-retry')) throw new DOMException('QA quota failure', 'QuotaExceededError')
            return set.call(this, k, v)
          }
        }, journal)
        await note.fill(outcome === 'discard-empty' ? '' : 'Несохранённая заметка QA')
        await expect(page.getByText(/Заметка не сохранена/)).toBeVisible()
        if (outcome === 'two-drafts') {
          const add = page.getByRole('button', {name: 'Добавить замер', exact: true})
          if (await add.isVisible()) await add.click()
          else await page.getByText('Измерения TDS и EY', {exact: true}).click()
          await page.getByLabel('TDS напитка, %').fill('1.45')
        }
      } else if (outcome === 'delete') {
        // Hold the real journal lock in the original document. An updating idle
        // helper tab must not inadvertently release this queued mutation.
        await page.evaluate(name => {
          void navigator.locks.request(name, () => new Promise<void>(resolve => window.addEventListener('qa-release-cup-update-lock', () => resolve(), {once: true})))
        }, lock)
        const lockState = () => page.evaluate(name => navigator.locks.query().then(s => [s.held?.filter(x => x.name === name).length, s.pending?.filter(x => x.name === name).length]), lock)
        await expect.poll(lockState).toEqual([1, 0])
        await page.getByRole('button', {name: 'Удалить запись', exact: true}).click()
        await expect.poll(lockState).toEqual([1, 1])
      }
      expect((await request.post('/__e2e/switch', {data: {version: 'v2'}})).ok()).toBe(true)
      const update = other.getByRole('region', {name: 'Обновление приложения'})
      await update.getByRole('button', {name: 'Проверить обновления'}).click()
      await expect(update.getByRole('status')).toHaveText('BrewMate обновлён.', {timeout: 20_000})
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa-cup-update-sw')).catch(() => null), {timeout: 15_000}).toBe('yes')
      if (outcome !== 'clean') {
        await expect(page.getByText(outcome === 'delete' ? 'Обновление ожидает удаления чашки' : 'Обновление ожидает сохранения заметки', {exact: true})).toBeVisible({timeout: 3000})
        expect(await read()).toEqual(before)
        expect(dialogs).toEqual(outcome === 'delete' ? ['confirm'] : [])
        if (isNote) await expect(note).toHaveValue(outcome === 'discard-empty' ? '' : 'Несохранённая заметка QA')
        await page.screenshot({path: info.outputPath('cup-update-deferred.png')})
        if (outcome === 'delete') await release()
        else if (outcome === 'retry') {
          await page.evaluate(() => sessionStorage.setItem('qa-cup-note-retry', 'yes'))
          await page.getByRole('button', {name: 'Повторить сохранение заметки'}).click()
        } else {
          await page.getByRole('button', {name: 'Сбросить черновик заметки'}).click()
          if (outcome === 'two-drafts') {
            await expect(page.getByText('Обновление ожидает сохранения замера')).toBeVisible()
            expect(await read()).toEqual(before)
            await expect(page.getByLabel('TDS напитка, %')).toHaveValue('1.45')
            await page.getByRole('button', {name: 'Сбросить черновик замера'}).click()
          }
        }
      }
      await expect.poll(async () => (await read().catch(() => null))?.docs).toBe(before.docs + 1)
      await page.waitForLoadState()
      const after = await read()
      expect(after.docs).toBe(before.docs + 1)
      expect(dialogs).toEqual(outcome === 'delete' ? ['confirm'] : [])
      expect(after.sidecar).toBe(before.sidecar)
      if (outcome === 'retry') {
        const [saved, untouched] = JSON.parse(after.raw!)
        expect(untouched).toEqual(another)
        const {updatedAt: _updated, provenance: _provenance, ...fields} = saved
        expect(fields).toEqual({...cup, notes: 'Несохранённая заметка QA'})
        expect(after.deleted).toBe(before.deleted)
      } else if (outcome === 'delete') {
        expect(JSON.parse(after.raw!)).toEqual([another])
        expect(JSON.parse(after.deleted!)[cup.id]).toBeGreaterThan(cup.createdAt)
        await expect(page).toHaveURL(/#\/journal$/)
      } else {
        expect(after.raw).toBe(before.raw)
        expect(after.deleted).toBe(before.deleted)
      }
    } finally { if (outcome === 'delete') await release() }
  })
}
