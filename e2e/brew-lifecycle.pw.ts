import { expect, test } from '@playwright/test'

const recipeTitle = 'E2E V60'

async function dismissOfflineReadyPrompt(page: import('@playwright/test').Page) {
  const prompt = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  await prompt.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => undefined)
  if (await prompt.isVisible()) {
    await prompt.getByRole('button', { name: 'Понятно' }).click()
    await expect(prompt).toHaveCount(0)
  }
}

async function createRecipe(page: import('@playwright/test').Page, title = recipeTitle, durationS = 3) {
  await page.goto('/#/brew/new')
  await dismissOfflineReadyPrompt(page)
  await page.getByPlaceholder('V60 15 г').fill(title)
  // Keep the lifecycle fixture a single short step even with a full starter recipe.
  await page.getByRole('button', { name: 'Удалить шаг 3' }).click()
  await page.getByRole('button', { name: 'Удалить шаг 2' }).click()
  await page.getByLabel('Шаг 1: секунды').fill(String(durationS))
  await page.getByLabel('Шаг 1: вес, г').fill('40')
  await dismissOfflineReadyPrompt(page)
  await page.getByRole('button', { name: 'Сохранить' }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: 'Сохранить' }).click()
  expect(new URL(page.url()).hash).toBe('#/recipes')
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  await page.getByText(title, { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Старт' })).toBeVisible()
}

async function switchToUpdatedWorker(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
) {
  const response = await request.post('/__e2e/switch', { data: { version: 'v2' } })
  expect(response.ok()).toBe(true)
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    await registration.update()
  })
}

