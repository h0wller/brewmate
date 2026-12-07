import { writeFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

for (const { screen, route, readyButton } of [
  { screen: 'recipes', route: '/#/', readyButton: 'Новый рецепт' },
  { screen: 'recipe editor', route: '/#/brew/new', readyButton: 'Сохранить' },
]) {
  test(`${screen} has no axe violations`, async ({ page }, testInfo) => {
    await page.goto(route)
    await expect(page.getByRole('button', { name: readyButton, exact: true })).toBeVisible()

    const results = await new AxeBuilder({ page }).analyze()
    const report = testInfo.outputPath('axe-results.json')
    await writeFile(report, JSON.stringify(results, null, 2))
    await testInfo.attach('axe-results', { path: report, contentType: 'application/json' })
    expect(results.violations.map(({ id, impact, nodes }) => ({
      id, impact, targets: nodes.map(({ target }) => target),
    }))).toEqual([])
  })
}

for (const width of [320, 390]) {
  test('recipe editor supports keyboard labels, converter disclosure and save at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/#/brew/new')
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { level: 1, name: 'Новый рецепт', exact: true })).toBeVisible()
    const title = main.getByRole('textbox', { name: 'Название', exact: true })
    const setting = main.getByRole('textbox', { name: 'Настройка', exact: true })
    await expect.soft(title).toBeVisible({ timeout: 1000 })
    await expect.soft(setting).toBeVisible({ timeout: 1000 })

    const toggle = main.getByRole('button', { name: /Перевести из другой кофемолки/ })
    await toggle.focus()
    await expect(toggle).toBeFocused()
    await expect.soft(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 1000 })
    await page.keyboard.press('Enter')
    const expanded = main.getByRole('button', { name: /Скрыть конвертер помола/ })
    await expect(expanded).toBeFocused()
    await expect.soft(expanded).toHaveAttribute('aria-expanded', 'true', { timeout: 1000 })
    const close = main.getByRole('button', { name: 'Закрыть конвертер', exact: true })
    await expect(close).toBeVisible()
    await close.focus()
    await page.keyboard.press('Enter')
    await expect.soft(toggle).toBeFocused({ timeout: 1000 })
    await expect(close).toHaveCount(0)

    // Use the existing placeholder to continue the RED run even if a field
    // has no useful accessible name yet.
    const titleInput = main.getByPlaceholder('V60 15 г')
    await titleInput.focus()
    await page.keyboard.type('Keyboard recipe ' + width)
    await expect(titleInput).toHaveValue('Keyboard recipe ' + width)
    const stepNote = main.getByRole('textbox', { name: 'Шаг 1: заметка' })
    await stepNote.focus()
    await expect(stepNote).toBeFocused()
    await expect.soft(stepNote).toBeInViewport({ ratio: 1, timeout: 1000 })
    const removeStep = main.getByRole('button', { name: 'Удалить шаг 1', exact: true })
    await removeStep.focus()
    await expect(removeStep).toBeFocused()
    await expect.soft(removeStep).toBeInViewport({ ratio: 1, timeout: 1000 })

    const save = main.getByRole('button', { name: 'Сохранить', exact: true })
    await save.focus()
    await expect(save).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/$/)
    await expect(page.getByText('Keyboard recipe ' + width, { exact: true })).toBeVisible()
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Keyboard recipe ' + width })]))
  })
}

