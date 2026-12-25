import { expect, test } from '@playwright/test'

for (const width of [320, 390]) {
  test(`recipe exit protects dirty edits via tabs and native history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 })
    const open = async () => {
      await page.getByRole('button', { name: 'Создать свой рецепт', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Новый рецепт' })).toBeVisible()
    }
    const journal = page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Журнал' })
    const title = page.getByLabel('Название', { exact: true })
    const dose = page.getByLabel('Кофе, г', { exact: true })
    const dialogs: string[] = []
    let discard = false
    page.on('dialog', async dialog => {
      dialogs.push(dialog.message())
      if (discard) await dialog.accept()
      else await dialog.dismiss()
    })
    await page.goto('/#/recipes')
    await open()
    await journal.click()
    await expect(page.getByRole('heading', { name: 'Журнал', exact: true })).toBeVisible()
    expect(dialogs).toHaveLength(0)
    await page.goBack()
    await expect(title).toBeVisible()
    await title.fill('Черновик')
    await dose.fill('17')
    await journal.press('Enter')
    await expect(title).toHaveValue('Черновик')
    await expect(dose).toHaveValue('17')
    expect(dialogs).toHaveLength(1)
    await page.goBack()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/brew/new')
    await expect(title).toHaveValue('Черновик')
    expect(dialogs).toHaveLength(2)
    await page.evaluate(() => { location.hash = '#/cupping' })
    await expect.poll(() => new URL(page.url()).hash).toBe('#/brew/new')
    expect(dialogs).toHaveLength(3)
    // The manually typed fragment is untrusted; Stay conservatively
    // replaces that slot. Back through its identical editor route is a no-op.
    await page.goBack()
    await expect(title).toHaveValue('Черновик')
    expect(dialogs).toHaveLength(3)
    discard = true
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    expect(dialogs).toHaveLength(4)
    await open()
    await expect(title).toHaveValue('')
    await title.fill('Сохранённый рецепт')
    await page.evaluate(() => {
      const native = Storage.prototype.setItem
      Storage.prototype.setItem = function(key, value) {
        if (key === 'brewmate.recipes.v1') throw new Error('synthetic write failure')
        native.call(this, key, value)
      }
      Object.assign(window, { restoreRecipeStorage: () => { Storage.prototype.setItem = native } })
    })
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: /Не удалось сохранить рецепт/ })).toBeVisible()
    discard = false
    await journal.press('Enter')
    await expect(title).toHaveValue('Сохранённый рецепт')
    expect(dialogs).toHaveLength(5)
    await page.evaluate(() => (window as unknown as { restoreRecipeStorage: () => void }).restoreRecipeStorage())
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page.getByText('Сохранённый рецепт', { exact: true })).toBeVisible()
    expect(dialogs).toHaveLength(5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('rejected Back to a legacy untagged slot does not navigate farther back', async ({ page }) => {
  await page.addInitScript(() => {
    if (location.hash === '#/recipes' && !history.state) history.pushState(null, '', '#/brew/new')
  })
  await page.goto('/#/recipes')
  const title = page.getByLabel('Название', { exact: true })
  await title.fill('Черновик из старой истории')
  let dialogs = 0
  page.on('dialog', async d => { dialogs++; await d.dismiss() })
  await page.goBack()
  await expect.poll(() => new URL(page.url()).hash).toBe('#/brew/new')
  await expect(title).toHaveValue('Черновик из старой истории')
  expect(dialogs).toBe(1)
})

for (const width of [320, 390]) {
  test(`legacy history traversal cannot wedge a dirty recipe or skip older pages at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 })
    await page.addInitScript(() => {
      if (location.hash !== '#/recipes' || history.state) return
      history.pushState(null, '', '#/journal')
      history.pushState(null, '', '#/brew/new')
    })
    await page.goto('/#/recipes')
    const title = page.getByLabel('Название', { exact: true })
    await expect(title).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Журнал', exact: true })).toBeVisible()
    await page.goForward()
    await expect(title).toBeVisible()
    await title.fill('Черновик')
    let dialogs = 0
    let discard = false
    page.on('dialog', async d => { dialogs++; if (discard) await d.accept(); else await d.dismiss() })
    await page.goBack()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/brew/new')
    await expect(title).toHaveValue('Черновик')
    expect(dialogs).toBe(1)
    // An earlier bug wedged the app here with recipes URL and an editor DOM.
    const journal = page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Журнал' })
    await journal.press('Enter')
    expect(dialogs).toBe(2)
    await expect(title).toHaveValue('Черновик')
    // Forward to duplicate editor route must not prompt or lose the draft.
    await page.goForward()
    await expect(title).toHaveValue('Черновик')
    expect(dialogs).toBe(2)
    await page.goBack()
    await expect(title).toHaveValue('Черновик')
    expect(dialogs).toBe(2)
    discard = true
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    expect(dialogs).toBe(3)
  })
}