test.beforeEach(async ({ request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
})

test('recipe → timer → pause/resume → journal saves one log without fabricated scale output', async ({ page }) => {
  await createRecipe(page)

  await page.getByRole('button', { name: 'Старт' }).click()
  await expect(page.getByRole('button', { name: 'Пауза' })).toBeVisible()
  await page.getByRole('button', { name: 'Пауза' }).click()
  await expect(page.getByRole('button', { name: 'Продолжить' })).toBeVisible()
  await page.getByRole('button', { name: 'Продолжить' }).click()

  const saveButton = page.getByRole('button', { name: /Записать в журнал/ })
  await expect(saveButton).toBeVisible({ timeout: 8_000 })
  await saveButton.click()
  await expect(page).toHaveURL(/#\/journal\//)

  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
  expect(logs).toHaveLength(1)
  expect(logs[0].title).toBe(recipeTitle)
  expect(logs[0].durationS).toBeGreaterThan(0)
  expect(Object.hasOwn(logs[0], 'finalG')).toBe(false)
  expect(Object.hasOwn(logs[0], 'curve')).toBe(false)
})

test('a forced page reload restores a paused brew and its saved weight samples', async ({ page }) => {
  await createRecipe(page, 'E2E restore')
  await page.getByRole('button', { name: 'Старт' }).click()
  await page.getByRole('button', { name: 'Пауза' }).click()

  const recipeId = await page.evaluate(() => {
    const match = location.hash.match(/^#\/brew\/([^/]+)$/)
    if (!match) throw new Error('Expected timer route with recipe id')
    return decodeURIComponent(match[1])
  })

  const samples = [{ t: 0, g: 0 }, { t: 1, g: 12.5 }, { t: 2, g: 24.7 }]
  await page.evaluate(({ id, curve }) => {
    const key = 'brewmate.active-brew.v1:' + encodeURIComponent(id)
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    saved.status = 'pause'
    saved.elapsed = 1.5
    saved.savedAt = Date.now()
    saved.samples = curve
    localStorage.setItem(key, JSON.stringify(saved))
  }, { id: recipeId, curve: samples })

  await page.reload()
  await expect(page.getByText(/Восстановлено незавершённое заваривание/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Продолжить' })).toBeVisible()

  const restored = await page.evaluate(id => {
    const key = 'brewmate.active-brew.v1:' + encodeURIComponent(id)
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  }, recipeId)
  expect(restored.status).toBe('pause')
  expect(restored.elapsed).toBe(1.5)
  expect(restored.samples).toEqual(samples)

  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page.getByRole('button', { name: 'Пауза' })).toBeVisible()

  const saveButton = page.getByRole('button', { name: /Записать в журнал/ })
  await expect(saveButton).toBeVisible({ timeout: 8_000 })
  await saveButton.click()
  await expect(page).toHaveURL(/#\/journal\//)

  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
  expect(logs).toHaveLength(1)
  expect(logs[0].finalG).toBe(24.7)
  expect(logs[0].curve).toEqual(samples)
  expect(logs[0].curve.filter((sample: { g: number }) => sample.g === 24.7)).toHaveLength(1)
})

test('defers a Service Worker update while brewing and reloads once after resetting the active brew', async ({ page, request }) => {
  await page.addInitScript(() => {
    const previous = Number(sessionStorage.getItem('__e2e_document_reloads') ?? '0')
    window.addEventListener('beforeunload', () => {
      sessionStorage.setItem('__e2e_document_reloads', String(previous + 1))
    })
  })
  await createRecipe(page, 'E2E deferred update', 30)
  await page.getByRole('button', { name: 'Старт' }).click()

  await switchToUpdatedWorker(page, request)
  const updateStatus = page.getByText('Обновление ожидает завершения заваривания')
  await expect(updateStatus).toBeVisible({ timeout: 15_000 })

  // The pending update notice must never cover the real navigation.
  const notice = page.locator('.pwa-update')
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' })
  const noticeBox = await notice.boundingBox()
  const navigationBox = await navigation.boundingBox()
  expect(noticeBox).not.toBeNull()
  expect(navigationBox).not.toBeNull()
  await expect(navigation).toBeInViewport({ ratio: 1 })
  expect(navigationBox!.y + navigationBox!.height).toBeLessThanOrEqual(noticeBox!.y)

  // The current document and the active timer remain interactive while the reload is deferred.
  await page.getByRole('button', { name: 'Пауза' }).click()
  await expect(updateStatus).toBeVisible()
  await expect(page.getByRole('button', { name: 'Сброс' })).toBeVisible()
  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page.getByRole('button', { name: 'Пауза' })).toBeVisible()

  // Resetting/discarding the active brew is a safe release point: it clears the draft without creating a journal entry.
  await page.getByRole('button', { name: 'Пауза' }).click()
  const recipeId = await page.evaluate(() => decodeURIComponent(location.hash.match(/^#\/brew\/([^/]+)$/)?.[1] ?? ''))
  await expect(page.getByRole('button', { name: /Закончить и записать в журнал/ })).toBeVisible()
  const resetButton = page.getByRole('button', { name: 'Сброс' })
  const reservedBottom = await page.locator('#root').evaluate(el => Number.parseFloat(getComputedStyle(el).paddingBottom))
  expect(reservedBottom).toBeGreaterThanOrEqual(280)
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const resetBox = await resetButton.boundingBox()
  const promptBox = await page.locator('.pwa-update').boundingBox()
  expect(resetBox).not.toBeNull()
  expect(promptBox).not.toBeNull()
  expect(resetBox!.y + resetBox!.height).toBeLessThanOrEqual(promptBox!.y)
  page.once('dialog', dialog => dialog.accept())
  await resetButton.click()

  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('__e2e_document_reloads'))).toBe('1')
  await expect(page.getByRole('button', { name: 'Старт' })).toBeVisible()
  await expect(page.getByText('Обновление ожидает завершения заваривания')).toHaveCount(0)
  expect(await page.evaluate(id => localStorage.getItem('brewmate.active-brew.v1:' + encodeURIComponent(id)), recipeId)).toBeNull()
  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
  expect(logs).toHaveLength(0)
})

test('mobile viewport keeps timer controls and the deferred-update status visible', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await createRecipe(page, 'E2E mobile', 30)
  await page.getByRole('button', { name: 'Старт' }).click()

  await switchToUpdatedWorker(page, request)
  await expect(page.getByText('Обновление ожидает завершения заваривания')).toBeVisible({ timeout: 15_000 })

  await page.getByRole('button', { name: 'Пауза' }).click()
  await expect(page.getByRole('button', { name: /Закончить и записать в журнал/ })).toBeVisible()
  const resetButton = page.getByRole('button', { name: 'Сброс' })
  const reservedBottom = await page.locator('#root').evaluate(el => Number.parseFloat(getComputedStyle(el).paddingBottom))
  expect(reservedBottom).toBeGreaterThanOrEqual(280)
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))

  const resetBox = await resetButton.boundingBox()
  const finishButton = await page.getByRole('button', { name: /Закончить и записать в журнал/ }).boundingBox()
  const prompt = await page.locator('.pwa-update').boundingBox()
  expect(resetBox).not.toBeNull()
  expect(finishButton).not.toBeNull()
  expect(prompt).not.toBeNull()
  expect(resetBox!.x).toBeGreaterThanOrEqual(0)
  expect(resetBox!.x + resetBox!.width).toBeLessThanOrEqual(390)
  expect(resetBox!.y + resetBox!.height).toBeLessThanOrEqual(prompt!.y)
  expect(finishButton!.y + finishButton!.height).toBeLessThanOrEqual(prompt!.y)
  const tabs = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(tabs).toBeInViewport({ ratio: 1 })
  const tabsBox = await tabs.boundingBox()
  expect(tabsBox).not.toBeNull()
  expect(prompt!.y + prompt!.height).toBeLessThanOrEqual(tabsBox!.y)
  expect(prompt!.x).toBeGreaterThanOrEqual(0)
  expect(prompt!.x + prompt!.width).toBeLessThanOrEqual(390)
  expect(prompt!.y + prompt!.height).toBeLessThanOrEqual(844)
})

test('opening a saved profile trial offline focuses its visible heading without stealing edit focus', async ({ browser, baseURL }) => {
  const bean = { id: 'trial-bean', name: 'Эфиопия', roastDate: '2026-10-01', createdAt: 1 }
  const grinder = { id: 'comandante-c40' }
  const plan = { method: 'v60', doseG: 15, waterG: 240, tempC: 93, steps: [{ duration: 180, pourTo: 240 }] }
  const baseline = {
    ...plan, id: 'baseline', title: 'Исходная чашка', beanId: bean.id, beanRoastDate: bean.roastDate,
    grind: { grinder, size: 'medium' }, durationS: 180, startedAt: 1, createdAt: 1,
  }
  const trial = {
    ...baseline, id: 'trial/3', title: 'Проба сохранённого профиля', grind: { grinder, size: 'medium_coarse' },
    trial: { sourceLogId: baseline.id, variable: 'grind', baselineTaste: 'sour' },
  }
  const saved = {
    ...plan, id: 'saved-profile', grinderId: grinder.id, beanId: bean.id, roastDate: bean.roastDate,
    sourceLogId: trial.id, positiveTrials: 3, totalTrials: 3, savedAt: 1,
  }

  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
    for (const hasBaseline of [true, false]) {
      await test.step(`${viewport.width}×${viewport.height}, baseline ${hasBaseline ? 'present' : 'missing'}`, async () => {
        const context = await browser.newContext({ baseURL, viewport })
        try {
          const page = await context.newPage()
          await page.addInitScript(entries => {
            for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, JSON.stringify(value))
          }, {
            'brewmate.beans.v1': [bean],
            'brewmate.grinder.v1': { grinder, calibration: {} },
            'brewmate.logs.v1': hasBaseline ? [baseline, trial] : [trial],
            'brewmate.dial-in-profiles.v1': [saved],
          })
          await page.goto('/#/beans/trial-bean')
          await page.waitForFunction(() => !!navigator.serviceWorker.controller)
          await dismissOfflineReadyPrompt(page)
          await page.getByRole('button', { name: 'V60', exact: true }).click()
          await page.getByRole('button', { name: '15 г', exact: true }).click()

          await context.setOffline(true)
          expect(await page.evaluate(() => navigator.onLine)).toBe(false)
          const link = page.getByRole('link', { name: 'Открыть пробу в журнале' })
          await link.evaluate(element => element.scrollIntoView({ block: 'center' }))
          expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
          await page.getByRole('button', { name: 'Использовать этот профиль для рецепта' }).focus()
          await page.keyboard.press('Tab')
          await expect(link).toBeFocused()
          await page.keyboard.press('Enter')

          await expect(page).toHaveURL(/#\/journal\/trial%2F3$/)
          const heading = page.getByRole('heading', { name: trial.title, exact: true })
          await expect.soft(heading).toBeInViewport({ ratio: 1, timeout: 1000 })
          await expect.soft(heading).toBeFocused({ timeout: 1000 })
          await expect(page.getByText(hasBaseline
            ? `Исходная чашка: ${baseline.title}.`
            : 'Исходная чашка: запись недоступна.', { exact: false })).toBeVisible()

          const notes = page.getByLabel('Заметка о вкусе или следующей пробе', { exact: true })
          await notes.fill('Заметка')
          await expect(notes).toBeFocused()
          await page.keyboard.type(' о пробе')
          await expect(notes).toHaveValue('Заметка о пробе')
          await expect(notes).toBeFocused()

          // Returning to the bean leaves the previous route's history intact.
          // Re-open by the actual keyboard-operable link after returning.
          await page.goBack()
          await expect(page).toHaveURL(/#\/beans\/trial-bean$/)
          await expect(link).toBeVisible()
          await link.focus()
          await expect(link).toBeFocused()
          await page.keyboard.press('Enter')
          await expect(page).toHaveURL(/#\/journal\/trial%2F3$/)
          await expect(heading).toBeInViewport({ ratio: 1 })
          await expect(heading).toBeFocused()
          await expect(notes).toHaveValue('Заметка о пробе')
        } finally {
          await context.close()
        }
      })
    }
  }
})


test.describe('Companion water context (#67)', () => {
  // Routing must see every request, not allow a service worker to bypass the fixture.
  test.use({ serviceWorkers: 'block' })

  test('water context follows the saved recipe and historical cup into real chat requests', async ({ context, page, baseURL }) => {
    const localOrigin = new URL(baseURL!).origin
    const requests: { task?: string; message?: string; context?: string; history?: unknown }[] = []
    const external: string[] = []
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== localOrigin) {
        external.push(url.origin)
        return route.abort()
      }
      if (url.pathname === '/api/vision') {
        expect(route.request().method()).toBe('POST')
        requests.push(route.request().postDataJSON())
        return route.fulfill({ json: { result: { reply: 'Synthetic QA reply' } } })
      }
      return route.continue()
    })

    // Actual UI creates the bean, recipe and journal entry. Only the equipment
    // is a fixture; no real user data, AI keys or provider responses are used.
    await page.addInitScript(() => {
      if (localStorage.getItem('__water_context_equipment')) return
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
        grinder: { id: 'comandante-c40', label: 'Comandante C40' }, calibration: {},
      }))
      localStorage.setItem('__water_context_equipment', 'yes')
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const companion = page.locator('.companion-panel')
    const visibleContext = companion.locator('.companion-context')
    const open = async () => {
      await page.getByRole('button', { name: 'Открыть компаньона' }).click()
      await expect(companion).toBeVisible()
    }
    const close = async () => {
      await companion.getByRole('button', { name: 'Закрыть', exact: true }).click()
      await expect(companion).toHaveCount(0)
    }
    const ask = async (question: string, category: RegExp, label: string) => {
      await open()
      await expect(visibleContext).toContainText(category)
      await expect(visibleContext).toContainText('не измерение')
      await expect(visibleContext).toContainText('не определяет GH/жёсткость или KH/щёлочность')
      const count = requests.length
      const questionField = companion.getByRole('textbox', { name: 'Вопрос компаньону' })
      await questionField.fill(question)
      await questionField.press('Enter')
      await expect.poll(() => requests.length).toBe(count + 1)
      const sent = requests[count]
      expect(sent.task).toBe('chat')
      expect(sent.message).toBe(question)
      expect(sent.context).toMatch(category)
      expect(sent.context).toContain(label)
      expect(sent.context).toContain('не измерение')
      expect(sent.context).toContain('не определяет GH/жёсткость или KH/щёлочность')
      expect(sent.context).not.toContain('Высокий TDS')
      expect(Object.keys(sent).sort()).toEqual(['context', 'history', 'message', 'task'])
      await expect(companion.getByText('Synthetic QA reply', { exact: true })).toHaveCount(count + 1)
      await close()
    }

    await page.goto('/#/beans')
    await page.getByRole('button', { name: 'Добавить зерно' }).click()
    await page.getByRole('button', { name: 'Ввести вручную' }).click()
    await page.getByLabel('Название зерна').fill('QA water context bean')
    await page.getByRole('button', { name: 'Подтвердить зерно' }).click()
    await page.getByRole('button', { name: 'Все настройки зерна' }).click()
    for (const chip of [
      page.getByRole('button', { name: 'V60', exact: true }),
      page.getByRole('button', { name: '15 г', exact: true }),
      page.getByRole('button', { name: /Низкий TDS/ }),
    ]) {
      if (!(await chip.getAttribute('class'))?.split(' ').includes('on')) await chip.click()
      await expect(chip).toHaveClass(/\bon\b/)
    }
    expect(requests).toHaveLength(0)
    await open()
    await expect(visibleContext).toContainText('QA water context bean')
    await expect(visibleContext).toContainText('Низкий TDS')
    await close()

    const recipesBefore = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
    await page.getByRole('button', { name: 'Создать рецепт' }).click()
    await expect(page).toHaveURL(/#\/brew\/new$/)
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(recipesBefore)
    await open()
    await expect(visibleContext).toContainText('Исходный несохранённый план')
    await close()
    await page.getByRole('button', { name: '← Назад', exact: true }).click()
    await expect(page).toHaveURL(/#\/beans\/[^/]+$/)
    await open()
    await expect(visibleContext).not.toContainText('Исходный несохранённый план')
    await close()
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(recipesBefore)
    await page.getByRole('button', { name: 'Создать рецепт' }).click()
    await expect(page).toHaveURL(/#\/brew\/new$/)
    await ask('QA edit context', /Выбранная категория TDS: Низкий TDS/, 'Активный рецепт (план)')
    await page.getByPlaceholder('V60 15 г').fill('QA water context cup')
    const durations = page.getByLabel(/^Шаг \d+: секунды$/)
    const stepCount = await durations.count()
    expect(stepCount).toBeGreaterThan(0)
    for (let i = 0; i < stepCount; i++) await durations.nth(i).fill('1')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await page.getByText('QA water context cup', { exact: true }).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    const recipeId = await page.evaluate(() => decodeURIComponent(location.hash.split('/')[2]))
    await ask('QA timer context', /Выбранная категория TDS: Низкий TDS/, 'QA water context cup')
    const start = page.getByRole('button', { name: 'Старт', exact: true })
    await expect(start).toBeEnabled()
    await start.click()
    const save = page.getByRole('button', { name: /Записать в журнал/ })
    await expect(save).toBeVisible({ timeout: 12_000 })
    await save.click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const journalUrl = page.url()
    const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ title: 'QA water context cup', waterTdsBand: 'low' })
    expect(Object.hasOwn(logs[0], 'finalG')).toBe(false)
    expect(Object.hasOwn(logs[0], 'curve')).toBe(false)
    await ask('QA journal context', /Сохранённая категория TDS: Низкий TDS/, 'Запись BrewLog: QA water context cup')

    // A later recipe edit must not retroactively alter the historical cup.
    // Hash navigation keeps the same document, so the chat history is retained.
    await page.evaluate(id => { location.hash = '#/brew/' + encodeURIComponent(id) + '/edit' }, recipeId)
    await expect(page).toHaveURL(/#\/brew\/[^/]+\/edit$/)
    await page.getByRole('button', { name: 'Высокий TDS', exact: true }).click()
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes.find((recipe: { id: string }) => recipe.id === recipeId)?.waterTdsBand).toBe('high')
    await page.evaluate(hash => { location.hash = hash }, new URL(journalUrl).hash)
    await expect(page).toHaveURL(journalUrl)
    await ask('QA historical context after recipe edit', /Сохранённая категория TDS: Низкий TDS/, 'QA water context cup')
    expect(requests).toHaveLength(4)
    expect(external).toEqual([])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))).toEqual(logs)
  })

  test('stale transient seed loses context and cannot send stale plan', async ({ context, page, baseURL }) => {
    const localOrigin = new URL(baseURL!).origin
    let requests = 0
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== localOrigin) return route.abort()
      if (url.pathname === '/api/vision') {
        requests++
        return route.fulfill({ json: { result: { reply: 'Synthetic QA reply' } } })
      }
      return route.continue()
    })
    await page.setViewportSize({ width: 390, height: 844 })
    const bean = { id: 'seed-context', name: 'Synthetic seed', createdAt: 1 }
    await page.addInitScript(bean => {
      if (!localStorage.getItem('brewmate.beans.v1')) localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    }, bean)
    await page.goto('/#/beans/seed-context')
    for (const name of ['V60', '15 г']) {
      const choice = page.getByRole('button', { name, exact: true })
      if (await choice.getAttribute('aria-pressed') !== 'true') await choice.click()
    }
    await page.getByRole('button', { name: /Низкий TDS/ }).click()
    const before = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
    await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
    await expect(page).toHaveURL(/#\/brew\/new$/)
    await page.getByRole('button', { name: 'Открыть компаньона' }).click()
    const companion = page.locator('.companion-panel')
    await expect(companion.locator('.companion-context')).toContainText('Исходный несохранённый план')
    const other = await context.newPage()
    await other.goto('/#/recipes')
    await other.evaluate(bean => localStorage.setItem('brewmate.beans.v1', JSON.stringify([{ ...bean, createdAt: 2 }])), bean)
    await expect(companion.locator('.companion-context')).toHaveCount(0)
    const field = companion.getByRole('textbox', { name: 'Вопрос компаньону' })
    await field.fill('QA stale seed')
    await field.press('Enter')
    await expect(companion.getByText(/Исходный план изменился/)).toBeVisible()
    expect(requests).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(before)
    await companion.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await page.getByRole('button', { name: '← Назад', exact: true }).click()
    await expect(page).toHaveURL(/#\/beans\/seed-context$/)
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(before)
  })
})

