import { expect, test, type Locator } from '@playwright/test'

const oldConfig = {
  provider: 'qwen',
  baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  apiKey: 'sk-old-secret',
  model: 'qwen-vl-max',
}

async function inputContrast(input: Locator) {
  return input.evaluate(el => {
    const channel = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number)
    const style = getComputedStyle(el)
    const fore = channel(style.color), back = channel(style.backgroundColor)
    if (fore.length < 3 || back.length < 3 || (fore[3] ?? 1) !== 1 || (back[3] ?? 1) !== 1) {
      throw new Error('Expected opaque RGB input colors')
    }
    const y = (rgb: number[]) => rgb.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0)
    const a = y(fore.slice(0, 3)), b = y(back.slice(0, 3))
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
  })
}

test.use({ serviceWorkers: 'block' })

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [320, 390]) {
    test.describe(`${colorScheme} / ${width}px`, () => {
      test.use({ colorScheme, viewport: { width, height: 780 } })

      test('safe key reset, honest copy, keyboard actions and cancel/remove flows', async ({ page }) => {
        const apiHeaders = {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'authorization,content-type',
          'access-control-allow-methods': 'POST,OPTIONS',
          'content-type': 'application/json',
        }
        const posts: Array<{ url: string; auth?: string; body: string | null }> = []
        let responseMode: 'success' | 'error' = 'success'
        await page.route('**/chat/completions', async route => {
          const req = route.request()
          if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: apiHeaders })
          posts.push({ url: req.url(), auth: req.headers()['authorization'], body: req.postData() })
          if (responseMode === 'error') {
            return route.fulfill({
              status: 401, headers: apiHeaders,
              body: JSON.stringify({ error: { message: 'RAW_ERROR_SENTINEL sk-base-new' }, echo: 'sk-base-new' }),
            })
          }
          return route.fulfill({
            status: 200, headers: apiHeaders,
            body: JSON.stringify({ choices: [{ message: { content: 'RAW_SERVICE_SENTINEL' } }], echo: 'sk-gemini-new' }),
          })
        })

        const applyTheme = async () => {
          const root = page.locator('html[data-bmux]')
          await root.evaluate((el, theme) => el.setAttribute('data-theme', theme), colorScheme)
          expect(await root.evaluate(el => getComputedStyle(el).getPropertyValue('--bmux-bg').trim().toLowerCase()))
            .toBe(colorScheme === 'light' ? '#f7f6f2' : '#141b17')
        }
        const stored = () => page.evaluate(() => localStorage.getItem('brewmate.ai.v1'))
        const status = page.locator('.ai-status')

        await page.goto('/#/settings')
        await page.evaluate(cfg => localStorage.setItem('brewmate.ai.v1', JSON.stringify(cfg)), oldConfig)
        await page.goto('/#/ai')
        await applyTheme()
        await expect(page.getByRole('heading', { name: 'Расширенные настройки AI', exact: true })).toBeVisible()

        const brewmateMode = page.getByRole('radio', { name: 'BrewMate, без своего ключа', exact: true })
        const ownMode = page.getByRole('radio', { name: 'Свой провайдер', exact: true })
        const keyInput = page.getByLabel('API-ключ', { exact: true })
        const urlInput = page.getByLabel('Base URL', { exact: true })
        const testButton = page.getByRole('button', { name: 'Проверить подключение', exact: true })
        const saveButton = page.getByRole('button', { name: 'Сохранить', exact: true })

        await expect(ownMode).toBeChecked()
        await expect(keyInput).toHaveAttribute('type', 'password')
        await expect(keyInput).toHaveValue(oldConfig.apiKey)
        await expect(testButton).toBeEnabled()
        expect(posts).toHaveLength(0)

        const initialText = await page.locator('body').innerText()
        expect(initialText.toLowerCase()).not.toMatch(/free|бесплатн|снимает .*лимит|без лимита/)
        await expect(page.locator('.ai-settings')).toContainText('Фото пачки уйдёт туда же')
        await expect(page.locator('.ai-settings')).toContainText('свой ключ их не отменяет')
        await expect(page.locator('.ai-settings')).toContainText('это не проверка распознавания фото')
        await expect(page.locator('.ai-settings .lotChips')).toHaveCount(0)
        expect(await page.locator('.ai-settings input:not([type="radio"])').count()).toBe(3)
        for (const input of [keyInput, urlInput, page.getByLabel('Модель', { exact: true })]) {
          expect.soft(await inputContrast(input), 'input contrast').toBeGreaterThanOrEqual(4.5)
          const box = await input.boundingBox()
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)

        // Provider list is a normal vertical radio list, without free promises.
        const providerRadios = page.locator('.ai-settings input[name$="-provider"]')
        await expect(providerRadios).toHaveCount(5)
        expect(await page.locator('.ai-settings .ai-group').nth(1).innerText()).not.toMatch(/free/i)
        const providerBoxes = await providerRadios.evaluateAll(inputs => inputs.map(input => {
          const r = input.closest('label')!.getBoundingClientRect()
          return { x: r.x, y: r.y, width: r.width, height: r.height }
        }))
        for (let i = 0; i < providerBoxes.length; i++) {
          const box = providerBoxes[i]
          expect(box.height).toBeGreaterThanOrEqual(44)
          expect(box.x).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width).toBeLessThanOrEqual(width)
          if (i > 0) expect(box.y).toBeGreaterThan(providerBoxes[i - 1].y)
        }

        // Changing provider clears the old key and blocks testing until a new key is entered.
        await page.getByRole('radio', { name: 'Gemini', exact: true }).check()
        await expect(keyInput).toHaveValue('')
        await expect(testButton).toBeDisabled()
        await expect(saveButton).toBeDisabled()
        await expect(status).toContainText('введи API-ключ заново')
        expect(posts).toHaveLength(0)

        await keyInput.fill('sk-gemini-new')
        await expect(testButton).toBeEnabled()
        await testButton.focus()
        await expect(testButton).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(status).toContainText('Подключение работает')
        expect(posts).toHaveLength(1)
        expect(posts[0]).toMatchObject({
          url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
          auth: 'Bearer sk-gemini-new',
        })
        expect(posts[0].body).not.toContain('sk-old-secret')
        let pageText = await page.locator('body').innerText()
        for (const forbidden of ['RAW_SERVICE_SENTINEL', 'sk-gemini-new', 'sk-old-secret']) {
          expect(pageText).not.toContain(forbidden)
        }

        // Changing the address also clears the key and prevents requests to the new URL.
        await urlInput.fill('https://new.example.test/v1')
        await expect(keyInput).toHaveValue('')
        await expect(testButton).toBeDisabled()
        await expect(status).toContainText('введи API-ключ заново')
        expect(posts).toHaveLength(1)

        await keyInput.fill('sk-base-new')
        await expect(testButton).toBeEnabled()
        responseMode = 'error'
        await testButton.focus()
        await page.keyboard.press('Enter')
        await expect(status).toContainText('Сервис отклонил ключ или доступ (код 401)')
        expect(posts).toHaveLength(2)
        expect(posts[1]).toMatchObject({
          url: 'https://new.example.test/v1/chat/completions',
          auth: 'Bearer sk-base-new',
        })
        expect(posts[1].body).not.toContain('sk-old-secret')
        pageText = await page.locator('body').innerText()
        for (const forbidden of ['RAW_ERROR_SENTINEL', 'sk-base-new', 'sk-old-secret']) {
          expect(pageText).not.toContain(forbidden)
        }

        // Until Save is pressed, the active profile is unchanged; Cancel keeps the previous profile.
        expect(await stored()).toBe(JSON.stringify(oldConfig))
        await page.getByRole('button', { name: 'Отмена', exact: true }).click()
        await expect.poll(() => new URL(page.url()).hash).toBe('#/settings')
        expect(await stored()).toBe(JSON.stringify(oldConfig))

        // Returning to BrewMate mode keeps the profile until explicit removal, then clears the key.
        await page.goto('/#/ai')
        await applyTheme()
        await expect(ownMode).toBeChecked()
        await brewmateMode.check()
        await expect(brewmateMode).toBeChecked()
        await expect(page.locator('.ai-settings')).toContainText('Фото пачки отправляется на сервер BrewMate')
        await expect(page.locator('.ai-settings')).toContainText('Локальное чтение этикетки на устройстве')
        await expect(status).toHaveText('')
        expect(await stored()).toBe(JSON.stringify(oldConfig))
        expect(posts).toHaveLength(2)
        const removeButton = page.getByRole('button', { name: 'Убрать свой ключ (вернуться к BrewMate)', exact: true })
        await expect(removeButton).toBeVisible()
        await removeButton.click()
        await expect.poll(() => new URL(page.url()).hash).toBe('#/settings')
        expect(await stored()).toBeNull()
        expect(posts).toHaveLength(2)

        await page.goto('/#/ai')
        await applyTheme()
        await expect(brewmateMode).toBeChecked()
        await expect(page.getByLabel('API-ключ', { exact: true })).toHaveCount(0)
        await expect(removeButton).toHaveCount(0)
        await expect(page.locator('.ai-settings')).toContainText('BrewMate, без своего ключа')
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)

        // Fresh own-provider setup: Save is keyboard accessible; nothing is written or sent before it.
        await ownMode.check()
        await expect(page.locator('.ai-settings input[name$="-provider"]')).toHaveCount(5)
        await page.getByLabel('API-ключ', { exact: true }).fill('sk-save-key')
        await expect(saveButton).toBeEnabled()
        expect(await stored()).toBeNull()
        await saveButton.focus()
        await expect(saveButton).toBeFocused()
        await page.keyboard.press('Enter')
        await expect.poll(() => new URL(page.url()).hash).toBe('#/settings')
        expect(await stored()).not.toBeNull()
        expect(JSON.parse((await stored())!)).toEqual({
          provider: 'qwen',
          baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
          model: 'qwen-vl-max',
          apiKey: 'sk-save-key',
        })
        expect(posts).toHaveLength(2)
      })
    })
  }
}

