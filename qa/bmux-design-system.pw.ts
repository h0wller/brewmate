import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const fixture = '/src/ui/fixtures/index.html'
const title = 'Дизайн-система BrewMate'
const primary = (page: Page) => page.getByRole('button', { name: 'Проверить поля' })
const field = (page: Page) => page.getByRole('textbox', { name: 'Название чашки' })
const root = (page: Page) => page.locator('[data-bmux]')
const theme = (page: Page, name: string) => page.getByRole('group', { name: 'Тема' }).getByRole('radio', { name })
const density = (page: Page, name: string) => page.getByRole('group', { name: 'Плотность' }).getByRole('radio', { name })

test.beforeEach(async ({ context, baseURL }) => {
  const unexpected: string[] = []
  const writes: string[] = []
  await context.exposeBinding('__bmuxReportWrite', (_source, event: string) => { writes.push(event) })
  await context.exposeBinding('__bmuxHostTrace', () => ({ unexpected: [...unexpected], writes: [...writes] }))
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === baseURL && !/^\/api(?:\/|$)/.test(url.pathname)) return route.continue()
    unexpected.push(url.toString())
    return route.abort()
  })
  await context.addInitScript(() => {
    const calls: string[] = []
    Object.defineProperty(globalThis, '__bmuxWrites', { value: calls })
    const record = (event: string) => {
      calls.push(event)
      void (globalThis as unknown as { __bmuxReportWrite(value: string): Promise<void> }).__bmuxReportWrite(event)
    }
    for (const n of ['setItem', 'removeItem', 'clear'] as const) {
      const original = Storage.prototype[n] as (...args: string[]) => unknown
      Object.defineProperty(Storage.prototype, n, {
        configurable: true, writable: true,
        value(this: Storage, ...args: string[]) {
          record('Storage.' + n)
          return Reflect.apply(original, this, args)
        },
      })
    }
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (...args) {
      record('IndexedDB.open')
      return Reflect.apply(open, this, args)
    }
    const deleteDatabase = IDBFactory.prototype.deleteDatabase
    IDBFactory.prototype.deleteDatabase = function (...args) {
      record('IndexedDB.deleteDatabase')
      return Reflect.apply(deleteDatabase, this, args)
    }
    const register = ServiceWorkerContainer.prototype.register
    ServiceWorkerContainer.prototype.register = function (...args) {
      record('ServiceWorker.register')
      return Reflect.apply(register, this, args)
    }
  })
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    const allowed = new URL(baseURL!)
    if (url.host === allowed.host && !/^\/api(?:\/|$)/.test(url.pathname)) {
      socket.connectToServer()
    } else {
      unexpected.push(socket.url())
      void socket.close()
    }
  })
})

test.afterEach(async ({ page }) => {
  if (new URL(page.url()).protocol !== 'http:') return
  const result = await page.evaluate(async () => {
    const instrumented = globalThis as unknown as {
      __bmuxWrites: string[]
      __bmuxHostTrace(): Promise<{ unexpected: string[], writes: string[] }>
    }
    return {
      calls: instrumented.__bmuxWrites,
      trace: await instrumented.__bmuxHostTrace(),
      local: localStorage.length,
      session: sessionStorage.length,
      databases: await indexedDB.databases(),
      workers: (await navigator.serviceWorker.getRegistrations()).length,
    }
  })
  expect(result).toEqual({ calls: [], trace: { unexpected: [], writes: [] }, local: 0, session: 0, databases: [], workers: 0 })
})

async function open(page: Page) {
  expect((await page.goto(fixture))?.ok()).toBe(true)
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
}

async function token(page: Page, name: string) {
  return root(page).evaluate((element, prop) => getComputedStyle(element).getPropertyValue(prop).trim().toUpperCase(), name)
}

function luminance(color: string) {
  const channels = color.match(/[0-9a-f]{2}/gi)!.map(c => {
    const v = parseInt(c, 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function contrast(a: string, b: string) {
  const [min, max] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (max + 0.05) / (min + 0.05)
}

test('Системная тема реагирует на ОС, ручной режим и плотность не сбрасывают форму', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page)
  await expect(theme(page, 'Системная')).toBeChecked()
  expect(await token(page, '--bmux-bg')).toBe('#F7F6F2')
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await token(page, '--bmux-bg')).toBe('#141B17')
  await field(page).fill('Проба — V60')
  await theme(page, 'Светлая').check()
  await expect(root(page)).toHaveAttribute('data-theme', 'light')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await token(page, '--bmux-bg')).toBe('#F7F6F2')
  await density(page, 'Профессиональная').check()
  await expect(root(page)).toHaveAttribute('data-density', 'compact')
  await expect(field(page)).toHaveValue('Проба — V60')
  await page.reload()
  await expect(theme(page, 'Системная')).toBeChecked()
  await expect(density(page, 'Повседневная')).toBeChecked()
  await expect(field(page)).toHaveValue('')
  expect(await token(page, '--bmux-bg')).toBe('#141B17')
})