const recipe137Key = 'brewmate.recipes.v1'
const recipe137Common = {
  method: 'v60', doseG: 15, waterG: 250, tempC: 92,
  steps: [{ duration: 30, pourTo: 250 }], createdAt: 1, updatedAt: 2,
}
const recipe137A = {
  ...recipe137Common, id: 'qa-137-a', title: 'QA 137 recipe A',
  grind: { setting: '22', future: { samples: [1, 2] }, grinder: { id: 'custom', future: { value: 'A' } } },
}
const recipe137B = {
  ...recipe137Common, id: 'qa-137-b', title: 'QA 137 recipe B',
  grind: { setting: '30', future: { value: 'B' }, grinder: { id: 'custom', future: { value: 'B' } } },
}

async function openRecipe137List(page: import('@playwright/test').Page) {
  await page.addInitScript(({ key, records }) => {
    // Seed only once. A reload must read the actual previous write.
    if (sessionStorage.getItem('qa-137-seeded')) return
    localStorage.setItem(key, JSON.stringify(records))
    sessionStorage.setItem('qa-137-seeded', '1')
  }, { key: recipe137Key, records: [recipe137A, recipe137B] })
  await page.goto('/#/recipes')
  await dismissOfflineReadyPrompt(page)
  await expect(page.getByText(recipe137A.title, { exact: true })).toBeVisible()
  await expect(page.getByText(recipe137B.title, { exact: true })).toBeVisible()
}

