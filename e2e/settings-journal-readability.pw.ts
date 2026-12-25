import { expect, test, type Locator } from '@playwright/test'

async function inputContrast(input: Locator, placeholder = false) {
  return input.evaluate((el, placeholder) => {
    const channel = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number)
    const style = getComputedStyle(el)
    const fg = placeholder ? getComputedStyle(el, '::placeholder') : style
    const fore = channel(fg.color), back = channel(style.backgroundColor)
    const opacity = Number(fg.opacity || 1) * (fore[3] ?? 1)
    if (fore.length < 3 || back.length < 3 || (back[3] ?? 1) !== 1) throw new Error('Expected an opaque RGB input background')
    const mix = fore.slice(0, 3).map((v, i) => v * opacity + back[i] * (1 - opacity))
    const y = (rgb: number[]) => rgb.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0)
    const a = y(mix), b = y(back.slice(0, 3))
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
  }, placeholder)
}

async function linkContrast(link: Locator) {
  return link.evaluate(el => {
    const channel = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number)
    const fore = channel(getComputedStyle(el).color)
    const back = channel(getComputedStyle(document.body).backgroundColor)
    if (fore.length < 3 || back.length < 3 || (fore[3] ?? 1) !== 1 || (back[3] ?? 1) !== 1)
      throw new Error('Expected opaque RGB link and page background colors')
    const y = (rgb: number[]) => rgb.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0)
    const a = y(fore.slice(0, 3)), b = y(back.slice(0, 3))
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
  })
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [320, 390]) {
    test.describe(`${colorScheme} / ${width}px`, () => {
      test.use({ colorScheme, serviceWorkers: 'block', viewport: { width, height: 780 } })
      test('journal search and server setup stay readable without writing data', async ({ baseURL, context, page, request }) => {
        expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
        if (!baseURL) throw new Error('Missing local Playwright server URL')
        const appOrigin = new URL(baseURL).origin
        // The app defaults to an explicit dark theme; browser emulation alone
        // does not change application tokens.
        const applyTheme = async () => {
          const root = page.locator('html[data-bmux]')
          await root.evaluate((el, theme) => el.setAttribute('data-theme', theme), colorScheme)
          // The palette must follow the theme attribute; native color-scheme is asserted in the link test below.
          expect(await root.evaluate(el => getComputedStyle(el).getPropertyValue('--bmux-bg').trim().toLowerCase()))
            .toBe(colorScheme === 'light' ? '#f7f6f2' : '#141b17')
        }
        await context.route('**/*', route =>
          new URL(route.request().url()).origin === appOrigin ? route.continue() : route.abort())
        const cups = Array.from({ length: 33 }, (_, i) => ({
          id: 'readability-' + i, title: i === 0 ? 'Старая проба' : 'Свежая чашка ' + i,
          recipeId: 'recipe', beanId: 'bean', method: 'v60', doseG: 15, waterG: 250,
          tempC: 93, durationS: 90, startedAt: i + 1, createdAt: i + 10, steps: [],
        }))
        await page.addInitScript(cups => localStorage.setItem('brewmate.logs.v1', JSON.stringify(cups)), cups)
        await page.goto('/#/journal')
        await applyTheme()
        await expect(page.getByRole('heading', { name: 'Журнал', exact: true })).toBeVisible()
        const filter = page.getByLabel('Поиск по журналу')
        expect.soft(await inputContrast(filter, true), 'journal placeholder contrast').toBeGreaterThanOrEqual(4.5)
        await filter.fill('Свежая чашка')
        await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
        const picker = page.getByLabel('Поиск чашек для сравнения')
        await picker.fill('Старая проба')
        expect.soft(await inputContrast(picker), 'typed comparison search contrast').toBeGreaterThanOrEqual(4.5)
        await expect(page.getByRole('option', { name: /Старая проба/ }).first()).toHaveCount(1)
        await expect(filter).toHaveValue('Свежая чашка')
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await page.goto('/#/settings')
        await applyTheme()
        const summary = page.getByText('Настроить свой сервер', { exact: true })
        const url = page.getByLabel('Адрес проекта Supabase')
        await expect(url).toBeHidden()
        await summary.click()
        await expect(url).toBeVisible()
        expect.soft(await inputContrast(url, true), 'server address placeholder contrast').toBeGreaterThanOrEqual(4.5)
        const box = await url.boundingBox()
        expect.soft(box?.height ?? 0, 'server address touch target (px)').toBeGreaterThanOrEqual(44)
        await url.fill('https://example.invalid')
        await summary.click()
        await expect(url).toBeHidden()
        await summary.click()
        await expect(url).toHaveValue('https://example.invalid')
        expect(await page.evaluate(() => localStorage.getItem('brewmate.sync.v1'))).toBeNull()
        expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(JSON.stringify(cups))
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      })

      test('bare link follows the active theme color-scheme and stays readable', async ({ page }) => {
        await page.goto('/#/cupping')
        const root = page.locator('html[data-bmux]')
        await root.evaluate((el, theme) => el.setAttribute('data-theme', theme), colorScheme)
        const link = page.getByRole('link', { name: 'Методика SCA', exact: true })
        await expect(link).toBeVisible()
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(colorScheme)
        expect.soft(await linkContrast(link), 'CVA method link contrast').toBeGreaterThanOrEqual(4.5)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      })
    })
  }
}


for (const theme of ['light','dark'] as const) for (const width of [320,390,1024]) {
  test(`file transfer first · ${theme} · ${width}px`, async ({ page, context, baseURL }, info) => {
    await page.setViewportSize({width,height:width===320?568:844})
    await context.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort())
    await page.goto('/#/settings')
    await page.locator('html[data-bmux]').evaluate((el,t) => el.setAttribute('data-theme',t),theme)
    await page.screenshot({ path:info.outputPath('settings.png'), fullPage:true })
    const copy = page.getByRole('region',{name:'Резервная копия',exact:true})
    const sync = page.getByRole('region',{name:'Ручная синхронизация',exact:true})
    await expect(copy.getByRole('heading',{name:'Копия файлом'})).toBeVisible()
    await expect(copy).toContainText(/зерно/i)
    await expect(copy).toContainText(/кофемолк/i)
    await expect(copy.getByRole('button',{name:'Загрузить из файла',exact:true})).toHaveAccessibleDescription(/объединяет.*удаления/i)
    await expect(sync).toContainText('Для продвинутых')
    await expect(sync).toContainText(/Нет сервера.*копию файлом/)
    await expect(sync.getByLabel('Адрес проекта Supabase')).toBeHidden()
    const summary = sync.getByText('Настроить свой сервер',{exact:true})
    for (const control of [copy.getByRole('button',{name:'Скачать копию',exact:true}),copy.getByRole('button',{name:'Загрузить из файла',exact:true}),summary]) {
      await control.scrollIntoViewIfNeeded()
      expect(await control.evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
    await summary.click()
    await expect(sync.getByText(/Для сохранения заполните адрес проекта, публичный ключ и код/)).toBeVisible()
    await expect(sync.getByRole('button',{name:'Сохранить настройки'})).toBeDisabled()
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.sync.v1'))).toBeNull()
  })
}
