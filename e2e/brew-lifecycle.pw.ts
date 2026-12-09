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

test('full improvement cycle creates and reuses a learned profile offline from four actual UI journal entries (#144)', async ({ context, page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  // Only equipment is a fixture. The bean, recipes, logs, sensory feedback
  // and learned profile must all be created through the actual UI.
  await page.addInitScript(() => {
    if (location.origin !== 'http://127.0.0.1:4173' || localStorage.getItem('__cycle_equipment_seeded')) return
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: { id: 'comandante-c40' }, calibration: {} }))
    localStorage.setItem('__cycle_equipment_seeded', 'yes')
  })
  const beanName = 'E2E improvement bean'
  const baselineTitle = 'E2E baseline cup'
  const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]') as import('../src/types').BrewLog[])
  const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as import('../src/types').Recipe[])
  const profiles = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.dial-in-profiles.v1') ?? '[]') as import('../src/beans/dialInProfile').DialInProfile[])
  const routeId = () => page.evaluate(() => decodeURIComponent(location.hash.split('/').at(-1)!))
  const profileButton = page.getByRole('button', { name: 'Сохранить как профиль кофемолка × метод', exact: true })
  const chooseContext = async () => {
    for (const chip of [
      page.getByRole('button', { name: 'V60', exact: true }),
      page.getByRole('button', { name: '15 г', exact: true }),
      page.getByRole('button', { name: /Низкий TDS/ }),
    ]) {
      await expect(chip).toBeVisible()
      if (!(await chip.getAttribute('class'))?.split(' ').includes('on')) await chip.click()
      await expect(chip).toHaveClass(/\bon\b/)
    }
  }
  const openBean = async () => {
    await page.locator('nav.tabs').getByRole('button', { name: /Зерно/ }).click()
    await page.getByText(beanName, { exact: true }).click()
    await expect(page.getByRole('heading', { name: beanName, exact: true })).toBeVisible()
    await chooseContext()
  }
  const finishBrew = async (count: number) => {
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    const start = page.getByRole('button', { name: 'Старт', exact: true })
    await expect(start).toBeEnabled()
    await start.click()
    const save = page.getByRole('button', { name: /Записать в журнал/ })
    await expect(save).toBeVisible({ timeout: 12_000 })
    await save.click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const id = await routeId()
    const saved = await logs()
    expect(saved).toHaveLength(count)
    const entry = saved.find(log => log.id === id)
    expect(entry).toBeDefined()
    expect(entry!.durationS).toBeGreaterThan(0)
    expect(Object.hasOwn(entry!, 'finalG')).toBe(false)
    expect(Object.hasOwn(entry!, 'curve')).toBe(false)
    return entry!
  }
  const evaluateCup = async (id: string, rating: number, taste: 'sour' | 'balanced') => {
    const stars = page.getByRole('button', { name: 'Оценка: ' + rating + ' из 5', exact: true })
    const tasteChip = page.getByRole('button', { name: taste === 'sour' ? 'Кисло' : 'Баланс', exact: true })
    await stars.click()
    await expect(stars).toHaveAttribute('aria-pressed', 'true')
    await tasteChip.click()
    await expect(tasteChip).toHaveAttribute('aria-pressed', 'true')
    const entry = (await logs()).find(log => log.id === id)!
    expect(entry.rating).toBe(rating)
    expect(entry.taste).toBe(taste)
    expect(entry.provenance?.fields?.rating?.kind).toBe('user_reported')
    expect(entry.provenance?.fields?.taste?.kind).toBe('user_reported')
    return entry
  }

  await page.goto('/#/beans')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await dismissOfflineReadyPrompt(page)
  await context.setOffline(true)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  expect(await logs()).toEqual([])
  expect(await profiles()).toEqual([])

  await page.getByRole('button', { name: 'Добавить зерно' }).click()
  await page.getByPlaceholder('Эфиопия Иргачефф').fill(beanName)
  await page.locator('input[type=date]').fill('2026-10-01')
  await expect(page.getByRole('heading', { name: beanName, exact: true })).toBeVisible()
  const beanId = await routeId()
  await chooseContext()
  await page.getByRole('button', { name: 'Сделать рецепт → в таймер' }).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+\/edit$/)
  await page.getByPlaceholder('V60 15 г').fill(baselineTitle)
  // Shorten the timer only through the editor, before the baseline exists.
  // This is a synthetic workflow test, not a physical coffee experiment.
  const durations = page.getByLabel(/^Шаг \d+: секунды$/)
  const stepCount = await durations.count()
  expect(stepCount).toBeGreaterThan(0)
  for (let i = 0; i < stepCount; i++) await durations.nth(i).fill('1')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page).toHaveURL(/#\/$/)
  await page.getByText(baselineTitle, { exact: true }).click()
  const first = await finishBrew(1)
  const baseline = await evaluateCup(first.id, 3, 'sour')
  expect(baseline.beanId).toBe(beanId)
  expect(baseline.beanRoastDate).toBe('2026-10-01')
  expect(baseline.waterTdsBand).toBe('low')
  expect(baseline.grind?.grinder?.id).toBe('comandante-c40')
  expect(baseline.grind?.size).toBeDefined()

  let latest = baseline
  let firstTrial: import('../src/types').BrewLog | undefined
  for (let i = 1; i <= 3; i++) {
    await page.getByRole('button', {
      name: i === 1 ? 'Создать отдельный пробный рецепт' : 'Создать рецепт для повторной проверки', exact: true,
    }).click()
    const log = await finishBrew(i + 1)
    latest = await evaluateCup(log.id, 4, 'balanced')
    expect(latest.trial).toEqual({ sourceLogId: baseline.id, variable: 'grind', baselineTaste: 'sour' })
    expect(latest.id).not.toBe(baseline.id)
    expect(latest).toMatchObject({
      beanId, beanRoastDate: baseline.beanRoastDate, method: baseline.method,
      waterTdsBand: baseline.waterTdsBand, doseG: baseline.doseG,
      waterG: baseline.waterG, tempC: baseline.tempC, steps: baseline.steps,
    })
    expect(latest.grind?.grinder?.id).toBe(baseline.grind?.grinder?.id)
    expect(latest.grind?.size).not.toBe(baseline.grind?.size)
    if (!firstTrial) firstTrial = latest
    expect(latest.grind).toEqual(firstTrial.grind)
    await expect(page.getByRole('heading', { name: 'Контролируемая проба' })).toBeVisible()
    if (i < 3) {
      await expect(profileButton).toHaveCount(0)
      expect(await profiles()).toEqual([])
    }
  }
  const beforeProfile = await logs()
  expect(new Set(beforeProfile.map(log => log.id)).size).toBe(4)
  expect(beforeProfile.find(log => log.id === baseline.id)).toEqual(baseline)
  await expect(page.getByText('Уровень доказательности: повторяемый сигнал', { exact: true })).toBeVisible()
  await profileButton.click()
  await expect(page.getByRole('button', { name: 'Обновить сохранённый профиль' })).toBeVisible()
  const saved = await profiles()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ beanId, sourceLogId: latest.id, totalTrials: 3, positiveTrials: 3, waterTdsBand: 'low' })
  expect(await logs()).toEqual(beforeProfile)

  await openBean()
  await page.reload()
  await expect(page.getByRole('heading', { name: beanName, exact: true })).toBeVisible()
  await chooseContext()
  const link = page.getByRole('link', { name: 'Открыть пробу в журнале' })
  await expect(link).toBeVisible()
  expect(await profiles()).toEqual(saved)
  await link.click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  expect(await routeId()).toBe(latest.id)
  await expect(page.getByRole('heading', { name: latest.title, exact: true })).toBeFocused()
  await expect(page.getByText('Исходная чашка: ' + baseline.title + '.', { exact: false })).toBeVisible()

  await openBean()
  await page.getByRole('button', { name: 'Использовать этот профиль для рецепта', exact: true }).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+\/edit$/)
  const reusedId = await page.evaluate(() => decodeURIComponent(location.hash.split('/')[2]))
  const reused = (await recipes()).find(recipe => recipe.id === reusedId)!
  expect(reused).toMatchObject({
    beanId, beanRoastDate: latest.beanRoastDate, method: latest.method,
    waterTdsBand: latest.waterTdsBand, doseG: latest.doseG,
    waterG: latest.waterG, tempC: latest.tempC, steps: latest.steps,
  })
  expect(reused.grind?.grinder?.id).toBe(latest.grind?.grinder?.id)
  expect(reused.grind?.size).toBe(latest.grind?.size)
  expect(reused.grind?.setting).toBe(latest.grind?.setting)
  expect(await logs()).toEqual(beforeProfile)
  expect(await profiles()).toEqual(saved)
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
        grinder: { id: 'comandante-c40' }, calibration: {},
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
    await page.getByPlaceholder('Эфиопия Иргачефф').fill('QA water context bean')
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

    await page.getByRole('button', { name: 'Сделать рецепт → в таймер' }).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+\/edit$/)
    const recipeId = await page.evaluate(() => decodeURIComponent(location.hash.split('/')[2]))
    await ask('QA edit context', /Выбранная категория TDS: Низкий TDS/, 'Активный рецепт (план)')
    await page.getByPlaceholder('V60 15 г').fill('QA water context cup')
    const durations = page.getByLabel(/^Шаг \d+: секунды$/)
    const stepCount = await durations.count()
    expect(stepCount).toBeGreaterThan(0)
    for (let i = 0; i < stepCount; i++) await durations.nth(i).fill('1')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page).toHaveURL(/#\/$/)
    await page.getByText('QA water context cup', { exact: true }).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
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
    await expect(page).toHaveURL(/#\/$/)
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes.find((recipe: { id: string }) => recipe.id === recipeId)?.waterTdsBand).toBe('high')
    await page.evaluate(hash => { location.hash = hash }, new URL(journalUrl).hash)
    await expect(page).toHaveURL(journalUrl)
    await ask('QA historical context after recipe edit', /Сохранённая категория TDS: Низкий TDS/, 'QA water context cup')
    expect(requests).toHaveLength(4)
    expect(external).toEqual([])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))).toEqual(logs)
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
  await page.goto('/#/')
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

