import { expect, test } from '@playwright/test'

const bean = { id: 'lot-a', name: 'Руанда', roastDate: '2026-12-01', createdAt: 10 }
const imported = {
  id: 'from-roaster', title: 'Рецепт V60 с пачки', method: 'v60', doseG: 15, waterG: 245, tempC: 92,
  steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 245 }], createdAt: 1,
}
const link = 'https://roaster.example/kivu'
test.use({ serviceWorkers: 'block' })

for (const width of [320, 390]) {
  test(`user source at ${width} follows the confirmed snapshot, never a later edit`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(({ bean, imported }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...imported, beanId: bean.id, beanRoastDate: bean.roastDate,
        planOrigin: { version: 1, kind: 'manual', source: 'Свой план', reason: 'Вручную', considered: [] } }]))
    }, { bean, imported })
    const edit = async () => {
      await page.goto('/#/brew/from-roaster/edit')
      await page.getByText('Источник: рецепт обжарщика', { exact: true }).click()
    }
    const save = async () => {
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      return page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
    }
    await edit()
    const url = page.getByLabel('Ссылка на рецепт обжарщика')
    const temp = page.getByLabel('Температура, °C', { exact: true })
    await url.fill(link)
    const saved = await save()
    expect(saved.roasterSource.url).toBe(link)
    expect(saved.planOrigin.kind).toBe('manual')
    await expect.soft(page.getByText(/Источник указан вами/)).toBeVisible({ timeout: 1200 })
    await edit()
    await temp.fill('94')
    await page.getByRole('button', { name: 'Подтвердить ссылку для нового плана' }).click()
    await temp.fill('95')
    const changed = await save()
    expect(changed.tempC).toBe(95)
    expect(changed.roasterSource).toBeUndefined()
    await expect(page.getByText(/Источник указан вами/)).toHaveCount(0)
    await page.reload()
    await expect(page.getByText(/Откуда: Свой план/)).toBeVisible()
  })
}

for (const stale of [false, true]) {
  test(`binds a saved V60 recipe to an exact lot${stale ? ' and will not open an edited source' : ' without duplicating it'}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(({ bean, imported }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean, { ...bean, id: 'same-name' }]))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([imported]))
    }, { bean, imported })
    await page.goto('/#/brew/from-roaster/edit')
    await page.getByText('Источник: рецепт обжарщика', { exact: true }).click()
    await page.getByRole('combobox', { name: 'Зерно', exact: true }).selectOption(bean.id)
    await page.getByLabel('Ссылка на рецепт обжарщика').fill(link)
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    const pick = async (id: string) => {
      await page.goto('/#/beans/' + id)
      await expect(page.locator('.bean-brew-selection')).toBeVisible()
      const method = page.getByRole('combobox', { name: 'Метод заваривания' })
      if (await method.isVisible()) {
        await method.selectOption('v60')
        await page.getByText('Частые дозы', { exact: true }).click()
      } else {
        await page.getByRole('button', { name: 'V60', exact: true }).click()
      }
      await page.getByRole('button', { name: '15 г', exact: true }).click()
    }
    const card = page.getByRole('region', { name: 'Рецепт обжарщика для этой партии' })
    await pick('same-name')
    await expect(card).toHaveCount(0)
    await pick(bean.id)
    await expect(card).toContainText('245 г воды · 92 °C')
    await expect(card.getByRole('link', { name: /Открыть источник/ })).toHaveAttribute('href', link)
    if (stale) await page.evaluate(() => {
      const recipes = JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)
      recipes[0].tempC = 95
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify(recipes))
    })
    await card.getByRole('button', { name: 'Заварить по рецепту обжарщика' }).click()
    if (stale) {
      await expect(page.getByRole('alert')).toContainText('Партия, рецепт или настройки изменились')
      await expect(page).toHaveURL(/#\/beans\/lot-a$/)
    } else {
      await expect(page).toHaveURL(/#\/brew\/from-roaster$/)
      await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
      await expect(page.getByRole('timer')).toHaveText('0:00')
    }
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!).length)).toBe(1)
  })
}

for (const width of [320, 390]) {
  for (const edit of [false, true]) {
    test(`plan origin at ${width} distinguishes normalized grind from a real edit (${edit})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.addInitScript(() => localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
        grinder: { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }, calibration: {},
      })))
      await page.goto('/#/')
      await page.getByRole('button', { name: 'Ввести вручную', exact: true }).click()
      await page.getByLabel('Название зерна').fill('Руанда')
      await page.getByRole('button', { name: 'Подтвердить зерно' }).click()
      await page.getByLabel('Способ заваривания').selectOption('v60')
      await page.getByLabel('Настройка помола', { exact: true }).fill('1-4-5')
      await page.getByRole('button', { name: 'Создать свой рецепт', exact: true }).click()
      if (edit) await page.getByLabel('Температура, °C', { exact: true }).fill('91')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
      expect(saved.grind.setting).toBe('1-4-5')
      expect(saved.tempC).toBe(edit ? 91 : 93)
      expect(saved.planOrigin.source).toBe(edit ? 'На основе базового плана, с правками' : 'Стартовый рецепт BrewMate')
      await expect(page.getByText(/Откуда:/).first()).toContainText(saved.planOrigin.source)
    })
  }
}

test('stored setting survives a size edit but cannot bypass a changed grinder', async ({ page }) => {
  const grinder = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
  await page.addInitScript(({ grinder, bean, imported }) => {
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...imported, favorite: true, beanId: bean.id,
      beanRoastDate: bean.roastDate, grind: { grinder, setting: '23', size: 'medium' } }]))
  }, { grinder, bean, imported })
  await page.goto('/#/brew/new')
  await page.getByRole('combobox', { name: 'Зерно', exact: true }).selectOption(bean.id)
  await page.getByRole('button', { name: 'Взять настройки' }).click()
  const context = page.locator('details.study-context:not([open]) > summary')
  if (await context.isVisible()) await context.click()
  // The production look keeps optional sections collapsed.
  for (const more of await page.getByRole('button', { name: 'Изменить помол', exact: true }).all()) await more.click()
  await page.getByRole('button', { name: 'крупный', exact: true }).click()
  await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('23')
  await page.getByLabel('Название', { exact: true }).fill('Проба')
  await page.evaluate(() => localStorage.removeItem('brewmate.grinder.v1'))
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText(/Профиль кофемолки изменился/).first()).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toHaveLength(1)
})

test('Switch discards a hidden V60 source draft when taking new settings', async ({ page }) => {
  await page.goto('/#/brew/new')
  await page.getByText('Источник: рецепт обжарщика', { exact: true }).click()
  await page.getByLabel('Ссылка на рецепт обжарщика').fill('bad link')
  await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('hario-switch')
  await page.getByRole('button', { name: 'Взять настройки' }).click()
  await page.getByLabel('Название', { exact: true }).fill('Проба Switch')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page).toHaveURL(/#\/recipes$/)
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
  expect(saved.method).toBe('hario-switch')
  expect(saved.roasterSource).toBeUndefined()
})
