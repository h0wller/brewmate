import { expect, test } from '@playwright/test'

for (const width of [320, 390]) for (const theme of ['light', 'dark']) {
  test(`library records share one layout and independent controls at ${width}px / ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 })
    const suffix = 'ОченьДлинноеНазваниеБезПробелов'.repeat(4)
    const plan = {
      method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [{ duration: 45, pourTo: 250 }], createdAt: 1, updatedAt: 1,
    }
    const records = {
      recipes: [{ ...plan, id: 'list-recipe', title: 'Рецепт ' + suffix }],
      beans: [{ id: 'list-bean', name: 'Зерно ' + suffix, createdAt: 1 }],
      logs: [{ ...plan, id: 'list-cup', title: 'Чашка ' + suffix, startedAt: 1, durationS: 90 }],
      cupping: [{ id: 'list-session', title: 'Сессия ' + suffix, createdAt: 1, form: 'sca',
        lots: [{ id: 'list-lot', name: 'Лот 1', assessmentVersion: 2, quality: {}, defects: [],
          cups: { sweetness: Array(5).fill(null), uniformity: Array(5).fill(null), clean: Array(5).fill(null) } }],
      }],
    }
    await page.addInitScript(records => {
      for (const [key, entries] of Object.entries(records)) {
        const storageKey = 'brewmate.' + key + '.v1'
        if (localStorage.getItem(storageKey) === null) localStorage.setItem(storageKey, JSON.stringify(entries))
      }
    }, records)

    let firstLook: string[] | undefined
    for (const entry of [
      { route: 'recipes', target: 'brew/list-recipe', name: /^Рецепт Очень/, kind: 'link' },
      { route: 'beans', target: 'beans/list-bean', name: /^Зерно Очень/, kind: 'button' },
      { route: 'journal', target: 'journal/list-cup', name: /^Чашка Очень/, kind: 'button' },
      { route: 'cupping', target: 'cupping/list-session', name: /^Сессия Очень/, kind: 'button' },
    ] as const) {
      await page.goto('/#/' + entry.route)
      const notice = page.getByRole('button', { name: 'Понятно', exact: true })
      if (await notice.isVisible()) await notice.click()
      await page.locator('html').evaluate((node, value) => node.setAttribute('data-theme', value), theme)
      const card = page.locator('.library-record')
      await expect(card).toHaveCount(1)
      const open = card.getByRole(entry.kind, { name: entry.name })
      await expect(open).toBeVisible()
      expect(await open.evaluate(el => el.tagName)).toBe(entry.kind === 'link' ? 'A' : 'BUTTON')
      const look = await card.evaluate(el => {
        const row = getComputedStyle(el)
        const title = getComputedStyle(el.querySelector('.library-record-title')!)
        const meta = getComputedStyle(el.querySelector('.meta')!)
        return [row.backgroundColor, row.padding, row.borderRadius, title.fontSize, title.fontWeight, meta.fontSize, meta.color]
      })
      if (firstLook) expect(look).toEqual(firstLook)
      else firstLook = look
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      const action = card.locator('.library-record-action')
      if (entry.route !== 'journal') {
        await expect(action).toBeVisible()
        const box = await action.boundingBox()
        expect(box?.width).toBeGreaterThanOrEqual(44)
        expect(box?.height).toBeGreaterThanOrEqual(44)
        expect(await action.evaluate(el => el.closest('a,button') === el && !el.parentElement?.closest('a,button,[role=button]'))).toBe(true)
      } else {
        await expect(action).toHaveCount(0)
      }
      if (entry.route === 'recipes') {
        await action.press('Space')
        await expect(action).toHaveAttribute('aria-pressed', 'true')
        await expect(page).toHaveURL(/#\/recipes$/)
      }
      await open.press(entry.kind === 'button' ? 'Space' : 'Enter')
      await expect(page).toHaveURL('#/' + entry.target)
      if (entry.route === 'recipes') await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
      if (entry.route === 'cupping') await expect(page.getByRole('heading', { name: entry.name })).toBeVisible()
      if (entry.route === 'beans' || entry.route === 'cupping') {
        await page.goto('/#/' + entry.route)
        await action.press('Enter')
        await expect(card).toHaveCount(0)
        await expect(page).toHaveURL('#/' + entry.route)
      }
    }
  })
}