test('recipe #137: favorite leaves a concurrently edited unrelated recipe intact', async ({ page }) => {
  await openRecipe137List(page)
  const newer = { ...recipe137A, grind: { ...recipe137A.grind, future: { samples: [99] } } }
  await page.evaluate(({ key, newer }) => localStorage.setItem(key, JSON.stringify(newer)),
    { key: recipe137Key, newer: [newer, recipe137B] })
  const card = page.locator('.card').filter({ hasText: recipe137B.title })
  await card.getByRole('button', { name: 'В избранное' }).click()
  await expect(card.getByRole('button', { name: 'Убрать из избранного' })).toBeVisible()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), recipe137Key))
    .toEqual([newer, { ...recipe137B, favorite: true, updatedAt: expect.any(Number) }])
})

test('recipe #137: favorite refuses a concurrent edit to the target recipe', async ({ page }) => {
  await openRecipe137List(page)
  const newer = JSON.stringify([recipe137A, { ...recipe137B, updatedAt: 3, grind: { ...recipe137B.grind, setting: '99' } }])
  await page.evaluate(({ key, newer }) => localStorage.setItem(key, newer), { key: recipe137Key, newer })
  const card = page.locator('.card').filter({ hasText: recipe137B.title })
  await card.getByRole('button', { name: 'В избранное' }).click()
  await expect(page.getByText('Рецепт изменился в другой вкладке.', { exact: false })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), recipe137Key)).toBe(newer)
})