test('recipe #137: favoriting B preserves raw nested grind on A and B across reload; deleting A stays deleted', async ({ page }) => {
  await openRecipe137List(page)
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), recipe137Key)
  const favorite = page.locator('.card').filter({ hasText: recipe137B.title }).getByRole('button', { name: 'В избранное' })
  expect(await read()).toEqual([recipe137A, recipe137B])
  await favorite.click()
  await expect(page.locator('.card').filter({ hasText: recipe137B.title }).getByRole('button', { name: 'Убрать из избранного' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(read).toEqual([recipe137A, { ...recipe137B, favorite: true, updatedAt: expect.any(Number) }])
  const saved = await read()
  await page.reload()
  await dismissOfflineReadyPrompt(page)
  await expect(page.getByText(recipe137A.title, { exact: true })).toBeVisible()
  await expect(page.locator('.card').filter({ hasText: recipe137B.title }).getByRole('button', { name: 'Убрать из избранного' })).toHaveAttribute('aria-pressed', 'true')
  expect(await read()).toEqual(saved)

  await page.goto('/#/brew/qa-137-a/edit')
  await page.getByRole('button', { name: 'Удалить рецепт' }).click()
  await expect(page.getByText(recipe137A.title, { exact: true })).toHaveCount(0)
  await expect.poll(read).toEqual([saved[1]])
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.deleted.v1') ?? '{}')['qa-137-a'] ?? 0)).toBeGreaterThan(0)
  await page.locator('.card').filter({ hasText: recipe137B.title }).getByRole('button', { name: 'Убрать из избранного' }).click()
  await expect.poll(read).toEqual([{ ...recipe137B, favorite: false, updatedAt: expect.any(Number) }])
  await page.reload()
  await dismissOfflineReadyPrompt(page)
  await expect(page.getByText(recipe137B.title, { exact: true })).toBeVisible()
  await expect(page.getByText(recipe137A.title, { exact: true })).toHaveCount(0)
  expect(await read()).toEqual([{ ...recipe137B, favorite: false, updatedAt: expect.any(Number) }])
})

test('recipe #137: reject stale App snapshot when newer raw grind is written before favorite', async ({ page }) => {
  await openRecipe137List(page)
  const newer = JSON.stringify([{ ...recipe137A, grind: { ...recipe137A.grind, future: { samples: [99] } } }, recipe137B])
  await page.evaluate(({ key, newer }) => localStorage.setItem(key, newer), { key: recipe137Key, newer })
  const card = page.locator('.card').filter({ hasText: recipe137B.title })
  await card.getByRole('button', { name: 'В избранное' }).click()
  await expect(page.locator('.storageWarn')).toBeVisible()
  await expect(card.getByRole('button', { name: 'В избранное' })).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(key => localStorage.getItem(key), recipe137Key)).toBe(newer)
  await page.reload()
  await dismissOfflineReadyPrompt(page)
  await expect(card.getByRole('button', { name: 'В избранное' })).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(key => localStorage.getItem(key), recipe137Key)).toBe(newer)
})