test.describe('invalid Base URL before Test and Save', () => {
  test.use({ viewport: { width: 320, height: 780 }, colorScheme: 'light' })

  test('shows a short error next to Base URL without sending or saving', async ({ page }) => {
    const apiHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'POST,OPTIONS',
      'content-type': 'application/json',
    }
    const posts: string[] = []
    await page.route('**/chat/completions', async route => {
      const req = route.request()
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: apiHeaders })
      posts.push(req.url())
      return route.fulfill({
        status: 200, headers: apiHeaders,
        body: JSON.stringify({ choices: [{ message: { content: 'OK' } }] }),
      })
    })

    await page.goto('/#/settings')
    await page.evaluate(cfg => localStorage.setItem('brewmate.ai.v1', JSON.stringify(cfg)), oldConfig)
    await page.goto('/#/ai')
    await expect(page.getByRole('heading', { name: 'Расширенные настройки AI', exact: true })).toBeVisible()

    const stored = () => page.evaluate(() => localStorage.getItem('brewmate.ai.v1'))
    const keyInput = page.getByLabel('API-ключ', { exact: true })
    const urlInput = page.getByLabel('Base URL', { exact: true })
    const testButton = page.getByRole('button', { name: 'Проверить подключение', exact: true })
    const saveButton = page.getByRole('button', { name: 'Сохранить', exact: true })
    const urlError = page.locator('.ai-field-error')

    await urlInput.fill('not-a-url')
    await keyInput.fill('sk-invalid-key')
    await expect(testButton).toBeEnabled()
    await expect(saveButton).toBeEnabled()
    expect(await stored()).toBe(JSON.stringify(oldConfig))

    await testButton.click()
    await expect(urlError).toBeVisible()
    await expect(urlError).toHaveText('Укажи корректный Base URL: https://… или http://…')
    await expect(urlError).toHaveAttribute('role', 'alert')
    await expect(urlInput).toHaveAttribute('aria-invalid', 'true')
    const errorId = await urlError.getAttribute('id')
    expect(errorId).toBeTruthy()
    await expect(urlInput).toHaveAttribute('aria-describedby', errorId!)
    const [inputBox, errorBox] = await Promise.all([urlInput.boundingBox(), urlError.boundingBox()])
    expect((inputBox?.x ?? -1) + (inputBox?.width ?? 0)).toBeLessThanOrEqual(320)
    expect((errorBox?.x ?? -1) + (errorBox?.width ?? 0)).toBeLessThanOrEqual(320)
    expect(errorBox!.y).toBeGreaterThanOrEqual(inputBox!.y + inputBox!.height - 1)
    expect(errorBox!.y - (inputBox!.y + inputBox!.height)).toBeLessThanOrEqual(24)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
    expect(posts).toHaveLength(0)
    expect(await stored()).toBe(JSON.stringify(oldConfig))
    await expect(page.locator('.ai-status')).toHaveText('')

    await saveButton.click()
    await expect(urlError).toBeVisible()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/ai')
    expect(posts).toHaveLength(0)
    expect(await stored()).toBe(JSON.stringify(oldConfig))

    // Another malformed scheme is rejected too; Cancel keeps the old profile.
    await urlInput.fill('ftp://example.test/v1')
    await keyInput.fill('sk-invalid-key')
    await expect(urlError).toHaveCount(0)
    await saveButton.click()
    await expect(urlError).toBeVisible()
    expect(posts).toHaveLength(0)
    expect(await stored()).toBe(JSON.stringify(oldConfig))
    await page.getByRole('button', { name: 'Отмена', exact: true }).click()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/settings')
    expect(await stored()).toBe(JSON.stringify(oldConfig))
  })
})