test('J150-01: AI Test Bench exposes exactly one main landmark', async ({ page }, testInfo) => {
  await page.goto('/#/bench')
  await expect(page.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
  await expect.soft(page.getByRole('main')).toHaveCount(1)
  await expect.soft(page.locator('main main')).toHaveCount(0)
  const results = await new AxeBuilder({ page }).analyze()
  const report = testInfo.outputPath('axe-bench.json')
  await writeFile(report, JSON.stringify(results, null, 2))
  await testInfo.attach('axe-bench', { path: report, contentType: 'application/json' })
  // This route has historical accessibility debt. Gate landmark regressions
  // introduced by the global main, without suppressing any rules in the scan.
  expect(results.violations.filter(({ id }) => id === 'landmark-one-main' ||
    id === 'landmark-main-is-top-level' || id === 'landmark-no-duplicate-main')).toEqual([])
})

test('J150-02: expanded calibration help is readable and retains the linked field name', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/brew/new')
  const help = page.getByRole('button', { name: 'Что такое Калибровка кофемолки?', exact: true })
  await help.click()
  const tip = page.getByRole('tooltip')
  await expect(tip).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Настройка', exact: true })).toBeVisible()
  const contrast = await tip.evaluate(el => {
    const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    const luminance = (color: string) => rgb(color).map(x => x / 255)
      .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0)
    const style = getComputedStyle(el)
    const foreground = luminance(style.color)
    const background = luminance(style.backgroundColor)
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
  })
  expect.soft(contrast).toBeGreaterThanOrEqual(4.5)
  const results = await new AxeBuilder({ page }).analyze()
  const report = testInfo.outputPath('axe-calibration-open.json')
  await writeFile(report, JSON.stringify(results, null, 2))
  await testInfo.attach('axe-calibration-open', { path: report, contentType: 'application/json' })
  expect(results.violations.map(({ id, impact, nodes }) => ({
    id, impact, targets: nodes.map(({ target }) => target),
  }))).toEqual([])
})

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test('J150-04: sequential keyboard navigation applies the converter and saves at ' + viewport.width + 'x' + viewport.height, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto('/#/brew/new')
    const main = page.getByRole('main')
    const title = main.getByRole('textbox', { name: 'Название', exact: true })
    const setting = main.getByRole('textbox', { name: 'Настройка', exact: true })
    const toggle = main.getByRole('button', { name: /Перевести из другой кофемолки/ })
    // Reach controls only through real sequential browser focus navigation.
    const tabTo = async (target: import('@playwright/test').Locator, key = 'Tab') => {
      for (let i = 0; i < 80; i++) {
        if (await target.evaluate(el => el === document.activeElement)) break
        await page.keyboard.press(key)
      }
      await expect(target).toBeFocused()
    }
    const unobscured = async (target: import('@playwright/test').Locator) => {
      await expect(target).toBeInViewport()
      const hitTest = await target.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const top = Math.max(0, rect.top)
        const bottom = Math.min(innerHeight, rect.bottom)
        const left = Math.max(0, rect.left)
        const right = Math.min(innerWidth, rect.right)
        if (bottom <= top || right <= left) return { clear: false, hit: null, rect: rect.toJSON() }
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
        return { clear: hit === el || el.contains(hit), hit: hit?.outerHTML.slice(0, 300) ?? null, rect: rect.toJSON() }
      })
      expect(hitTest, JSON.stringify(hitTest)).toMatchObject({ clear: true })
    }
    await tabTo(title)
    await page.keyboard.type('Keyboard conversion ' + viewport.width)
    await tabTo(setting)
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(setting).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Space')
    const expanded = main.getByRole('button', { name: /Скрыть конвертер помола/ })
    await expect(expanded).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    await expect(main.getByRole('button', { name: 'Закрыть конвертер', exact: true })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(expanded).toBeFocused()
    const apply = main.getByRole('button', { name: 'Использовать в рецепте', exact: true })
    await tabTo(apply)
    await unobscured(apply)
    await page.keyboard.press('Space')
    await expect(toggle).toBeFocused()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(setting).toHaveValue(/^≈ /)
    const converted = await setting.inputValue()
    await page.keyboard.press('Shift+Tab')
    await expect(setting).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    const save = main.getByRole('button', { name: 'Сохранить', exact: true })
    await tabTo(save)
    await unobscured(save)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/$/)
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes).toEqual(expect.arrayContaining([expect.objectContaining({
      title: 'Keyboard conversion ' + viewport.width,
      grind: expect.objectContaining({ setting: converted }),
    })]))
  })
}

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test('J150-R2-01: leaving the open companion exposes the focused save button at ' + viewport.width + 'x' + viewport.height, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const tabTo = async (target: import('@playwright/test').Locator, key = 'Tab') => {
      for (let i = 0; i < 80; i++) {
        if (await target.evaluate(el => el === document.activeElement)) break
        await page.keyboard.press(key)
      }
      await expect(target).toBeFocused()
    }
    const exercise = async (legacyScroll: boolean) => {
      // A fresh document for each CSS comparison; same-hash navigation retains React state.
      await page.goto('about:blank')
      await page.goto('/#/brew/new')
      const title = page.getByRole('textbox', { name: 'Название', exact: true })
      const fab = page.getByRole('button', { name: 'Открыть компаньона', exact: true })
      const panel = page.locator('.companion-panel')
      const save = page.getByRole('button', { name: 'Сохранить', exact: true })
      await expect(title).toBeVisible()
      if (legacyScroll) {
        // Diagnostic comparison only: restore the two pre-eb9be7a scroll
        // values, without modifying the actual panel or editor DOM.
        await page.addStyleTag({ content: 'html:has(.recipeEditor) { scroll-padding-bottom: auto !important; } #root:has(.recipeEditor) { padding-bottom: calc(96px + env(safe-area-inset-bottom)) !important; }' })
      }
      await tabTo(title)
      await page.keyboard.type('Companion focus ' + viewport.width)
      await tabTo(fab)
      await page.keyboard.press('Space')
      await expect(panel).toBeVisible()
      await tabTo(panel.getByRole('button', { name: 'Объяснить термин', exact: true }))
      await page.keyboard.press('Space')
      const message = panel.locator('.companion-msg.assistant').last()
      await expect(message).toBeVisible()
      const reply = await message.innerText()
      const input = panel.getByRole('textbox', { name: 'Вопрос компаньону' })
      await tabTo(input)
      await page.keyboard.type('Несохранённый вопрос')
      await expect(input).toHaveValue('Несохранённый вопрос')
      await tabTo(fab, 'Shift+Tab')
      await expect(panel).toBeVisible()
      await page.keyboard.press('Shift+Tab')
      await expect(save).toBeFocused()
      const geometry = await save.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const overlay = document.querySelector('.companion-panel')
        const hits = [0.2, 0.5, 0.8].flatMap(y => [0.2, 0.5, 0.8].map(x => {
          const px = rect.left + rect.width * x
          const py = rect.top + rect.height * y
          const hit = document.elementFromPoint(px, py)
          return { x: px, y: py, clear: hit === el || el.contains(hit), hit: hit?.className ?? null }
        }))
        return { rect: rect.toJSON(), panel: overlay?.getBoundingClientRect().toJSON() ?? null, hits,
          active: document.activeElement === el, scrollY: window.scrollY,
          padding: getComputedStyle(document.getElementById('root')!).paddingBottom,
          scrollPadding: getComputedStyle(document.documentElement).scrollPaddingBottom }
      })
      return { geometry, fab, panel, save, input, reply }
    }
    const before = await exercise(true)
    const current = await exercise(false)
    console.log('J150-R2-01 geometry ' + JSON.stringify({ viewport, previousCss: before.geometry, currentCss: current.geometry }))
    await testInfo.attach('companion-hit-test', { body: JSON.stringify({ viewport, previousCss: before.geometry, currentCss: current.geometry }, null, 2), contentType: 'application/json' })
    expect(current.geometry.active).toBe(true)
    expect(current.geometry.hits.filter(hit => hit.clear), JSON.stringify(current.geometry)).toHaveLength(9)

    // The user can reopen the companion without losing its unsent question
    // or the deterministic answer. No external AI request is necessary.
    await expect(current.panel).toBeHidden()
    await page.keyboard.press('Tab')
    await expect(current.fab).toBeFocused()
    await page.keyboard.press('Space')
    await expect(current.panel).toBeVisible()
    await expect(current.input).toHaveValue('Несохранённый вопрос')
    await expect(current.panel.locator('.companion-msg.assistant').last()).toHaveText(current.reply)
    await tabTo(current.fab, 'Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(current.save).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/$/)
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Companion focus ' + viewport.width })]))
  })
}

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  for (const leaveFocus of [false, true]) {
    test('timer keyboard focus follows the primary action without stealing unrelated focus at ' + viewport.width + 'x' + viewport.height + (leaveFocus ? ' (unrelated focus)' : ' (primary focus)'), async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.clock.install()
      await page.goto('/#/brew/new')
      const title = 'Keyboard timer ' + viewport.width
      await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title)
      await page.getByLabel('Шаг 1: секунды').fill('30')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.getByText(title, { exact: true }).click()
      const main = page.getByRole('main')
      const start = main.getByRole('button', { name: 'Старт', exact: true })
      const pause = main.getByRole('button', { name: 'Пауза', exact: true })
      const resume = main.getByRole('button', { name: 'Продолжить', exact: true })
      const save = main.getByRole('button', { name: '📓 Записать в журнал', exact: true })
      const edit = main.getByRole('button', { name: '✏️ Изменить рецепт', exact: true })
      const tabTo = async (target: import('@playwright/test').Locator, key = 'Tab') => {
        await expect(target).toBeVisible()
        for (let i = 0; i < 80; i++) {
          if (await target.evaluate(el => el === document.activeElement)) break
          await page.keyboard.press(key)
        }
        await expect(target).toBeFocused()
      }
      await tabTo(start)
      await page.keyboard.press('Enter')
      await expect(pause).toBeVisible()
      await expect.soft(pause).toBeFocused({ timeout: 500 })
      await tabTo(pause)
      await page.clock.fastForward(1000)
      await page.keyboard.press('Space')
      await expect(resume).toBeVisible()
      await expect.soft(resume).toBeFocused({ timeout: 500 })
      await tabTo(resume)
      await page.keyboard.press('Enter')
      await expect(pause).toBeVisible()
      await expect.soft(pause).toBeFocused({ timeout: 500 })
      await tabTo(pause)
      // Exercise both focus paths at each viewport.
      if (leaveFocus) await tabTo(edit, 'Shift+Tab')
      await page.clock.fastForward(31_000)
      await expect(save).toBeVisible()
      if (leaveFocus) {
        await expect(edit).toBeFocused()
      } else {
        await expect.soft(save).toBeFocused({ timeout: 500 })
      }
      await tabTo(save)
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/#\/journal\//)
      const heading = main.getByRole('heading', { name: title, exact: true })
      await expect(heading).toBeVisible()
      await expect(heading).toBeFocused()
      const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
      expect(logs).toHaveLength(1)
      expect(logs[0]).toMatchObject({ title, durationS: 30 })
      expect(Object.hasOwn(logs[0], 'finalG')).toBe(false)
      expect(Object.hasOwn(logs[0], 'curve')).toBe(false)
    })
  }
}