test('active brew advances between repeated clock rollbacks and survives an immediate pause (#234)', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-09T12:00:00Z') })
  await createRecipe(page, 'E2E clock rollback', 9)
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.runFor(5200)
  const timer = page.locator('.time')
  await expect(timer).toHaveText('0:05')
  const recipeId = await page.evaluate(() => {
    const match = location.hash.match(/^#\/brew\/([^/]+)$/)
    if (!match) throw new Error('Expected timer route with recipe id')
    return decodeURIComponent(match[1])
  })
  const readDraft = () => page.evaluate(id => {
    const raw = localStorage.getItem('brewmate.active-brew.v1:' + encodeURIComponent(id))
    if (raw === null) throw new Error('Expected active brew draft')
    return JSON.parse(raw) as { status: string; elapsed: number; savedAt: number; samples: unknown[] }
  }, recipeId)
  const wallBefore = await page.evaluate(() => Date.now())
  await page.clock.setSystemTime(wallBefore - 7000)
  expect(await page.evaluate(() => Date.now())).toBe(wallBefore - 7000)
  await page.clock.runFor(200)
  await expect(timer).toHaveText('0:05')
  const firstCheckpoint = await readDraft()
  expect(firstCheckpoint.elapsed).toBeCloseTo(5.4, 6)
  await page.clock.runFor(800)
  await expect(timer).toHaveText('0:06')
  expect(await readDraft(), 'ordinary subsecond ticks do not checkpoint').toEqual(firstCheckpoint)
  await page.clock.runFor(200)
  expect((await readDraft()).elapsed).toBeCloseTo(6.4, 6)

  await page.clock.runFor(400)
  const secondRollback = await page.evaluate(() => Date.now())
  await page.clock.setSystemTime(secondRollback - 300)
  await page.clock.runFor(200)
  const secondCheckpoint = await readDraft()
  expect(secondCheckpoint.savedAt).toBe(secondRollback - 100)
  expect(secondCheckpoint.elapsed).toBeCloseTo(7, 6)

  await page.clock.runFor(400)
  await expect(timer).toHaveText('0:07')
  expect(await readDraft()).toEqual(secondCheckpoint)
  await page.clock.setSystemTime((await page.evaluate(() => Date.now())) - 300)
  await page.getByRole('button', { name: 'Пауза', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeVisible()
  const paused = await readDraft()
  expect(paused.status).toBe('pause')
  expect(paused.elapsed).toBeCloseTo(7.4, 6)
  expect(paused.samples).toEqual([])
  await page.reload()
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeVisible()
  expect((await readDraft()).elapsed).toBe(paused.elapsed)
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.clock.runFor(1400)
  await expect(page.getByRole('button', { name: 'Пауза', exact: true })).toBeVisible()
  await expect.poll(() => page.locator('.bar > .fill').evaluate(el =>
    Number.parseFloat((el as HTMLElement).style.width) * 9 / 100)).toBeCloseTo(8.8, 4)
  await page.clock.runFor(200)
  await expect(timer).toHaveText('0:09')
  expect(await readDraft()).toMatchObject({ status: 'run', elapsed: 8.4, samples: [] })
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))).toHaveLength(0)

  // Reaching the final pour does not stop V60 or record a cup automatically.
  await page.clock.runFor(1000)
  await expect(timer).toHaveText('0:10')
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const [cup, ...duplicates] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
  expect(cup).toMatchObject({ durationS: 10, steps: [{ duration: 9, pourTo: 40 }] })
  expect(duplicates).toHaveLength(0)
})

test('active brew persists a small clock rollback before reload without pause (#234)', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-10T12:00:00Z') })
  await createRecipe(page, 'E2E small clock rollback', 100)
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  const hash = new URL(page.url()).hash
  const id = decodeURIComponent(hash.replace(/^#\/brew\//, ''))
  expect(hash).toMatch(/^#\/brew\/[^/]+$/)
  const key = 'brewmate.active-brew.v1:' + encodeURIComponent(id)
  const readDraft = async () => {
    const raw = await page.evaluate(key => localStorage.getItem(key), key)
    if (raw === null) throw new Error('Expected persisted active brew draft')
    return { raw, ...JSON.parse(raw) as { status: string; elapsed: number; savedAt: number } }
  }
  // No scale: a 100 s recipe makes the fractional progress width equal the elapsed seconds.
  const progress = () => page.locator('.bar > .fill').evaluate(el =>
    Number.parseFloat((el as HTMLElement).style.width))

  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.runFor(5000)
  const lastWritten = await readDraft()
  expect(lastWritten.status).toBe('run')
  expect(lastWritten.elapsed).toBeCloseTo(5, 6)
  await page.clock.runFor(600)
  await expect.poll(progress).toBeCloseTo(5.6, 6)
  const lastObservedElapsed = await progress()
  const lastObservedWall = await page.evaluate(() => Date.now())
  expect((await readDraft()).raw).toBe(lastWritten.raw)

  await page.clock.setSystemTime(lastObservedWall - 500)
  await page.clock.runFor(199)
  expect((await readDraft()).raw).toBe(lastWritten.raw)
  await page.clock.runFor(1)
  const counted = lastObservedElapsed + 0.2
  const detectionWall = await page.evaluate(() => Date.now())
  expect(detectionWall).toBe(lastObservedWall - 300)
  expect(lastWritten.savedAt).toBeLessThan(detectionWall)
  expect(detectionWall).toBeLessThan(lastObservedWall)
  const afterTick = await readDraft()
  console.log('QA234_ROLLBACK_TICK', JSON.stringify({
    lastObservedWall, lastObservedElapsed, detectionWall, lastWritten: lastWritten.raw, afterTick: afterTick.raw,
  }))
  expect.soft(afterTick.savedAt, 'persist on the detecting tick, before any restore').toBe(detectionWall)
  expect.soft(afterTick.elapsed, 'persist monotonic progress').toBeCloseTo(counted, 6)
  expect(afterTick.status).toBe('run')

  await page.reload()
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Date.now()), 'no downstream wall time to fill a persistence gap').toBe(detectionWall)
  const restored = await readDraft()
  console.log('QA234_ROLLBACK_RESTORED', restored.raw)
  expect(restored.status).toBe('pause')
  expect.soft(restored.elapsed, 'restore must not regress').toBeCloseTo(counted, 6)
  expect.soft(await progress()).toBeCloseTo(counted, 6)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))).toHaveLength(0)
})

