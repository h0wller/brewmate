import { expect, test, type Page } from '@playwright/test'

const seedName = 'QA новая пачка'
async function openNewBean(page: Page) {
  await page.getByRole('button', { name: 'Добавить зерно' }).click()
  await page.getByRole('button', { name: 'Ввести вручную' }).click()
  await page.getByLabel('Название зерна').fill(seedName)
  await page.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await page.getByRole('button', { name: 'Все настройки зерна' }).click()
}
async function createBean(page: Page) {
  await page.goto('/#/beans')
  await openNewBean(page)
}

for (const width of [320, 390]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 720 } })

    test('round 1: bean facts and optional brewing are distinct', async ({ page }) => {
      await createBean(page)
      const basics = page.getByRole('region', { name: 'Данные зерна' })
      const brew = page.getByRole('region', { name: 'Рецепт для этого зерна' })
      await expect(basics.getByPlaceholder('Эфиопия Иргачефф')).toBeVisible()
      await expect(basics.getByRole('button', { name: 'V60', exact: true })).toHaveCount(0)
      await expect(brew.getByRole('button', { name: 'V60', exact: true })).toBeVisible()
      await expect(brew.getByText('Для сохранения зерна выбирать метод и дозу не нужно.')).toBeVisible()
    })

    test('round 2: all method and water options fit without sideways scrolling', async ({ page }) => {
      await createBean(page)
      for (const name of ['Метод заваривания', 'Вода']) {
        const group = page.getByRole('group', { name, exact: true })
        const buttons = group.getByRole('button')
        expect(await buttons.count()).toBeGreaterThan(2)
        expect(await buttons.evaluateAll(items => items.every(item => {
          const box = item.getBoundingClientRect()
          return box.width >= 44 && box.height >= 44 && box.x >= 0 && box.right <= innerWidth
        }))).toBe(true)
        expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        await buttons.last().click()
      }
    })

    test('round 3: labels, selected states and unknown date are explicit', async ({ page }) => {
      await createBean(page)
      await expect(page.getByRole('textbox', { name: 'Название' })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Регион' })).toBeVisible()
      const date = page.getByLabel('Дата обжарки')
      await expect(date).toHaveValue('')
      await expect(date).toHaveAccessibleDescription(/Дата не указана/)
      await date.fill('2025-01-02')
      await expect(date).toHaveValue('2025-01-02')
      await date.fill('')
      await expect(date).toHaveAccessibleDescription(/Дата не указана/)
      const process = page.getByRole('combobox', { name: 'Обработка', exact: true })
      await expect(process).toHaveValue('')
      await process.selectOption('natural-anaerobic')
      await expect(process).toHaveValue('natural-anaerobic')
      await process.selectOption('')
      await expect(process).toHaveValue('')
      const method = page.getByRole('button', { name: 'V60', exact: true })
      const water = page.getByRole('group', { name: 'Вода' }).getByRole('button').first()
      for (const choice of [method, water]) {
        await expect(choice).toHaveAttribute('aria-pressed', 'false')
        await choice.press('Space')
        await expect(choice).toHaveAttribute('aria-pressed', 'true')
        await choice.press('Space')
        await expect(choice).toHaveAttribute('aria-pressed', 'false')
      }
    })

    test('round 4: Done and companion are visible; grinder remains a native action', async ({ page }) => {
      await createBean(page)
      const done = page.getByRole('button', { name: 'Готово', exact: true })
      const companion = page.getByRole('button', { name: 'Открыть компаньона' })
      await expect(done).toBeInViewport()
      await expect(companion).toBeInViewport()
      await expect(done).toBeEnabled()
      const doneBox = (await done.boundingBox())!
      const fabBox = (await companion.boundingBox())!
      expect(doneBox.height).toBeGreaterThanOrEqual(44)
      expect(doneBox.x + doneBox.width).toBeLessThanOrEqual(fabBox.x)
      const grinder = page.getByRole('button', { name: /Выбрать кофемолку/ })
      await grinder.scrollIntoViewIfNeeded()
      await expect(companion).not.toBeInViewport()
      await grinder.click()
      await expect(page.getByRole('heading', { name: /Моя кофемолка/ })).toBeVisible()
    })

    test('round 5: note and bean facts save, reload and reopen through the offline service worker', async ({ context, page }) => {
      test.skip(!process.env.BEAN_LOOP_PRODUCTION, 'Offline verification requires the production service worker.')
      await page.goto('/#/beans')
      await page.evaluate(async () => { await navigator.serviceWorker.ready })
      await page.waitForFunction(() => !!navigator.serviceWorker.controller)
      const prompt = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
      await prompt.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => undefined)
      if (await prompt.isVisible()) await prompt.getByRole('button', { name: 'Понятно' }).click()
      await context.setOffline(true)

      await openNewBean(page)
      const shotDirectory = process.env.BEAN_LOOP_EVIDENCE
      if (shotDirectory) await page.screenshot({ path: `${shotDirectory}/bean-${width}px.png` })
      const title = 'Сидамо офлайн'
      const note = 'Абрикос и жасмин'
      await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title)
      await page.getByRole('textbox', { name: 'Регион', exact: true }).fill('Сидамо')
      await page.getByText('Заметки · необязательно', { exact: true }).click()
      const notes = page.getByRole('textbox', { name: 'Заметки о зерне' })
      await notes.fill(note)
      await expect(page.getByText('Заметки · есть запись', { exact: true })).toBeVisible()
      const readBeans = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') ?? '[]'))
      await expect.poll(readBeans).toMatchObject([{ name: title, origin: 'Сидамо', notes: note }])
      const [stored] = await readBeans()
      expect(stored.id).toBeTruthy()
      expect(stored.roastDate).toBeUndefined()
      await page.getByRole('button', { name: 'Готово', exact: true }).click()
      const saved = page.getByText(title, { exact: true })
      await expect(saved).toBeVisible()
      const response = await page.reload()
      expect(response?.fromServiceWorker()).toBe(true)
      await expect(saved).toBeVisible()
      await saved.click()
      await expect(page.getByRole('textbox', { name: 'Название', exact: true })).toHaveValue(title)
      await expect(page.getByLabel('Дата обжарки')).toHaveValue('')
      await page.getByText('Заметки · есть запись', { exact: true }).click()
      await expect(notes).toHaveValue(note)
      expect(await readBeans()).toEqual([stored])
      expect(page.viewportSize()?.width).toBe(width)
    })

    test('round 5: a failed storage write does not enable Done or show success', async ({ page }) => {
      await createBean(page)
      await page.evaluate(() => {
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function(key, value) {
          if (key === 'brewmate.beans.v1') throw new DOMException('QA blocked write', 'QuotaExceededError')
          original.call(this, key, value)
        }
      })
      await page.getByRole('textbox', { name: 'Название', exact: true }).fill('Не сохранено')
      await expect(page.getByRole('button', { name: 'Готово', exact: true })).toBeDisabled()
      await expect(page.getByRole('status').filter({ hasText: 'Изменения ещё не сохранены.' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Повторить сохранение' })).toBeVisible()
      const [stored] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') ?? '[]'))
      expect(stored.name).toBe(seedName)
    })
  })
}

