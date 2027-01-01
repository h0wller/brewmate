import { expect, test } from '@playwright/test'

test('SCA-104 uses the shared editor and keeps lot drafts separate', async ({ page }) => {
  await page.goto('/qa/room-cva/')
  const scales = page.getByRole('combobox', { name: /^Качество:/ })
  await expect(scales).toHaveCount(8)
  for (const scale of await scales.all()) await scale.selectOption('5')
  await page.getByRole('checkbox', { name: 'Я проверил все пять чашек' }).check()
  await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Заполнено лотов: 1 из 2')
  await page.getByRole('button', { name: '2. Эфиопия' }).click()
  await expect(scales.first()).toHaveValue('')
  await page.getByRole('textbox', { name: 'Заметки к качеству' }).fill('Слива')
  await page.getByRole('button', { name: /1\. Кения/ }).click()
  await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Заметки к качеству' })).toHaveValue('')
  await page.getByRole('button', { name: '2. Эфиопия' }).click()
  await expect(page.getByRole('textbox', { name: 'Заметки к качеству' })).toHaveValue('Слива')
  expect(await page.evaluate(() => localStorage.getItem('brewmate.cva.103-104.v1'))).toBeNull()
})


for (const width of [320, 390]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`SCA-104 quality scales at ${width}px / ${theme} have a readable label and touch target`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 })
      await page.goto('/#/cupping')
      await page.locator('html[data-bmux]').evaluate((root, mode) => root.setAttribute('data-theme', mode), theme)
      const start = page.getByRole('region', { name: 'Начать каппинг' })
      await start.getByRole('radio', { name: /SCA-104/ }).check()
      await start.getByRole('button', { name: 'Самостоятельно' }).click()
      const scales = page.getByRole('combobox', { name: /^Качество:/ })
      await expect(scales).toHaveCount(8)
      await scales.first().focus()
      for (let i = 0; i < 8; i++) {
        const scale = scales.nth(i)
        await expect(scale).toBeFocused()
        await expect(scale.locator('option')).toHaveText(['Не оценено','1','2','3','4','5','6','7','8','9'])
        await expect(scale).toHaveCSS('color-scheme', theme)
        const box = await scale.evaluate(node => {
          const label = node.closest('label')!
          const text = document.createRange()
          text.setStartBefore(label.firstChild!)
          text.setEndAfter(label.firstChild!)
          const field = node.getBoundingClientRect()
          return { height: field.height, gap: field.top - text.getBoundingClientRect().bottom }
        })
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.gap).toBeGreaterThanOrEqual(4)
        await scale.selectOption('5')
        if (i < 7) await page.keyboard.press('Tab')
      }
      await page.getByRole('checkbox', { name: 'Я проверил все пять чашек' }).check()
      await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    })
  }
}

test('SCA-103 counts explicit zero and does not display a quality score', async ({ page }) => {
  await page.goto('/qa/room-cva/?103')
  for (const summary of await page.locator('.cva-descriptor-group > summary').all()) await summary.click()
  const scales = page.getByRole('combobox', { name: /^Интенсивность:/ })
  await expect(scales).toHaveCount(7)
  for (const scale of await scales.all()) await scale.selectOption('0')
  await expect(page.getByRole('status')).toHaveText('Заполнено лотов: 1 из 2')
  await expect(page.getByText('Итог SCA-104', { exact: false })).toHaveCount(0)
})

test('BrewMate opens the selected solo method without presenting an unconnected room button', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 })
  await page.goto('/#/cupping')
  const start = page.getByRole('region', { name: 'Начать каппинг' })
  await start.getByRole('radio', { name: /SCA-104/ }).check()
  await expect(start.getByRole('button', { name: 'Настроить комнату' })).toHaveCount(0)
  await start.getByRole('button', { name: 'Самостоятельно' }).click()
  await expect(page.getByRole('combobox', { name: /^Качество:/ })).toHaveCount(8)
  await start.getByRole('radio', { name: /SCA-103/ }).check()
  await start.getByRole('button', { name: 'Самостоятельно' }).click()
  await expect(page.getByText('Вкус и послевкусие · 0/5 · 0/2', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await start.getByRole('radio', { name: 'Классический SCA' }).check()
  await start.getByRole('button', { name: 'Самостоятельно' }).click()
  await expect(page.getByRole('textbox', { name: 'Название', exact: true })).toBeVisible()
})

test('room setup rejects duplicate lots and preserves ordered names after a failed request', async ({ page }) => {
  await page.goto('/qa/room-cva/?setup')
  await page.getByRole('radio', { name: /SCA-104/ }).check()
  await page.getByRole('button', { name: 'Настроить комнату' }).click()
  await page.getByRole('textbox', { name: 'Лот 1', exact: true }).fill('Кения')
  const second = page.getByRole('textbox', { name: 'Лот 2', exact: true })
  await second.fill('кения ')
  await page.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
  const create = page.getByRole('button', { name: 'Создать комнату' })
  await create.click()
  await expect(page.getByRole('alert')).toContainText('разные названия')
  await second.fill('Руанда')
  await page.getByRole('spinbutton', { name: 'Число дегустаторов' }).fill('3')
  await create.click()
  await expect(page.getByRole('alert')).toContainText('Не удалось создать')
  await expect(second).toHaveValue('Руанда')
  await create.click()
  await expect(page.getByLabel('Тестовый запрос')).toHaveText(JSON.stringify({
    method: 'sca-104-2024', lots: ['Кения', 'Руанда'], target: 3, hostTastes: true, participantName:'Ведущий тест',
  }))
})

test('CVA-103 distinguishes wheel families without assigning hues to mouthfeel and basic tastes', async ({page}) => {
  await page.setViewportSize({width:320,height:780})
  await page.goto('/#/cupping')
  const start = page.getByRole('region',{name:'Начать каппинг'})
  await start.getByRole('radio',{name:/SCA-103/}).check()
  await start.getByRole('button',{name:'Самостоятельно'}).click()
  for (const summary of await page.locator('.cva-descriptor-group > summary').all()) await summary.click()
  for (const theme of ['light','dark'] as const) {
    await page.locator('html[data-bmux]').evaluate((root,value) => root.setAttribute('data-theme',value),theme)
    const tones = {
      'Цветочный': 'floral',
      'Ягоды': 'berry',
      'Сухофрукты': 'dried-fruit',
      'Ферментированный': 'fermented',
      'Землистый': 'papery-musty',
      'Древесный': 'papery-musty',
      'Химический': 'chemical',
      'Жареный': 'roast',
      'Какао': 'nut-cocoa',
      'Ваниль': 'sweet',
      'Гладкая': 'neutral',
      'Солёный': 'neutral',
    }
    for (const [label, tone] of Object.entries(tones)) {
      const control = page.getByRole('checkbox', { name: label, exact: true }).first()
      await expect(control.locator('..')).toHaveAttribute('data-tone', tone)
    }
    const berry = page.getByRole('checkbox',{name:'Ягоды',exact:true}).first()
    await berry.focus()
    await berry.press('Space')
    await expect(berry).toBeChecked()
    await expect(berry).toHaveAccessibleDescription('Смородина, малина')
    await berry.press('Space')
    await expect(berry).not.toBeChecked()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  }
})