test('recipe #137: a pending row with a confirmed marker does not block unrelated favorites', async ({ page }) => {
  await openRecipe137List(page)
  await page.evaluate(id => localStorage.setItem('brewmate.deleted.v1', JSON.stringify({ [id]: 3 })), recipe137A.id)
  const other = page.locator('.card').filter({ hasText: recipe137B.title })
  await other.getByRole('button', { name: 'В избранное' }).click()
  await expect(other.getByRole('button', { name: 'Убрать из избранного' })).toBeVisible()
  const read = () => page.evaluate(([key, id]) => ({
    recipes: JSON.parse(localStorage.getItem(key)!),
    deleted: JSON.parse(localStorage.getItem('brewmate.deleted.v1')!)[id],
  }), [recipe137Key, recipe137A.id])
  expect(await read()).toEqual({ recipes: [recipe137A, { ...recipe137B, favorite: true, updatedAt: expect.any(Number) }], deleted: 3 })
  await page.locator('.card').filter({ hasText: recipe137A.title }).getByRole('button', { name: 'В избранное' }).click()
  await expect(page.getByText('Рецепт удалён или не найден.', { exact: false })).toBeVisible()
  expect(await read()).toEqual({ recipes: [recipe137A, { ...recipe137B, favorite: true, updatedAt: expect.any(Number) }], deleted: 3 })
})
