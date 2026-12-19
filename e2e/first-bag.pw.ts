import { expect, test } from '@playwright/test'

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGN8tD6fgRTARJLqUQ2jGoaUBgBQ3QIggE2fygAAAABJRU5ErkJggg==', 'base64')
const image = { name: 'bag.png', mimeType: 'image/png', buffer: tinyPng }
test.use({ serviceWorkers: 'block' })

for (const width of [320, 390]) {
  test(`photo on Today confirms editable label before making a starter plan at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    let requestBody: Record<string, unknown> | undefined
    await page.route('**/api/vision', async route => {
      requestBody = route.request().postDataJSON()
      await route.fulfill({ json: { result: { bean: { name: 'Руанда', origin: '', roastLevel: 'light', temp: 100 } } } })
    })
    await page.goto('/#/')
    const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
    await expect(bag.getByRole('button', { name: 'Сфотографировать пачку' })).toBeVisible()
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      bag.getByRole('button', { name: 'Сфотографировать пачку' }).click(),
    ])
    await chooser.setFiles(image)
    expect(requestBody).toBeUndefined()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
    await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
    await expect(bag.getByLabel('Название зерна')).toHaveValue('Руанда')
    expect(requestBody).toEqual({ task: 'package-label', image: expect.stringMatching(/^data:image\/jpeg;base64,/) })
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
    await bag.getByLabel('Название зерна').fill('Руанда Киву')
    await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
    await expect(page.getByRole('heading', { name: 'Руанда Киву' })).toBeVisible()
    await page.getByRole('combobox', { name: 'Способ заваривания', exact: true }).selectOption('v60')
    await page.getByRole('combobox', { name: 'Вода', exact: true }).selectOption('bottled')
    const plan = page.getByRole('region', { name: 'Стартовый рецепт' })
    await expect(plan.getByText('Почему так:')).toBeVisible()
    await expect(plan.locator('details')).not.toHaveAttribute('open', '')
    await expect(plan.getByRole('button', { name: 'Заварить', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
    await plan.getByRole('button', { name: 'Заварить', exact: true }).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
    const timerGrind = page.locator('.timer-summary').getByText(/Помол ·/).first()
    await expect(timerGrind).toBeVisible()
    expect((await timerGrind.boundingBox())?.width).toBeGreaterThan(width / 2)
    const [storedPlan] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))
    expect(storedPlan).toMatchObject({ title: 'Руанда Киву · V60', method: 'v60', doseG: 15 })
    expect(storedPlan.waterTdsBand).toBeUndefined()
    expect(storedPlan.tempC).not.toBe(100)
  })
}

test('photo failure and explicit manual path both keep the first bean editable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.route('**/api/vision', route => route.abort())
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await expect(bag.getByLabel('Название зерна')).toBeFocused()
  await bag.getByLabel('Название зерна').fill('Не сохранять')
  await bag.getByRole('button', { name: 'Отмена' }).click()
  await expect(bag.getByRole('button', { name: 'Сфотографировать пачку' })).toBeFocused()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Выбрать фото' }).click()])
  await chooser.setFiles(image)
  await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
  await expect(bag.getByRole('status')).toContainText('Введи зерно вручную')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  await bag.getByLabel('Название зерна').fill('Зерно без сети')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(page.getByRole('heading', { name: 'Зерно без сети', exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toMatchObject([{ name: 'Зерно без сети' }])
})