test('live BMUX theme and all real destinations remain usable at mobile and desktop widths', async ({ page }) => {
  await page.goto('/#/')
  await dismissOfflineReadyPrompt(page)
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(page.locator('html')).toHaveAttribute('data-bmux', '')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(20, 27, 23)')
  await expect(nav).toHaveCSS('background-color', 'rgb(32, 43, 35)')
  const destinations = [
    { name: 'Сегодня', hash: '#/' },
    { name: 'Журнал', hash: '#/journal' },
    { name: 'Лаборатория', hash: '#/lab' },
  ]
  const labDestinations = [
    { name: 'Зерно', hash: '#/beans' },
    { name: 'Каппинг', hash: '#/cupping' },
    { name: 'Моя кофемолка', hash: '#/grinder' },
    { name: 'Анализ помола', hash: '#/grind' },
    { name: 'Настройки', hash: '#/settings' },
  ]
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    for (const destination of destinations) {
      const button = nav.getByRole('button', { name: destination.name, exact: true })
      await expect(button).toBeInViewport({ ratio: 1 })
      await button.click()
      await expect.poll(() => new URL(page.url()).hash).toBe(destination.hash)
      await expect(button).toHaveAttribute('aria-current', 'page')
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1)
      await expect(button).toHaveCSS('background-color', 'rgb(38, 56, 45)')
      await expect(nav.getByRole('button', { name: 'Рецепты', exact: true })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      const bounds = await button.boundingBox()
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    for (const destination of labDestinations) {
      await nav.getByRole('button', { name: 'Лаборатория', exact: true }).click()
      const button = page.getByRole('main').getByRole('button', { name: destination.name, exact: true })
      await expect(button).toBeVisible()
      await button.click()
      await expect.poll(() => new URL(page.url()).hash).toBe(destination.hash)
      await expect(nav.getByRole('button', { name: 'Лаборатория', exact: true })).toHaveAttribute('aria-current', 'page')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    // AI settings now have a single home: Settings. Keep the same destination
    // coverage and route position as the original cross-width lifecycle.
    await page.getByRole('main').getByRole('button', { name: 'Распознавание этикеток и AI' }).click()
    await expect(page).toHaveURL(/#\/ai$/)
    await expect(nav.getByRole('button', { name: 'Лаборатория', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const recipes = nav.getByRole('button', { name: 'Рецепты', exact: true })
    await expect(recipes).toBeInViewport({ ratio: 1 })
    expect((await recipes.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await recipes.click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await expect(recipes).toHaveAttribute('aria-current', 'page')
    await expect(recipes).toHaveCSS('background-color', 'rgb(38, 56, 45)')
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.getByRole('button', { name: 'Начать с V60' }).click()
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByRole('heading', { name: 'Новый рецепт', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Зерно', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
})

test('live shell exposes Today, Journal, Lab and a single recipe library', async ({ page }) => {
  await page.goto('/#/')
  await dismissOfflineReadyPrompt(page)
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await expect(nav.getByRole('button')).toHaveCount(4)
  const brew = nav.getByRole('button', { name: 'Рецепты', exact: true })
  await expect(brew).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Сегодня', exact: true })).toHaveAttribute('aria-current', 'page')
  await nav.getByRole('button', { name: 'Лаборатория', exact: true }).click()
  await expect(page).toHaveURL(/#\/lab$/)
  await expect(page.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
  await expect(page.getByRole('main').getByRole('button', { name: 'Зерно', exact: true })).toBeVisible()
  await brew.click()
  await expect(page).toHaveURL(/#\/recipes$/)
  await page.getByRole('button', { name: 'Начать с V60' }).click()
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByRole('heading', { name: 'Новый рецепт', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Зерно', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
})

test('live shell returns to the original paused brew without creating a recipe or cup', async ({ page }) => {
  await createRecipe(page, 'Shell paused brew', 30)
  await page.getByRole('button', { name: 'Старт' }).click()
  await page.getByRole('button', { name: 'Пауза' }).click()
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await nav.getByRole('button', { name: 'Лаборатория', exact: true }).click()
  await expect(page).toHaveURL(/#\/lab$/)
  await nav.getByRole('button', { name: 'Сегодня', exact: true }).click()
  const active = page.getByRole('button', { name: 'Продолжить · Shell paused brew', exact: true })
  await expect(active).toBeVisible()
  await active.click()
  await expect(page.getByRole('button', { name: 'Продолжить' })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toHaveLength(1)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))).toHaveLength(0)
})

test('first brew is an explicit editable example; cancel writes nothing; offline save creates one recipe', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/#/recipes')
  await dismissOfflineReadyPrompt(page)
  const snapshot = () => page.evaluate(() => [localStorage.getItem('brewmate.recipes.v1'), localStorage.getItem('brewmate.deleted.v1')])
  const before = await snapshot()
  const card = page.getByRole('region', { name: 'Начни с первой чашки' })
  await expect(card).toBeVisible()
  const start = card.getByRole('button', { name: 'Начать с V60' })
  await start.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByRole('heading', { name: 'Новый рецепт', exact: true })).toBeVisible()
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Стартовый V60 · 15 г')
  await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('15')
  await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('250')
  await expect(page.getByLabel('Температура, °C', { exact: true })).toHaveValue('93')
  await expect(page.getByRole('button', { name: 'Удалить рецепт' })).toHaveCount(0)
  for (const [i, seconds, grams] of [[1,45,45],[2,45,150],[3,90,250]]) {
    await expect(page.getByLabel('Шаг ' + i + ': секунды')).toHaveValue(String(seconds))
    await expect(page.getByLabel('Шаг ' + i + ': вес, г')).toHaveValue(String(grams))
  }
  expect(await snapshot()).toEqual(before)
  await page.getByLabel('Название', { exact: true }).fill('Несохранённый черновик')
  const back = page.getByRole('button', { name: /Назад/ })
  const confirmations: string[] = []
  page.once('dialog', async dialog => { confirmations.push(dialog.message()); await dialog.dismiss() })
  await back.click()
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Несохранённый черновик')
  expect(confirmations).toEqual(['Есть несохранённые изменения рецепта. Выйти без сохранения?'])
  expect(await snapshot()).toEqual(before)
  page.once('dialog', async dialog => { confirmations.push(dialog.message()); await dialog.accept() })
  await back.click()
  await expect(card).toBeVisible()
  expect(confirmations).toHaveLength(2)
  expect(await snapshot()).toEqual(before)
  await card.getByRole('button', { name: 'Создать свой рецепт' }).click()
  await expect(page).toHaveURL(/#\/brew\/new$/)
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: /Назад/ }).click()
  await expect(card).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await context.setOffline(true)
  await start.click()
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Стартовый V60 · 15 г')
  await page.getByLabel('Название', { exact: true }).fill('Моя первая чашка')
  await dismissOfflineReadyPrompt(page)
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  await save.scrollIntoViewIfNeeded()
  await save.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
  await expect(page).toHaveURL(/#\/recipes$/)
  await expect(page.getByText('Моя первая чашка', { exact: true })).toBeVisible()
  await expect(card).toHaveCount(0)
  const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  expect(recipes).toHaveLength(1)
  expect(recipes[0]).toMatchObject({ title: 'Моя первая чашка', method: 'v60', doseG: 15, waterG: 250, tempC: 93 })
  expect(recipes[0].id).toBeTruthy()
  expect(recipes[0].steps.map((s: {duration: number; pourTo: number}) => [s.duration,s.pourTo])).toEqual([[45,45],[45,150],[90,250]])
  for (const field of ['beanId','waterTdsBand','rating','finalG','curve','tds']) expect(recipes[0]).not.toHaveProperty(field)
  await page.reload()
  await expect(page.getByText('Моя первая чашка', { exact: true })).toBeVisible()
  await dismissOfflineReadyPrompt(page)
  await page.getByText('Моя первая чашка', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Старт' })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))).toHaveLength(0)
  await context.setOffline(false)
})

test('first brew refuses failed writes and preserves existing opaque recipe on retry', async ({ page }) => {
  const existing = { id: 'first-brew', title: 'Existing opaque recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{duration: 45, pourTo: 250}], createdAt: 1, updatedAt: 1, futureField: { keep: true } }
  await page.goto('/#/recipes')
  await page.evaluate(record => localStorage.setItem('brewmate.recipes.v1', JSON.stringify([record])), existing)
  await page.reload()
  await dismissOfflineReadyPrompt(page)
  await expect(page.getByRole('region', { name: 'Начни с первой чашки' })).toHaveCount(0)
  await page.getByText(existing.title, { exact: true }).click()
  await expect(page).toHaveURL(/#\/brew\/first-brew$/)
  await page.goto('/#/first-brew')
  await expect(page.getByRole('heading', { name: 'Новый рецепт', exact: true })).toBeVisible()
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function(key, value) {
      if (key === 'brewmate.recipes.v1') throw new DOMException('Synthetic write failure', 'QuotaExceededError')
      return original.call(this,key,value)
    }
    Object.assign(window, { restoreRecipeWriter: () => { Storage.prototype.setItem = original } })
  })
  await dismissOfflineReadyPrompt(page)
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  await save.click()
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByRole('alert').filter({ hasText: 'Не удалось сохранить данные' })).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'Не удалось сохранить рецепт. Проверьте хранилище; правки остались в форме' })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([existing])
  await page.evaluate(() => (window as unknown as {restoreRecipeWriter: () => void}).restoreRecipeWriter())
  await save.click()
  await expect(page).toHaveURL(/#\/recipes$/)
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  expect(after).toHaveLength(2)
  expect(after.find((r: {id: string}) => r.id === existing.id)).toEqual(existing)
  expect(after.find((r: {id: string}) => r.id !== existing.id)?.title).toBe('Стартовый V60 · 15 г')
})

const libraryReadCases = [
  { label: 'missing key', seed: null, denyRead: false, empty: true },
  { label: 'verified empty array', seed: '[ \n ]', denyRead: false, empty: true },
  { label: 'read denied', seed: '[{"id":"keep","title":"Existing recipe"}]', denyRead: true, empty: false },
  { label: 'malformed JSON', seed: '{malformed', denyRead: false, empty: false },
  { label: 'non-array JSON', seed: '{"unknown":"keep"}', denyRead: false, empty: false },
  { label: 'unreadable rows', seed: '[{"title":"keep","opaque":42}]', denyRead: false, empty: false },
] as const

for (const state of libraryReadCases) {
  test('first brew distinguishes ' + state.label + ' from an empty recipe library', async ({ page }) => {
    await page.addInitScript(({ seed, denyRead }) => {
      const key = 'brewmate.recipes.v1'
      const read = Storage.prototype.getItem
      if (seed !== null) localStorage.setItem(key, seed)
      Object.assign(window, { readRawRecipeLibrary: () => read.call(localStorage, key) })
      if (denyRead) Storage.prototype.getItem = function (name) {
        if (name === key) throw new DOMException('Synthetic refused recipe read', 'SecurityError')
        return read.call(this, name)
      }
    }, state)
    await page.goto('/#/recipes')
    await dismissOfflineReadyPrompt(page)
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    const card = page.getByRole('region', { name: 'Начни с первой чашки' })
    const unavailable = page.getByRole('status').filter({ hasText: 'Не удалось прочитать список рецептов' })
    if (state.empty) {
      await expect(card).toBeVisible()
      await expect(unavailable).toHaveCount(0)
    } else {
      expect(await card.count()).toBe(0)
      await expect(unavailable).toBeVisible()
      await expect(page.getByText('Рецептов: 0', { exact: false })).toHaveCount(0)
      await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Сегодня' }).click()
      await expect(page.getByRole('button', { name: 'Настройки', exact: true })).toBeVisible()
    }
    const raw = await page.evaluate(() => (window as unknown as {readRawRecipeLibrary: () => string | null}).readRawRecipeLibrary())
    expect(raw).toBe(state.seed)
  })
}

test.describe('V60 timing boundaries', () => {
  const recipe = {
    id: 'v60-boundaries', title: 'V60: границы шагов', method: 'v60', doseG: 15, waterG: 250, tempC: 93, createdAt: 1,
    steps: [
      { duration: 45, pourTo: 45, note: 'Предсмачивание' },
      { duration: 45, pourTo: 150, note: 'Второе вливание' },
      { duration: 90, pourTo: 250, note: 'Третье вливание' },
    ],
  }

  async function openTimer(page: import('@playwright/test').Page) {
    await page.clock.install({ time: new Date('2026-12-19T12:00:00Z') })
    await page.addInitScript(fixture => {
      const key = 'brewmate.recipes.v1'
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify([fixture]))
    }, recipe)
    await page.goto('/#/brew/' + recipe.id)
    await dismissOfflineReadyPrompt(page)
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Пауза', exact: true })).toBeVisible()
    return page.getByRole('region', { name: 'План рецепта' }).locator('[aria-current="step"]')
  }

  test('V60 timing boundaries follow elapsed time without adding seconds, including pause and reload', async ({ page }) => {
    const active = await openTimer(page)
    await page.clock.runFor(44_800)
    await expect(active).toContainText('Предсмачивание')
    await page.clock.runFor(200)
    await expect(active).toContainText('Второе вливание')

    await page.clock.runFor(44_800)
    await expect(active).toContainText('Второе вливание')
    await page.getByRole('button', { name: 'Пауза', exact: true }).click()
    await page.clock.fastForward(10_000)
    await page.reload()
    await expect(active).toContainText('Второе вливание')
    await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
    await page.clock.runFor(200)
    await expect(active).toContainText('Третье вливание')

    await page.clock.runFor(89_800)
    await expect(active).toContainText('Третье вливание')
    await page.clock.runFor(200)
    await expect(active).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Записать в журнал/ })).toBeVisible()
  })

  test('V60 timing boundaries catch up after browser callbacks are suspended', async ({ page }) => {
    const active = await openTimer(page)
    await expect(active).toContainText('Предсмачивание')
    // Advance the clock but dispatch at most one tick, as on waking a suspended tab.
    await page.clock.fastForward(90_200)
    await expect(active).toContainText('Третье вливание')
    await page.clock.fastForward(90_000)
    await expect(active).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Записать в журнал/ })).toBeVisible()
  })
})

test.describe('V60 actual brew duration and recovery', () => {
  const recipe = { id: 'v60-fact-e2e', title: 'V60: фактическое время', method: 'v60', doseG: 15,
    waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }], createdAt: 1 }
  const route = '/#/brew/' + recipe.id
  const draftKey = 'brewmate.active-brew.v1:' + recipe.id
  const logsKey = 'brewmate.logs.v1'
  const save = (page: import('@playwright/test').Page) => page.getByRole('button', { name: '📓 Записать в журнал', exact: true })
  const read = <T>(page: import('@playwright/test').Page, key: string) =>
    page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null') as T, key)
  const open = async (page: import('@playwright/test').Page) => {
    await page.setViewportSize({ width: 320, height: 740 })
    await page.addInitScript(({ recipe, draftKey, logsKey }) => {
      if (!localStorage.getItem('brewmate.recipes.v1')) {
        localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
      }
      const set = Storage.prototype.setItem
      const remove = Storage.prototype.removeItem
      Storage.prototype.setItem = function (key, value) {
        if ((key === logsKey && sessionStorage.getItem('deny-v60-log')) ||
            (key === draftKey && sessionStorage.getItem('deny-v60-draft'))) throw new Error('test write refused')
        set.call(this, key, value)
      }
      Storage.prototype.removeItem = function (key) {
        if (key === draftKey && sessionStorage.getItem('deny-v60-cleanup')) throw new Error('test removal refused')
        remove.call(this, key)
      }
    }, { recipe, draftKey, logsKey })
    await page.clock.install()
    await page.goto(route)
    await dismissOfflineReadyPrompt(page)
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
  }

  for (const overrun of [false, true]) {
    test(`one press records ${overrun ? '5:00 after reload' : '3:00 at the plan end'}`, async ({ page }) => {
      await open(page)
      await page.clock.fastForward(overrun ? 240_000 : 180_000)
      await expect(page.getByText('План закончился. Таймер продолжает идти.')).toBeVisible()
      if (overrun) {
        await page.reload()
        await dismissOfflineReadyPrompt(page)
        await expect(page.getByRole('timer')).toHaveText('4:00', { timeout: 5000 })
        await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
        await page.clock.fastForward(60_000)
      }
      const expected = overrun ? 300 : 180
      await save(page).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      const logs = await read<{ durationS: number; steps: typeof recipe.steps }[]>(page, logsKey)
      expect(logs).toHaveLength(1)
      expect(logs[0].durationS).toBeGreaterThanOrEqual(expected)
      expect(logs[0].durationS).toBeLessThan(expected + 3)
      expect(logs[0].steps).toEqual(recipe.steps)
      expect(await read(page, 'brewmate.recipes.v1')).toEqual([recipe])
      expect(await read(page, draftKey)).toBeNull()
    })
  }

  test('refused draft or journal write does not lose the stopped time on retry', async ({ page }) => {
    await open(page)
    await page.clock.fastForward(240_000)
    await page.evaluate(() => sessionStorage.setItem('deny-v60-draft', 'yes'))
    await save(page).click()
    await expect(page.getByText(/Не удалось зафиксировать время/)).toBeVisible()
    expect(await read(page, logsKey)).toBeNull()
    await page.evaluate(() => {
      sessionStorage.removeItem('deny-v60-draft')
      sessionStorage.setItem('deny-v60-log', 'yes')
    })
    await save(page).click()
    await expect(page.getByText(/Не удалось сохранить чашку в журнал/)).toBeVisible()
    expect(await read(page, logsKey)).toBeNull()
    const draft = await read<{ status: string; elapsed: number; entryId: string }>(page, draftKey)
    expect(draft).toMatchObject({ status: 'done', entryId: expect.any(String) })
    await page.clock.fastForward(60_000)
    await page.reload()
    await dismissOfflineReadyPrompt(page)
    await page.evaluate(() => sessionStorage.removeItem('deny-v60-log'))
    await save(page).click()
    await expect(page).toHaveURL(new RegExp('/journal/' + draft.entryId + '$'))
    expect(await read(page, logsKey)).toEqual([
      expect.objectContaining({ id: draft.entryId, durationS: Math.round(draft.elapsed), steps: recipe.steps }),
    ])
  })

  test('double press and cleanup failure reopen the same saved cup after reload', async ({ page }) => {
    await open(page)
    await page.clock.fastForward(240_000)
    await page.evaluate(() => sessionStorage.setItem('deny-v60-cleanup', 'yes'))
    await save(page).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const cupUrl = page.url()
    const draft = await read<{ elapsed: number; entryId: string }>(page, draftKey)
    const stored = await read(page, logsKey)
    expect(stored).toEqual([expect.objectContaining({ id: draft.entryId, durationS: Math.round(draft.elapsed) })])
    await page.goto(route)
    await page.reload()
    await dismissOfflineReadyPrompt(page)
    // The timer region also contains an always-mounted (usually empty) scale
    // status, so select the persisted-recovery status by its visible text.
    await expect(page.getByRole('region', { name: 'Таймер заваривания' }).getByRole('status')
      .filter({ hasText: 'Найдена запись с ID черновика. Перед удалением проверим, совпадают ли данные.' }))
      .toHaveText('Найдена запись с ID черновика. Перед удалением проверим, совпадают ли данные.')
    // The label alone is not evidence that the pending draft may be deleted.
    expect(await read(page, logsKey)).toEqual(stored)
    expect(await read(page, draftKey)).toEqual(draft)
    await page.evaluate(() => sessionStorage.removeItem('deny-v60-cleanup'))
    await page.getByRole('button', { name: 'Открыть чашку', exact: true }).click()
    await expect(page).toHaveURL(cupUrl)
    expect(await read(page, logsKey)).toEqual(stored)
    expect(await read(page, draftKey)).toBeNull()
  })
})