test('a bean saved through the editor can be brewed through its generated recipe', async ({ context, page }) => {
  test.skip(!process.env.BEAN_LOOP_PRODUCTION, 'Offline verification requires the production service worker.')
  await page.setViewportSize({ width: 390, height: 844 })
  await createBean(page)
  const title = 'Кения · тест повтора'
  const note = 'Смородина'
  const done = page.getByRole('button', { name: 'Готово', exact: true })
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title)
  await page.getByLabel('Дата обжарки').fill('2026-12-10')
  await page.getByText('Заметки · необязательно', { exact: true }).click()
  await page.getByRole('textbox', { name: 'Заметки о зерне' }).fill(note)
  await expect(done).toBeEnabled()
  await done.click()
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Понятно' }).click()
  await context.setOffline(true)
  expect((await page.reload())?.fromServiceWorker()).toBe(true)
  await page.getByText(title, { exact: true }).click()
  await page.getByRole('button', { name: 'V60', exact: true }).click()
  await page.getByRole('button', { name: '15 г', exact: true }).click()
  await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible()
  const records = () => page.evaluate(() => ({
    beans: JSON.parse(localStorage.getItem('brewmate.beans.v1') ?? '[]'),
    recipes: JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'),
    cups: JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'),
  }))
  const { beans } = await records()
  expect(beans).toMatchObject([{ name: title, notes: note, roastDate: '2026-12-10' }])
  await expect.poll(records).toMatchObject({
    recipes: [{ beanId: beans[0].id, beanRoastDate: '2026-12-10', method: 'v60', doseG: 15 }],
  })
  await page.getByLabel('Название', { exact: true }).fill('Кения · рабочий рецепт')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByText('Кения · рабочий рецепт', { exact: true }).click()
  const start = page.getByRole('button', { name: 'Старт', exact: true })
  await expect(start).toBeEnabled()
  await page.clock.install()
  await start.click()
  await page.clock.fastForward(480000)
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect.poll(records).toMatchObject({ cups: [{ beanId: beans[0].id, beanName: title, beanRoastDate: '2026-12-10', method: 'v60' }] })
  expect((await records()).beans).toEqual(beans)
})