// Exercise the real primary button with a held key rather than separate press()
// calls. Synthetic time advances the actual timer, not a mock measurement.
for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  const openKeyboardTimer = async (page: import('@playwright/test').Page, title: string) => {
    await page.setViewportSize(viewport)
    await page.clock.install()
    await page.goto('/#/brew/new')
    await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title)
    await page.getByLabel('Шаг 1: секунды').fill('30')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await page.getByText(title, { exact: true }).click()
    const main = page.getByRole('main')
    const start = main.getByRole('button', { name: 'Старт', exact: true })
    await expect(start).toBeVisible()
    for (let i = 0; i < 80; i++) {
      if (await start.evaluate(el => el === document.activeElement)) break
      await page.keyboard.press('Tab')
    }
    await expect(start).toBeFocused()
    const node = await start.elementHandle()
    if (!node) throw new Error('Primary button missing')
    const activeKey = await page.evaluate(() => 'brewmate.active-brew.v1:' + encodeURIComponent(decodeURIComponent(location.hash.slice('#/brew/'.length))))
    const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
    const draft = () => page.evaluate(key => localStorage.getItem(key), activeKey)
    const assertPrimary = async (label: string) => {
      const current = main.getByRole('button', { name: label, exact: true })
      await expect(current).toBeFocused()
      expect(await node.evaluate(el => el === document.activeElement && el.isConnected)).toBe(true)
      return current
    }
    return { main, activeKey, logs, draft, assertPrimary }
  }

  test('J152-01: Space started on Pause must not save a completed brew at ' + viewport.width + 'x' + viewport.height, async ({ page }) => {
    const title = 'Held Space ' + viewport.width
    const { logs, draft, assertPrimary } = await openKeyboardTimer(page, title)
    await page.keyboard.press('Enter')
    await assertPrimary('Пауза')
    await page.clock.fastForward(29_000)
    await assertPrimary('Пауза')
    await page.keyboard.down('Space')
    await assertPrimary('Пауза')
    await page.clock.fastForward(2_000)
    await assertPrimary('📓 Записать в журнал')
    const completed = await draft()
    expect(completed).not.toBeNull()
    expect(JSON.parse(completed!).status).toBe('done')
    await page.keyboard.up('Space')
    // A held pause gesture must never authorize the new save action.
    await expect.soft(page).toHaveURL(/#\/brew\/[^/]+$/, { timeout: 500 })
    expect.soft(await logs()).toEqual([])
    expect(await draft()).toBe(completed)
    const save = await assertPrimary('📓 Записать в журнал')
    await expect(save).toBeInViewport()
    const hit = await save.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const points = [0.2, 0.5, 0.8].flatMap(y => [0.2, 0.5, 0.8].map(x => {
        const node = document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y)
        return { clear: node === el || el.contains(node), target: node?.className ?? null }
      }))
      return { rect: rect.toJSON(), points }
    })
    console.log('J152-03 focused save geometry ' + JSON.stringify({ viewport, ...hit }))
    // At least the center must be unobscured; all nine sample points
    // are recorded for diagnostics. This is not a full overlay audit.
    expect(hit.points[4].clear, JSON.stringify(hit)).toBe(true)
    // A fresh Space press still has native activation semantics.
    await page.keyboard.press('Space')
    await expect(page).toHaveURL(/#\/journal\//)
    const stored = await logs()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ title, durationS: 30 })
    expect(Object.hasOwn(stored[0], 'finalG')).toBe(false)
    expect(Object.hasOwn(stored[0], 'curve')).toBe(false)
    expect(await draft()).toBeNull()
  })

  test('J152-02: repeated Enter keydown cannot activate a different timer action at ' + viewport.width + 'x' + viewport.height, async ({ page }) => {
    const { logs, draft, assertPrimary } = await openKeyboardTimer(page, 'Held Enter ' + viewport.width)
    await page.keyboard.down('Enter')
    await assertPrimary('Пауза')
    await page.keyboard.down('Enter')
    // No keyup yet: the second keydown has repeat=true.
    await expect.soft(page.getByRole('button', { name: 'Пауза', exact: true })).toBeFocused({ timeout: 500 })
    expect(JSON.parse((await draft())!).status).toBe('run')
    await page.keyboard.down('Enter')
    await assertPrimary('Пауза')
    await page.keyboard.up('Enter')
    await page.keyboard.press('Enter')
    await assertPrimary('Продолжить')
    expect(JSON.parse((await draft())!).status).toBe('pause')
    await page.keyboard.down('Enter')
    await assertPrimary('Пауза')
    await page.keyboard.down('Enter')
    await assertPrimary('Пауза')
    await page.keyboard.up('Enter')
    expect(JSON.parse((await draft())!).status).toBe('run')
    // Holding Space on an unchanged action still performs exactly one
    // native activation, on release, not on a repeated keydown.
    await page.keyboard.down('Space')
    await page.keyboard.down('Space')
    await assertPrimary('Пауза')
    await page.keyboard.up('Space')
    await assertPrimary('Продолжить')
    expect(JSON.parse((await draft())!).status).toBe('pause')
    expect(await logs()).toEqual([])
  })
}

