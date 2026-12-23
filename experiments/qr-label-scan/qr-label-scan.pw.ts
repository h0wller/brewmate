import { test, expect, type Page } from '@playwright/test'
import { makeCoffeeJsonQr } from '../../scripts/coffeejson-qr.mjs'
import { addGlare, blank, composeRow, encodePng, fillRect, renderQr, rotate, declaredPng, realJpeg, realWebpExtended, realWebpLossless } from './testImages'

const coffeeDocument = {
  coffeejson: '1.0',
  beans: [{
    id: 'bean-1',
    name: 'Кения Ньери',
    roaster: { name: 'Тестовый обжарщик' },
    origin: { items: [{ country: 'Кения', region: 'Ньери' }] },
    process: ['washed'],
    varietals: ['SL28'],
  }],
  recipes: [{
    id: 'recipe-1',
    bean_ref: 'bean-1',
    recommended: true,
    title: 'Утренний V60',
    method: 'pour_over',
    brewer: { id: 'hario-v60', label: 'V60' },
    coffee: { value: 15, unit: 'gram' },
    water: { value: 250, unit: 'gram' },
    water_temp: { value: 93, unit: 'celsius' },
    steps: [{ kind: 'bloom', at_s: 0, to_water: { value: 45, unit: 'gram' } }],
    finish_s: 150,
  }],
}

async function prepare(page: Page) {
  const external: string[] = []
  let popups = 0
  const localOrigin = new URL(test.info().project.use.baseURL!).origin
  await page.context().route('**/*', route => {
    const url = route.request().url()
    if (new URL(url).origin !== localOrigin) {
      external.push(url)
      return route.abort()
    }
    return route.continue()
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'QR с упаковки кофе' })).toBeVisible()
  page.context().on('page', () => { popups++ })
  await page.evaluate(() => {
    const state = { calls: 0 }
    ;(window as unknown as { __qrNetworkCalls: { calls: number } }).__qrNetworkCalls = state
    const originalFetch = window.fetch
    window.fetch = (...args) => {
      state.calls++
      return originalFetch(...args)
    }
    const originalOpen = XMLHttpRequest.prototype.open
    XMLHttpRequest.prototype.open = function (...args: unknown[]) {
      if (typeof args[1] === 'string' && /^https?:/i.test(args[1])) state.calls++
      return (originalOpen as (...input: unknown[]) => void).apply(this, args)
    }
  })
  return {
    external,
    popups: () => popups,
    networkCalls: () => page.evaluate(() => (window as unknown as { __qrNetworkCalls: { calls: number } }).__qrNetworkCalls.calls),
  }
}

async function uploadPng(page: Page, png: Buffer) {
  await page.locator('#photo').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: png })
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
}