test('Тема и плотность меняются без размонтирования элементов и потери фокуса', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page)
  const name = field(page)
  const original = await name.elementHandle()
  await name.fill('Сохранить фокус')
  await expect(name).toBeFocused()
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await token(page, '--bmux-bg')).toBe('#141B17')
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('Сохранить фокус')

  await theme(page, 'Системная').focus()
  await page.keyboard.press('ArrowRight')
  await expect(theme(page, 'Светлая')).toBeFocused()
  await expect(theme(page, 'Светлая')).toBeChecked()
  expect(await token(page, '--bmux-bg')).toBe('#F7F6F2')
  await page.keyboard.press('ArrowRight')
  await expect(theme(page, 'Тёмная')).toBeFocused()
  await expect(theme(page, 'Тёмная')).toBeChecked()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(theme(page, 'Тёмная')).toBeFocused()
  expect(await token(page, '--bmux-bg')).toBe('#141B17')
  await density(page, 'Повседневная').focus()
  await page.keyboard.press('ArrowRight')
  await expect(density(page, 'Профессиональная')).toBeFocused()
  await expect(density(page, 'Профессиональная')).toBeChecked()
  await expect(root(page)).toHaveAttribute('data-density', 'compact')
  await expect(name).toHaveValue('Сохранить фокус')
  expect(await name.evaluate((element, before) => element === before, original)).toBe(true)
  await original?.dispose()
})

for (const t of ['Светлая', 'Тёмная']) {
  test(`${t}: кнопки 12 px, поля 8 px`, async ({ page }) => {
    await open(page)
    await theme(page, t).check()
    for (const button of await page.getByRole('button').all()) {
      expect(await button.evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('12px')
    }
    expect(await field(page).evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('8px')
  })
}

test('Клавиатура, обозначение фокуса, проверка и обратная связь без записи', async ({ page }) => {
  await open(page)
  const system = theme(page, 'Системная')
  await system.focus()
  await page.keyboard.press('ArrowRight')
  const light = theme(page, 'Светлая')
  await expect(light).toBeFocused()
  await expect(light).toBeChecked()
  const focusIndicator = await light.evaluate(el => {
    // An indicator may be painted on either the input or its wrapping label.
    return [el, ...(el instanceof HTMLInputElement ? Array.from(el.labels ?? []) : [])].some(node => {
      const style = getComputedStyle(node)
      return (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1) || style.boxShadow !== 'none'
    })
  })
  expect(focusIndicator).toBe(true)
  await field(page).focus()
  await page.keyboard.press('Tab')
  await expect(primary(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field(page)).toBeFocused()
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('alert')).toHaveText('Введите название чашки.')
  await expect(field(page)).toHaveAccessibleDescription(/Введите название чашки\./)
  await field(page).fill('Проба')
  await field(page).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Данные примера готовы.' })).toBeVisible()
  await expect(field(page)).not.toHaveAttribute('aria-invalid', 'true')
  for (const example of ['Ошибка', 'Загрузка', 'Нет сети', 'Пока пусто']) {
    await expect(page.getByText(example, { exact: true }).first()).toBeVisible()
  }
  await expect(page.getByRole('button', { name: 'Недоступно' })).toBeDisabled()
})

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`${width} px: обе темы и плотности без прокрутки по горизонтали, цели 44/48`, async ({ page }) => {
    await page.setViewportSize({ width, height: 920 })
    await open(page)
    for (const t of ['Светлая', 'Тёмная']) {
      await theme(page, t).check()
      for (const d of ['Повседневная', 'Профессиональная']) {
        await density(page, d).check()
        const dimensions = await page.evaluate(() => ({
          viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth,
        }))
        expect(dimensions.document).toBe(dimensions.viewport)
        for (const c of [primary(page), field(page), ...await page.getByRole('radio').all()]) {
          const box = await c.evaluate(el => {
            const target = el instanceof HTMLInputElement && el.type === 'radio' ? el.labels?.[0] ?? el : el
            const r = target.getBoundingClientRect()
            return { width: r.width, height: r.height, x: r.x, right: r.right }
          })
          expect(box.width).toBeGreaterThanOrEqual(44)
          expect(box.height).toBeGreaterThanOrEqual(44)
          expect(box.x).toBeGreaterThanOrEqual(0)
          expect(box.right).toBeLessThanOrEqual(width)
        }
        expect((await primary(page).boundingBox())?.height).toBeGreaterThanOrEqual(48)
      }
    }
  })
}