test('integrated timer: queued save stays disabled, failed write preserves draft, fresh keyboard retry saves once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.clock.install()
  await page.goto('/#/brew/new')
  const title = 'Queued keyboard timer'
  await page.getByRole('textbox', { name: 'Название', exact: true }).fill(title)
  await page.getByLabel('Шаг 1: секунды').fill('30')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByText(title, { exact: true }).click()
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(31_000)
  const save = main.getByRole('button', { name: '📓 Записать в журнал', exact: true })
  const reset = main.getByRole('button', { name: 'Ещё раз', exact: true })
  await expect(save).toBeEnabled()
  const activeKey = await page.evaluate(() => 'brewmate.active-brew.v1:' + encodeURIComponent(decodeURIComponent(location.hash.slice('#/brew/'.length))))
  const draft = () => page.evaluate(key => localStorage.getItem(key), activeKey)
  const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
  const completed = await draft()
  expect(completed).not.toBeNull()
  expect(JSON.parse(completed!).status).toBe('done')
  const lockName = 'brewmate:journal-mutation:v1'
  await page.evaluate(name => new Promise<void>(resolve => {
    void navigator.locks.request(name, async () => {
      resolve()
      await new Promise<void>(done => window.addEventListener('release-timer-save', () => done(), { once: true }))
    })
  }), lockName)
  try {
    await page.evaluate(() => {
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key === 'brewmate.logs.v1' && sessionStorage.getItem('__timer_fail_write') === '1') {
          throw new DOMException('synthetic write failure', 'QuotaExceededError')
        }
        return original.call(this, key, value)
      }
      sessionStorage.setItem('__timer_fail_write', '1')
    })
    await save.focus()
    await page.keyboard.down('Enter')
    await expect(save).toBeDisabled()
    await expect(reset).toBeDisabled()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect.poll(() => page.evaluate(async name =>
      (await navigator.locks.query()).pending?.filter(lock => lock.name === name).length ?? 0, lockName)).toBe(1)
    expect(await logs()).toEqual([])
    expect(await draft()).toBe(completed)
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('release-timer-save')))
  }
  await expect(main.getByText(/Не удалось сохранить чашку в журнал/)).toBeVisible()
  await expect(save).toBeEnabled()
  await expect(reset).toBeEnabled()
  expect(await logs()).toEqual([])
  expect(await draft()).toBe(completed)
  await page.evaluate(() => sessionStorage.removeItem('__timer_fail_write'))
  await save.focus()
  await page.keyboard.press('Space')
  await expect(page).toHaveURL(/#\/journal\//)
  await expect.poll(logs).toHaveLength(1)
  expect((await logs())[0]).toMatchObject({ title, durationS: 30 })
  await expect.poll(draft).toBeNull()
})