test('does not create a V60 recipe using an out-of-date bean card', async ({ context, page }) => {
  await page.goto('/#/beans', { waitUntil: 'domcontentloaded' })
  const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Понятно' }).click()
  await openNewBean(page)
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill('Кения · проверка даты')
  await page.getByLabel('Дата обжарки').fill('2026-12-01')
  await expect(page.getByRole('button', { name: 'Готово', exact: true })).toBeEnabled()
  const b = await context.newPage()
  await b.goto(page.url(), { waitUntil: 'domcontentloaded' })
  await expect(b.getByLabel('Дата обжарки')).toHaveValue('2026-12-01')
  await page.getByLabel('Дата обжарки').fill('2026-12-15')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') ?? '[]')[0]?.roastDate)).toBe('2026-12-15')
  await b.getByRole('button', { name: 'V60', exact: true }).click()
  await b.getByRole('button', { name: '15 г', exact: true }).click()
  await b.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
  const readRecipes = () => b.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  await expect(b.getByRole('alert')).toContainText('Зерно изменилось в другой вкладке')
  expect(await readRecipes()).toEqual([])
  await expect(b.getByLabel('Дата обжарки')).toHaveValue('2026-12-15')
  await b.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
  await expect(b.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible()
  expect(await readRecipes()).toMatchObject([{ beanRoastDate: '2026-12-15', method: 'v60' }])
})

test('does not create a recipe when the bean was deleted in another tab', async ({ context, page }) => {
  await page.goto('/#/beans', { waitUntil: 'domcontentloaded' })
  const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Понятно' }).click()
  await openNewBean(page)
  const title = 'Кения · удалена'
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title)
  const done = page.getByRole('button', { name: 'Готово', exact: true })
  await expect(done).toBeEnabled()
  const b = await context.newPage()
  await b.goto(page.url(), { waitUntil: 'domcontentloaded' })
  await expect(b.getByRole('textbox', { name: 'Название', exact: true })).toHaveValue(title)
  await done.click()
  await page.getByRole('button', { name: 'Удалить: ' + title, exact: true }).click()
  await expect(page.getByText(title, { exact: true })).toHaveCount(0)
  await b.getByRole('button', { name: 'V60', exact: true }).click()
  await b.getByRole('button', { name: '15 г', exact: true }).click()
  await b.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
  await expect(b.getByRole('alert')).toContainText('Это зерно удалено. Рецепт не создан.')
  expect(await b.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
})

test('creates a recipe from an unchanged bean without losing recipes added in another tab', async ({ context, page }) => {
  await page.goto('/#/beans', { waitUntil: 'domcontentloaded' })
  const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Понятно' }).click()
  await openNewBean(page)
  const name = 'Кения · два рецепта'
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill(name)
  await expect(page.getByRole('button', { name: 'Готово', exact: true })).toBeEnabled()
  const second = await context.newPage()
  await second.goto(page.url(), { waitUntil: 'domcontentloaded' })
  await expect(second.getByRole('textbox', { name: 'Название', exact: true })).toHaveValue(name)
  const create = async (tab: typeof page, dose: string) => {
    await tab.getByRole('button', { name: 'V60', exact: true }).click()
    await tab.getByRole('button', { name: dose, exact: true }).click()
    await tab.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
    await expect(tab.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible({ timeout: 5000 })
  }
  const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  await create(page, '15 г')
  const [original] = await recipes()
  expect(original).toMatchObject({ method: 'v60', doseG: 15 })
  await create(second, '18 г')
  const rows = await recipes()
  expect(rows).toEqual([expect.objectContaining({ method: 'v60', doseG: 18, beanId: original.beanId }), original])
  expect(rows[0].id).not.toBe(original.id)
})

test('rejects overlapping recipe creation until the first tab finishes', async ({ context, page }) => {
  await page.goto('/#/beans', { waitUntil: 'domcontentloaded' })
  const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Понятно' }).click()
  await openNewBean(page)
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill('Кения · параллельное сохранение')
  await expect(page.getByRole('button', { name: 'Готово', exact: true })).toBeEnabled()
  const b = await context.newPage()
  await b.goto(page.url(), { waitUntil: 'domcontentloaded' })
  const holder = await context.newPage()
  await holder.goto('/#/beans', { waitUntil: 'domcontentloaded' })
  const lock = 'brewmate:journal-mutation:v1'
  await holder.evaluate(name => {
    void navigator.locks.request(name, () => new Promise<void>(resolve => {
      Object.assign(window, { releaseBeanWitness: resolve })
    }))
  }, lock)
  await expect.poll(() => holder.evaluate(() => 'releaseBeanWitness' in window)).toBe(true)
  const create = (tab: typeof page) => tab.getByRole('button', { name: 'Создать рецепт', exact: true })
  const editor = (tab: typeof page) => tab.getByRole('heading', { name: 'Редактирование рецепта' })
  for (const [tab, dose] of [[page, '15 г'], [b, '18 г']] as const) {
    await tab.getByRole('button', { name: 'V60', exact: true }).click()
    await tab.getByRole('button', { name: dose, exact: true }).click()
  }
  await create(page).click()
  await expect.poll(() => holder.evaluate(async name => (await navigator.locks.query()).pending?.filter(l => l.name === name).length, lock)).toBe(1)
  await create(b).click()
  await expect(b.getByRole('alert')).toContainText('В другой вкладке уже сохраняется рецепт')
  await expect(editor(b)).toHaveCount(0)
  const recipes = (tab: typeof page) => tab.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  expect(await recipes(holder)).toEqual([])
  await holder.evaluate(() => (window as Window & { releaseBeanWitness?: () => void }).releaseBeanWitness?.())
  await expect(editor(page)).toBeVisible()
  await expect.poll(() => recipes(b)).toMatchObject([{ doseG: 15 }])
  const [original] = await recipes(b)
  await create(b).click()
  await expect(editor(b)).toBeVisible()
  await expect.poll(() => recipes(holder)).toEqual([expect.objectContaining({ doseG: 18, beanId: original.beanId }), original])
})