for (const width of [320, 390]) {
  test.describe(`ширина ${width}px`, () => {
    test.use({ viewport: { width, height: width === 320 ? 720 : 844 } })

    test('один QR: HTTPS-ссылка обжарщика не открывается автоматически', async ({ page }) => {
      const network = await prepare(page)
      const png = encodePng(composeRow([renderQr('https://roaster.example/coffee/kenya-aa', 6, 4)]))
      await uploadPng(page, png)
      await expect(page.getByRole('status')).toContainText('Найден 1 QR-код')
      await expect(page.locator('#results [data-kind="https-link"]')).toHaveCount(1)
      const selected = page.locator('#selected')
      await expect(selected).toContainText('roaster.example')
      const link = selected.getByRole('link', { name: 'Открыть HTTPS-ссылку в новой вкладке' })
      await expect(link).toHaveAttribute('href', 'https://roaster.example/coffee/kenya-aa')
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', /noopener/)
      expect(new URL(page.url()).pathname).toBe('/')
      expect(network.popups()).toBe(0)
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
    })

    test('два QR: CoffeeJSON и ссылка, пользователь выбирает нужный', async ({ page }) => {
      const network = await prepare(page)
      const { url: coffeeUrl } = makeCoffeeJsonQr('https://brew.example', JSON.stringify(coffeeDocument))
      const png = encodePng(composeRow([
        renderQr(coffeeUrl, 5, 4),
        renderQr('https://roaster.example/coffee/kenya-aa', 6, 4),
      ]))
      await uploadPng(page, png)
      await expect(page.getByRole('status')).toContainText('Найдено QR-кодов: 2')
      await expect(page.locator('#results [data-kind="coffeejson-link"]')).toHaveCount(1)
      await expect(page.locator('#results [data-kind="https-link"]')).toHaveCount(1)
      const radios = page.getByRole('radio')
      await expect(radios).toHaveCount(2)
      await expect(radios.first()).not.toBeChecked()
      await expect(page.locator('#selected')).toContainText('Выберите один из найденных кодов')

      const coffeeRadio = page.locator('#results [data-kind="coffeejson-link"] input[type="radio"]')
      await coffeeRadio.focus()
      await page.keyboard.press('Space')
      await expect(coffeeRadio).toBeChecked()
      const selected = page.locator('#selected')
      await expect(selected).toContainText('Кения Ньери')
      await expect(selected).toContainText('Утренний V60')
      await expect(page.locator('#results [data-kind="coffeejson-link"]')).toContainText('Кения Ньери · Утренний V60')
      await expect(page.locator('#results [data-kind="coffeejson-link"]')).not.toContainText('d=e')
      await expect(selected.locator('.qr-raw')).not.toBeVisible()
      await selected.getByText('Исходный текст QR-кода', {exact:true}).click()
      await expect(selected.locator('.qr-raw')).toBeVisible()
      await expect(selected.locator('.qr-raw')).toHaveText(coffeeUrl)
      await selected.getByText('Исходный текст QR-кода', {exact:true}).click()
      const coffeeLink = selected.getByRole('link', { name: 'Открыть CoffeeJSON в новой вкладке' })
      await expect(coffeeLink).toHaveAttribute('href', coffeeUrl)
      await expect(coffeeLink).toHaveAttribute('target', '_blank')
      await expect(coffeeLink).toHaveAttribute('rel', /noopener/)

      await page.locator('#results [data-kind="https-link"] input[type="radio"]').check()
      await expect(selected).toContainText('roaster.example')
      await expect(selected.getByRole('link', { name: 'Открыть HTTPS-ссылку в новой вкладке' })).toHaveAttribute(
        'href',
        'https://roaster.example/coffee/kenya-aa',
      )
      expect(new URL(page.url()).pathname).toBe('/')
      expect(network.popups()).toBe(0)
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
      await page.screenshot({path:test.info().outputPath('two-qr.png')})
    })

    test('нет QR: понятное пустое состояние без ложного успеха', async ({ page }) => {
      const network = await prepare(page)
      const image = blank(520, 360)
      fillRect(image, 80, 80, 220, 120, 90)
      await uploadPng(page, encodePng(image))
      await expect(page.getByRole('status')).toContainText('QR-код не найден')
      await expect(page.getByRole('radio')).toHaveCount(0)
      await expect(page.locator('#selected')).toBeEmpty()
      expect(network.popups()).toBe(0)
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
    })

    test('поворот и блики: код всё ещё распознаётся', async ({ page }) => {
      const network = await prepare(page)
      const rotated = rotate(renderQr('https://roaster.example/coffee/ethiopia', 8, 4), 23)
      const image = addGlare(rotated, rotated.width * 0.56, rotated.height * 0.5, rotated.width * 0.13, rotated.height * 0.17, 0.45)
      await uploadPng(page, encodePng(composeRow([image], 48, 48)))
      await expect(page.getByRole('status')).toContainText('Найден 1 QR-код')
      await expect(page.locator('#results [data-kind="https-link"]')).toHaveCount(1)
      await expect(page.locator('#selected')).toContainText('https://roaster.example/coffee/ethiopia')
      expect(network.popups()).toBe(0)
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
    })

    test('после загрузки работает без сети, смена фото удаляет прежние данные', async ({page}) => {
      const network = await prepare(page)
      await page.context().setOffline(true)
      await uploadPng(page, encodePng(renderQr('https://roaster.example/first')))
      await expect(page.getByRole('status')).toContainText('Найден 1 QR-код')
      await expect(page.locator('#selected')).toContainText('https://roaster.example/first')
      await uploadPng(page, encodePng(renderQr('https://roaster.example/second')))
      await expect(page.locator('#selected')).toContainText('https://roaster.example/second')
      await expect(page.locator('#selected')).not.toContainText('/first')
      await uploadPng(page, Buffer.from('not an image'))
      await expect(page.getByRole('status')).toContainText('Не удалось открыть изображение')
      await expect(page.locator('#selected')).toBeEmpty()
      await expect(page.getByRole('img', {name:'Выбранное фото'})).not.toBeVisible()
      await page.locator('#photo').setInputFiles({
        name: 'not-raster.svg', mimeType:'image/svg+xml',
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/track"/></svg>'),
      })
      await expect(page.getByRole('status')).toContainText('Выберите растровое фото')
      await expect(page.locator('#selected')).toBeEmpty()
      await expect(page.getByRole('img', {name:'Выбранное фото'})).not.toBeVisible()
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
    })

    test('проверка размеров и MIME до декодирования не оставляет прежнего фото', async ({ page }) => {
      const network = await prepare(page)
      await page.evaluate(() => {
        const original = window.createImageBitmap
        const calls: string[] = []
        Object.assign(window, { qrDecodeCalls: calls })
        window.createImageBitmap = (async (input: ImageBitmapSource, ...args: unknown[]) => {
          const name = input instanceof File ? input.name : ''
          calls.push(name)
          // Never let an intentionally corrupt/oversize witness reach the native decoder,
          // even when testing the pre-fix version. A call itself is a failure.
          if (name.startsWith('bad-')) throw new Error('test: unsafe input reached native bitmap')
          return (original as (...input: unknown[]) => Promise<ImageBitmap>)(input, ...args)
        }) as typeof window.createImageBitmap
      })
      const input = page.locator('#photo')
      const decodeCalls = () => page.evaluate(() => (window as unknown as { qrDecodeCalls: string[] }).qrDecodeCalls)
      await uploadPng(page, encodePng(renderQr('https://roaster.example/old')))
      await expect(page.locator('#selected')).toContainText('https://roaster.example/old')
      expect(await decodeCalls()).toEqual(['synthetic.png'])

      const invalid = [
        { name: 'bad-huge.png', mimeType:'image/png', buffer:declaredPng(30000,30000).subarray(0,33), error:'50 миллионов' },
        { name:'bad-mime.jpg', mimeType:'image/jpeg', buffer:encodePng(blank(32,24)), error:'не совпадает' },
        { name:'bad-svg.jpg', mimeType:'image/jpeg', buffer:Buffer.from('<svg/>'), error:'заголовок' },
        { name:'bad-truncated.png', mimeType:'image/png', buffer:encodePng(blank(32,24)).subarray(0,24), error:'заголовок' },
      ]
      for (const {error,...file} of invalid) {
        await input.setInputFiles(file)
        await expect(page.locator('#status')).toContainText(error)
        await expect(page.locator('#status')).toHaveAttribute('data-kind','error')
        await expect(page.locator('#selected')).toBeEmpty()
        await expect(page.getByRole('img',{name:'Выбранное фото'})).not.toBeVisible()
        expect(await decodeCalls()).toEqual(['synthetic.png'])
      }
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
    })

    test('медленное чтение прошлого заголовка не запускает его декодирование после смены фото', async ({page}) => {
      const network = await prepare(page)
      await page.evaluate(() => {
        const originalRead = Blob.prototype.arrayBuffer
        const originalBitmap = window.createImageBitmap
        const calls: string[] = []
        let completed!: () => void
        const done = new Promise<void>(resolve => { completed=resolve })
        const state = { started:false, release:() => {}, calls, done }
        Object.assign(window, { qrOldHeader:state })
        Blob.prototype.arrayBuffer = async function () {
          if (this instanceof File && this.name === 'slow-old.png') {
            state.started = true
            await new Promise<void>(resolve => { state.release=resolve })
            try { return await originalRead.call(this) } finally { completed() }
          }
          return originalRead.call(this)
        }
        window.createImageBitmap = (async (input: ImageBitmapSource, ...args: unknown[]) => {
          if (input instanceof File) calls.push(input.name)
          return (originalBitmap as (...input: unknown[]) => Promise<ImageBitmap>)(input, ...args)
        }) as typeof window.createImageBitmap
      })
      const input = page.locator('#photo')
      await input.setInputFiles({name:'slow-old.png',mimeType:'image/png',buffer:encodePng(renderQr('https://roaster.example/old'))})
      await expect.poll(() => page.evaluate(() => (window as unknown as { qrOldHeader:{started:boolean} }).qrOldHeader.started)).toBe(true)
      await input.setInputFiles({name:'new.png',mimeType:'image/png',buffer:encodePng(renderQr('https://roaster.example/new'))})
      await expect(page.locator('#selected')).toContainText('https://roaster.example/new')
      await page.evaluate(async () => {
        const state = (window as unknown as { qrOldHeader:{release:() => void; done:Promise<void>; calls:string[]} }).qrOldHeader
        state.release()
        // Blob.arrayBuffer resolves asynchronously; drain the released read and continuations.
        await state.done
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      expect(await page.evaluate(() => (window as unknown as { qrOldHeader:{calls:string[]} }).qrOldHeader.calls)).toEqual(['new.png'])
      await expect(page.locator('#selected')).toContainText('https://roaster.example/new')
      await expect(page.locator('#selected')).not.toContainText('https://roaster.example/old')
      await expect(page.getByRole('img',{name:'Выбранное фото'})).toBeVisible()
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
    })

    test('реальное статичное JPEG и WebP: браузер декодирует и показывает фото', async ({page}) => {
      const network = await prepare(page)
      for (const file of [
        {name:'fixture.jpg',mimeType:'image/jpeg',buffer:realJpeg},
        {name:'fixture-alpha.webp',mimeType:'image/webp',buffer:realWebpExtended},
        {name:'fixture-lossless.webp',mimeType:'image/webp',buffer:realWebpLossless},
      ]) {
        await page.locator('#photo').setInputFiles(file)
        await expect(page.locator('#status')).toContainText('QR-код не найден')
        const preview = page.getByRole('img',{name:'Выбранное фото'})
        await expect(preview).toBeVisible()
        await expect(preview).toHaveAttribute('width','32')
        await expect(preview).toHaveAttribute('height','24')
      }
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
    })

    test('опасные URL: показываются данные, но нет активных ссылок', async ({ page }) => {
      const network = await prepare(page)
      const png = encodePng(composeRow([
        renderQr('javascript:alert(1)', 6, 4),
        renderQr('http://insecure.example/coffee', 6, 4),
      ]))
      await uploadPng(page, png)
      await expect(page.getByRole('status')).toContainText('Найдено QR-кодов: 2')
      await expect(page.locator('#results [data-kind="unsafe-link"]')).toHaveCount(2)
      await expect(page.locator('#results')).toContainText('javascript:alert(1)')
      await expect(page.locator('#results')).toContainText('http://insecure.example/coffee')
      await page.locator('#results [data-kind="unsafe-link"] input[type="radio"]').first().check()
      await expect(page.locator('#selected')).toContainText('Небезопасная ссылка')
      await expect(page.locator('#selected')).toContainText('Ссылка не открыта')
      await expect(page.locator('#results a, #selected a')).toHaveCount(0)
      await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0)
      expect(new URL(page.url()).pathname).toBe('/')
      expect(network.popups()).toBe(0)
      expect(network.external).toEqual([])
      expect(await network.networkCalls()).toBe(0)
      await expectNoOverflow(page)
    })
  })
}