for (const t of ['Светлая', 'Тёмная']) {
  for (const d of ['Повседневная', 'Профессиональная']) {
    test(`${t} / ${d}: 200% zoom, 200% текст и reduced motion`, async ({ page }) => {
      await page.setViewportSize({ width: 640, height: 960 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await open(page)
      await theme(page, t).check()
      await density(page, d).check()
      const checkGeometry = async (width: number) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        for (const control of [primary(page), field(page), ...await page.getByRole('radio').all()]) {
          await expect(control).toBeVisible()
          const box = await control.evaluate(el => {
            const target = el instanceof HTMLInputElement && el.type === 'radio' ? el.labels?.[0] ?? el : el
            const rect = target.getBoundingClientRect()
            return { left: rect.left, right: rect.right, width: rect.width, height: rect.height }
          })
          expect(box.left).toBeGreaterThanOrEqual(0)
          expect(box.right).toBeLessThanOrEqual(width)
          expect(box.width).toBeGreaterThanOrEqual(44)
          expect(box.height).toBeGreaterThanOrEqual(44)
        }
        expect(await root(page).evaluate(el => el.getAnimations({ subtree: true }).filter(x => x.playState === 'running').length)).toBe(0)
      }
      await root(page).evaluate(el => { (el as HTMLElement).style.zoom = '2' })
      await checkGeometry(640)
      await page.setViewportSize({ width: 320, height: 920 })
      await root(page).evaluate(el => { (el as HTMLElement).style.zoom = '' })
      const before = await root(page).evaluate(el => parseFloat(getComputedStyle(el).fontSize))
      await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
      expect(await root(page).evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBe(before * 2)
      await checkGeometry(320)
      await field(page).fill('Проба — V60')
      await field(page).press('Enter')
      await expect(page.getByRole('status')).toHaveText('Данные примера готовы.')
    })
  }
}

for (const t of ['Светлая', 'Тёмная']) {
  test(`${t}: axe, контраст подписей и маркера выбранной темы`, async ({ page }) => {
    await open(page)
    await theme(page, t).check()
    const accent = await token(page, '--bmux-accent')
    const onAccent = await token(page, '--bmux-on-accent')
    expect(accent).toBe(t === 'Светлая' ? '#315C43' : '#A9C9A6')
    expect(onAccent).toBe(t === 'Светлая' ? '#FFFFFF' : '#17261B')
    expect(contrast(accent, onAccent)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(accent, await token(page, '--bmux-bg'))).toBeGreaterThanOrEqual(3)
    const marker = await theme(page, t).evaluate(el => {
      const label = (el as HTMLInputElement).labels?.[0]
      if (!label) throw new Error('Missing native radio label')
      const css = getComputedStyle(label)
      const toHex = (rgb: string) => '#' + rgb.match(/\d+/g)!.slice(0, 3).map(n => (+n).toString(16).padStart(2, '0')).join('')
      return { border: toHex(css.borderTopColor), fill: toHex(css.backgroundColor), width: parseFloat(css.borderTopWidth) }
    })
    expect(marker.width).toBeGreaterThanOrEqual(1)
    expect(contrast(marker.border, marker.fill)).toBeGreaterThanOrEqual(3)
    const buttonColors = await primary(page).evaluate(el => {
      const css = getComputedStyle(el)
      return [css.color, css.backgroundColor].map(rgb => '#' + rgb.match(/\d+/g)!.slice(0, 3).map(n => (+n).toString(16).padStart(2, '0')).join(''))
    })
    expect(contrast(buttonColors[0], buttonColors[1])).toBeGreaterThanOrEqual(4.5)
    const report = await new AxeBuilder({ page }).analyze()
    expect(report.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([])
  })
}