for (const width of [320,390]) test(`late connection test cannot survive config or mode changes at ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height:780})
  const requestBodies: string[] = []
  const releases: Array<()=>void> = []
  const completed: number[] = []
  await page.route('**/chat/completions', async route => {
    const headers = {
      'access-control-allow-origin':'*',
      'access-control-allow-headers':'authorization,content-type',
      'access-control-allow-methods':'POST,OPTIONS',
      'content-type':'application/json',
    }
    if(route.request().method()==='OPTIONS') return route.fulfill({status:204,headers})
    const index = requestBodies.push(route.request().postData() ?? '') - 1
    await new Promise<void>(resolve => releases[index] = resolve)
    try {
      await route.fulfill({status:index === 1 ? 401 : 200,headers,json:{choices:[{message:{content:'test'}}]}})
    } catch { /* The browser may already have cancelled a superseded request. */ }
    finally { completed.push(index) }
  })
  await page.goto('/#/settings')
  await page.evaluate(cfg=>localStorage.setItem('brewmate.ai.v1',JSON.stringify(cfg)),oldConfig)
  await page.goto('/#/ai')
  const testButton=page.getByRole('button',{name:'Проверить подключение',exact:true})
  const status=page.locator('.ai-status')
  const own=page.getByRole('radio',{name:'Свой провайдер',exact:true})
  const free=page.getByRole('radio',{name:'BrewMate, без своего ключа',exact:true})
  const model=page.getByLabel('Модель',{exact:true})
  const key=page.getByLabel('API-ключ',{exact:true})
  try {
    await testButton.click()
    await expect.poll(()=>requestBodies.length).toBe(1)
    await free.check()
    await own.check() // A → B → A, identical config must still invalidate the old test.
    releases[0]()
    await expect.poll(()=>completed.includes(0)).toBe(true)
    await expect(testButton).toBeEnabled()
    await expect(status).toHaveText('')
    // Three explicit attempts; editing a setting cancels the second and does not
    // let a late 401 override the third one's success.
    await testButton.click()
    await expect.poll(()=>requestBodies.length).toBe(2)
    await model.fill('fresh-model')
    await expect(testButton).toBeEnabled()
    await testButton.click()
    await expect.poll(()=>requestBodies.length).toBe(3)
    releases[2]()
    await expect(status).toContainText('Подключение работает')
    releases[1]()
    await expect.poll(()=>completed.includes(1)).toBe(true)
    await expect(status).toContainText('Подключение работает')
    await expect(model).toHaveValue('fresh-model')
    await expect(key).toHaveValue(oldConfig.apiKey)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.ai.v1'))).toBe(JSON.stringify(oldConfig))
    expect(requestBodies).toHaveLength(3)
    expect(requestBodies[2]).toContain('fresh-model')
  } finally { releases.forEach(release=>release?.()) }
})
