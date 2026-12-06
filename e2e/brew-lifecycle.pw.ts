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
  await page.getByLabel('Шаг 1: секунды').fill(String(durationS))
  await page.getByLabel('Шаг 1: вес, г').fill('40')
  await dismissOfflineReadyPrompt(page)
  await page.getByRole('button', { name: 'Сохранить' }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page).toHaveURL(/#\/$/)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  expect(saved.filter((r: { title: string }) => r.title === title)).toHaveLength(1)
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

          const notes = page.getByPlaceholder('Кисло — помол мельче; горчит — вода холоднее…')
          await notes.fill('Заметка')
          await expect(notes).toBeFocused()
          await page.keyboard.type(' о пробе')
          await expect(notes).toHaveValue('Заметка о пробе')
          await expect(notes).toBeFocused()
        } finally {
          await context.close()
        }
      })
    }
  }
})
