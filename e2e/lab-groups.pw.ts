import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

for (const width of [320, 390]) test(`live Lab groups daily tasks and preserves direct engineering routes at ${width}px`, async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const unwanted: string[] = []
  const cuppingStatus: string[] = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
    // The existing cupping screen independently checks its room availability.
    if (url.origin === origin && url.pathname === '/api/cupping-room' && url.searchParams.get('path') === '/status' && route.request().method() === 'GET') {
      cuppingStatus.push(url.href)
      return route.abort()
    }
    unwanted.push(url.href)
    return route.abort()
  })
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  await page.goto('/#/lab')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
  const groups = [
    ['Каждый день', 'Зерно'],
    ['Инструменты', 'Вода', 'Моя кофемолка', 'Анализ помола', 'Справочник', 'Эспрессо'],
    ['Дегустации', 'Каппинг'],
    ['Дополнительно', 'Настройки'],
  ]
  await expect(main.getByRole('region')).toHaveCount(groups.length)
  for (const [heading, ...tools] of groups) {
    const group = main.getByRole('region', { name: heading, exact: true })
    await expect(group.getByRole('button')).toHaveCount(tools.length)
    for (const label of tools) {
      const button = group.getByRole('button', { name: label, exact: true })
      await expect(button).toBeVisible()
      const box = await button.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
    }
  }
  const extra = main.getByRole('region', { name: 'Дополнительно', exact: true })
  await expect(extra.locator('details')).toHaveCount(2)
  await expect(extra.locator('details[open]')).toHaveCount(0)
  await expect(extra.getByText('Эксперимент · показания R2 не сохраняются', { exact: true })).toBeVisible()
  await expect(main.getByText('AI-тест', { exact: true })).toHaveCount(0)
  await expect(main.getByRole('button', { name: 'Настройки AI', exact: true })).toHaveCount(0)
  await expect(main.getByRole('button', { name: 'Настройки', exact: true })).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  expect(unwanted).toEqual([])
  expect(cuppingStatus).toEqual([])
  for (const theme of ['light','dark']) {
    await page.locator('html').evaluate((html,theme) => html.setAttribute('data-theme',theme), theme)
    const ratios = await main.locator('.bmux-lab-group h2, .bmux-lab-primary .bmux-lab-link strong').evaluateAll(nodes =>
      nodes.map(node => {
        const luminance = (rgb: string) => {
          const values = rgb.match(/\d+(?:\.\d+)?/g)!.slice(0,3).map(Number)
          return values.map(v => v/255).map(v=>v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4)
            .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0)
        }
        let background: Element|null=node
        while(background && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)') background=background.parentElement
        const text = luminance(getComputedStyle(node).color)
        const bg = luminance(getComputedStyle(background ?? document.body).backgroundColor)
        return (Math.max(text,bg)+.05)/(Math.min(text,bg)+.05)
      }))
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5)
  }
  // Primary destinations are one tap; browser Back uses the existing hashes.
  for (const [name, hash] of [['Зерно', '#/beans'], ['Вода', '#/lab/water'], ['Каппинг', '#/cupping'],
    ['Моя кофемолка', '#/grinder'], ['Анализ помола', '#/grind']]) {
    await main.getByRole('button', { name, exact: true }).click()
    await expect.poll(() => new URL(page.url()).hash).toBe(hash)
    const nav = page.getByRole('navigation', { name: 'Основная навигация' })
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1)
    await expect(nav.getByRole('button', { name: 'Лаборатория', exact: true })).toHaveAttribute('aria-current','page')
    await page.goBack()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/lab')
    await expect(main.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
  }
  const bean = main.getByRole('button', { name: 'Зерно', exact: true })
  await bean.focus()
  await page.keyboard.press('Tab')
  for (const name of ['Вода','Моя кофемолка','Анализ помола','Справочник']) {
    await expect(main.getByRole('button', { name, exact: true })).toBeFocused()
    if (name !== 'Справочник') await page.keyboard.press('Tab')
  }
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/lab\/glossary$/)
  await page.goBack()
  await main.getByRole('button', { name: 'Настройки', exact: true }).click()
  await expect(page).toHaveURL(/#\/settings$/)
  await main.getByRole('button', { name: 'Распознавание этикеток и AI' }).click()
  await expect(page).toHaveURL(/#\/ai$/)
  // Direct legacy entry points stay reachable without the Lab disclosure.
  await page.goto('/#/bench')
  await expect(main.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
  await page.goto('/#/ai')
  await expect(main.getByRole('heading', { name: 'Расширенные настройки AI', exact: true })).toBeVisible()
  expect(unwanted).toEqual([])
})

test('desktop Lab gives four task groups readable columns', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/#/lab')
  const groups = page.getByRole('main').getByRole('region')
  await expect(groups).toHaveCount(4)
  const columns = await groups.evaluateAll(nodes => nodes.map(node => {
    const { y, width } = node.getBoundingClientRect()
    return { y, width }
  }))
  expect(new Set(columns.map(column => column.y)).size).toBe(2)
  for (const column of columns) expect(column.width).toBeGreaterThanOrEqual(280)
})

// Synthetic Web Bluetooth transport; byte sequences from the pinned R2 guide
// and C1/C2 tests. No physical device or network access.
async function installR2(page: Page, delayFirstChooser = false, firmware: 'V230' | 'V240' = 'V230') {
  await page.addInitScript(({ delayFirstChooser, firmware }) => {
    let delayChooser = delayFirstChooser
    const hex = (s: string) => Uint8Array.from(s.split(' ').map(b => Number.parseInt(b, 16)))
    const device = Object.assign(new EventTarget(), { name: 'DiFluid R2 test' })
    const characteristic = Object.assign(new EventTarget(), {
      properties: { notify: true, write: true },
      value: new DataView(new ArrayBuffer(0)),
      startNotifications: async () => undefined,
      stopNotifications: async () => undefined,
      writeValueWithResponse: async (bytes: Uint8Array) => {
        emit(bytes[3] === 1 ? 'DF DF 00 01 08 44 46 54 2D 52 31 30 32 B7' : firmware === 'V230'
          ? 'DF DF 00 02 04 56 32 33 30 AF' : 'DF DF 00 02 04 56 32 34 30 B0')
      },
    })
    function emitBytes(bytes: Uint8Array) {
      characteristic.value = new DataView(bytes.buffer as ArrayBuffer)
      characteristic.dispatchEvent(new Event('characteristicvaluechanged'))
    }
    function emit(text: string) { emitBytes(hex(text)) }
    const frame = (cmd: number, payload: number[]) => {
      const bytes = [0xdf, 0xdf, 3, cmd, payload.length, ...payload]
      return [...bytes, bytes.reduce((sum, byte) => sum + byte, 0) & 255]
    }
    const gatt = {
      connected: false,
      connect: async () => { gatt.connected = true },
      disconnect: () => { gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')) },
      getPrimaryService: async () => ({ getCharacteristic: async () => characteristic }),
    }
    const filters: unknown[] = []
    Object.assign(window, { __r2Filters: filters })
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
      requestDevice: async (options: unknown) => {
        filters.push(options)
        if (delayChooser) {
          delayChooser = false
          await new Promise<void>(resolve => window.addEventListener('test-r2-release-chooser', () => resolve(), { once: true }))
        }
        return Object.assign(device, { gatt })
      },
    } })
    window.addEventListener('test-r2-result', () => emit('DF DF 03 00 03 00 0B 00 CF DF DF 03 00 03 00 00 00 C4 DF DF 03 00 06 01 00 BB 00 B3 00 36 DF DF 03 00 07 02 03 2B 00 02 0E 55 5D'))
    // Round one is the pinned guide fixture; rounds 2/3 are synthetic protocol-shaped packets.
    window.addEventListener('test-r2-average-rounds', () => {
      const round = (n: number) => [
        ...hex('DF DF 03 01 03 00 05 00 CA DF DF 03 01 06 01 00 AF 00 A9 00 21'),
        ...frame(1, [2, 3, 0x2f, 0, 2, 0x0e, 0x59]),
        ...frame(1, [3, 3, 0x2f, 0, 0x0c, 0x6c, 0x14]),
        ...frame(1, [4, 0, 0xaf, 0, 0xa9, n, 3]),
      ]
      emitBytes(Uint8Array.from([
        ...hex('DF DF 03 01 03 00 04 00 C9 DF DF 03 01 03 00 05 00 CA DF DF 03 01 06 01 00 AF 00 A9 00 21 DF DF 03 01 07 02 03 2E 00 02 0E 59 65 DF DF 03 01 07 03 03 2E 00 0C 6C 14 89 DF DF 03 01 07 04 00 AF 00 A9 01 03 29'),
        ...round(2), ...round(3),
      ]))
    })
    window.addEventListener('test-r2-average-finish', () => emit('DF DF 03 01 03 00 06 00 CB'))
    window.addEventListener('test-r2-invalid-ri', () => emitBytes(Uint8Array.from([
      ...hex('DF DF 03 00 03 00 0B 00 CF DF DF 03 00 03 00 00 00 C4 DF DF 03 00 06 01 00 BB 00 B3 00 36'),
      ...frame(0, [2, 3, 0x2b, 0, 0, 0, 0]),
    ])))
    window.addEventListener('test-r2-disconnect', () => gatt.disconnect())
    window.addEventListener('test-r2-error', () => emit('DF DF 03 FE 03 00 02 03 C7'))
  }, { delayFirstChooser, firmware })
}


test('R2 Lab shows only complete live samples offline and never persists them', async ({page,context}) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await installR2(page)
  await page.goto('/#/lab')
  await expect(page.getByRole('heading',{name:'Лаборатория',exact:true})).toBeVisible()
  const before = await page.evaluate(() => {
    const writes: string[] = []
    Object.assign(window, { __r2Writes: writes })
    for (const key of ['setItem', 'removeItem', 'clear'] as const) {
      const original = Storage.prototype[key]
      Object.defineProperty(Storage.prototype,key,{configurable:true,value(this:Storage,...args:string[]) {
        writes.push(key)
        return Reflect.apply(original,this,args)
      }})
    }
    return JSON.stringify(Object.entries(localStorage))
  })
  await context.setOffline(true)
  expect(await page.evaluate(()=>navigator.onLine)).toBe(false)
  const open=page.getByText('DiFluid R2: живые показания',{exact:true})
  await expect(open).toBeVisible()
  expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  const arm=async (name:string)=>{
    await page.getByRole('button',{name,exact:true}).click()
    await page.getByRole('button',{name:'Принять измерение с R2',exact:true}).click()
    await expect(page.getByText('Нажмите кнопку измерения на R2.',{exact:true})).toBeVisible()
  }
  const go=(name:string)=>page.evaluate(name=>window.dispatchEvent(new Event(name)),name)
  const sample=page.getByRole('group',{name:'Показания образца R2'})
  await open.click()
  await arm('Подключить R2')
  await expect(sample).toHaveCount(0)
  await expect(page.getByRole('region',{name:'R2 на iPhone или iPad'})).toHaveCount(0)
  await go('test-r2-result')
  await expect(sample.getByText('TDS напитка: 8,11%',{exact:true})).toBeVisible()
  await expect(sample.getByText('Температура образца: 17,9 °C',{exact:true})).toBeVisible()
  await expect(sample.getByText('Показатель преломления (RI): 1,34741',{exact:true})).toBeVisible()
  await go('test-r2-disconnect')
  await expect(sample).toHaveCount(0)
  await arm('Подключить R2 через Bluefy')
  const filters = await page.evaluate(() => (window as unknown as {__r2Filters: unknown[]}).__r2Filters)
  expect(filters).toEqual([
    {filters:[{namePrefix:'DiFluid R2'}],optionalServices:[255]},
    {filters:[{namePrefix:'DiFluid R2',services:[255]}]},
  ])
  await go('test-r2-average-rounds')
  await expect(sample).toHaveCount(0)
  await go('test-r2-average-finish')
  await expect(sample.getByRole('listitem')).toHaveCount(3)
  await expect(sample.getByText('Раунд 1: 8,14% · 16,9 °C · RI 1,34745',{exact:true})).toBeVisible()
  await expect(sample.getByText(/Средняя температура|Средний RI|Температура образца:/)).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
  await open.click()
  await expect(sample).toHaveCount(0)
  await open.click()
  await expect(page.getByRole('button',{name:'Подключить R2',exact:true})).toBeVisible()
  await expect(sample).toHaveCount(0)
  expect(await page.evaluate(()=>({
    state:JSON.stringify(Object.entries(localStorage)),
    writes:(window as unknown as {__r2Writes:string[]}).__r2Writes,
  }))).toEqual({state:before,writes:[]})
})
test('Lab offers a manual Bluefy handoff when browser Bluetooth is unavailable', async ({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'bluetooth',{value:undefined,configurable:true})
    const handoff = { value: '', reject: false }
    Object.assign(window,{__bluefyHandoff:handoff})
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      async writeText(text:string) {
        if (handoff.reject) throw new DOMException('Denied','NotAllowedError')
        handoff.value = text
      },
    }})
  })
  await page.setViewportSize({width:320,height:680})
  await page.goto('/#/lab')
  await page.getByText('DiFluid R2: живые показания',{exact:true}).click()
  const help = page.getByRole('region',{name:'R2 на iPhone или iPad'})
  await expect(page.getByText('Bluetooth недоступен в этом браузере.',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Подключить R2',exact:true})).toHaveCount(0)
  await expect(help.getByRole('link',{name:'Bluefy в App Store'})).toHaveAttribute('href','https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055')
  const url = 'https://brewmate-ashen.vercel.app/#/lab'
  await expect(help.getByText(url,{exact:true})).toBeVisible()
  await expect(help.getByText(/Подключить R2 через Bluefy/)).toBeVisible()
  const copy = help.getByRole('button',{name:'Скопировать адрес BrewMate'})
  await copy.press('Enter')
  await expect(help.getByRole('status')).toHaveText('Адрес скопирован.')
  expect(await page.evaluate(()=>(window as unknown as {__bluefyHandoff:{value:string}}).__bluefyHandoff.value)).toBe(url)
  await page.evaluate(()=>{ (window as unknown as {__bluefyHandoff:{reject:boolean}}).__bluefyHandoff.reject = true })
  await copy.press('Enter')
  await expect(help.getByRole('status')).toHaveText('Не удалось скопировать. Выделите адрес и скопируйте вручную.')
  await expect(help.getByText(url,{exact:true})).toBeVisible()
  await expect(page).toHaveURL(/#\/lab$/)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
})

test.describe('catalog registry network', () => {
  test.use({ serviceWorkers: 'block' })
  test('bundled equipment categories stay available when CoffeeJSON is unreachable', async ({ context, page }) => {
    await context.route('https://coffeejson.org/registries/gear.json', route => route.abort())
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/#/lab')
    await page.getByText('Каталог оборудования', { exact: true }).click()
    await expect(page.getByText(/Показан последний доступный список/)).toBeVisible()
    for (const [title, example] of [
      ['Весы', 'Acaia Lunar'],
      ['Кофемолки', '1Zpresso Diamond A'],
    ]) {
      const group = page.getByText(new RegExp('^' + title + ' \\(\\d+\\)$'))
      await group.press('Enter')
      await expect(page.getByText(example, { exact: true })).toBeVisible()
      await group.press('Enter')
      await expect(page.getByText(example, { exact: true })).toBeHidden()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  })

  test('equipment catalog keeps unverified models separate and retains its latest list when the source fails', async ({ context, page }) => {
    const source = 'https://coffeejson.org/registries/gear.json'
    let healthy = true
    let requests = 0
    await context.route(source, route => {
      requests++
      return healthy ? route.fulfill({ json: { version: '2026-12-15',
        gear: [
          { id: 'scale-example', label: 'Scale Example', roles: ['scale'], supportsBrewMate: true },
          { id: 'grinder-example', label: 'Grinder Example', roles: ['grinder'] },
        ],
      }, headers: { 'Access-Control-Allow-Origin': '*' } }) : route.abort()
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/#/lab', { waitUntil: 'domcontentloaded' })
    const summary = page.getByText('Каталог оборудования', { exact: true })
    expect(requests).toBe(0)
    await summary.click()
    await page.getByText('Весы (1)', { exact: true }).click()
    await expect(page.getByText('Scale Example', { exact: true })).toBeVisible()
    const grinders = page.getByText('Кофемолки (1)', { exact: true })
    await expect(page.getByText('Grinder Example', { exact: true })).toBeHidden()
    await grinders.press('Enter')
    await expect(page.getByText('Grinder Example', { exact: true })).toBeVisible()
    await expect(page.getByText(/FUTULA \/ LFSmart.*драйвер есть, но физическая совместимость конкретной модели и браузера не подтверждена/)).toBeVisible()
    await expect(page.getByText(/На iPhone и iPad откройте BrewMate в Bluefy/)).toBeVisible()
    await expect(page.getByText('DiFluid R2', { exact: true })).toBeVisible()
    await expect(page.getByText(/Физически проверено владельцем ранее, не на текущей сборке: один замер DFT-R102\/V230 на iPhone через Bluefy/)).toBeVisible()
    await expect(page.getByText(/список поддерживаемых устройств/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await summary.click()
    await page.getByText('Весы (1)', { exact: true }).click()
    await expect(page.getByText('Scale Example', { exact: true })).toBeVisible()
    expect(requests).toBe(1)
    await page.evaluate(() => {
      const key = 'brewmate.equipment-catalog.v2'
      const snapshot = JSON.parse(localStorage.getItem(key)!)
      snapshot.checkedAt -= 25 * 60 * 60_000
      localStorage.setItem(key, JSON.stringify(snapshot))
    })
    healthy = false
    await page.reload({ waitUntil: 'domcontentloaded' })
    await summary.click()
    await expect(page.getByText(/Показан последний доступный список/)).toBeVisible()
    await page.getByText('Весы (1)', { exact: true }).click()
    await expect(page.getByText('Scale Example', { exact: true })).toBeVisible()
    expect(requests).toBe(2)
  })

  test('equipment catalog search counts a model once across fixed categories and clears with the keyboard', async ({ context, page }) => {
    const source = 'https://coffeejson.org/registries/gear.json'
    await context.route(source, route => route.fulfill({ json: {
      version: '2099-12-31',
      gear: [
        { id: 'xbloom-studio', label: 'xBloom Studio', roles: ['grinder', 'brewer'] },
        { id: 'acaia-lunar', label: 'Acaia Lunar', roles: ['scale'] },
        { id: '1zpresso-jx', label: '1Zpresso JX', roles: ['grinder'] },
      ],
    }, headers: { 'Access-Control-Allow-Origin': '*' } }))
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/#/lab')
    const summary = page.getByText('Каталог оборудования', { exact: true })
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Реестр CoffeeJSON: 3 моделей' })).toBeVisible()
    const search = page.getByLabel('Поиск по моделям')
    await expect(search).toBeVisible()
    const categories = page.locator('details.equipment-category')
    await expect(categories).toHaveCount(3)
    await expect(page.locator('details.equipment-category[open]')).toHaveCount(0)

    await summary.focus()
    await page.keyboard.press('Tab')
    await expect(search).toBeFocused()
    await page.keyboard.type('xbloom')
    await expect(page.getByRole('heading', { level: 4, name: 'Кофемолки (1)' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 4, name: 'Устройства для заваривания (1)' })).toBeVisible()
    await expect(page.getByText('Найдено моделей: 1', { exact: true })).toBeVisible()
    await expect(page.locator('section.equipment-category')).toHaveCount(2)
    await expect(page.getByRole('listitem')).toHaveText(['xBloom Studio', 'xBloom Studio'])
    await expect(page.getByText(/Это справочник, а не список поддерживаемых устройств/)).toBeVisible()
    await expect(page.getByText(/FUTULA \/ LFSmart.*драйвер есть, но физическая совместимость конкретной модели и браузера не подтверждена/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    await search.fill('  acaia lunar  ')
    await expect(page.getByRole('heading', { level: 4, name: 'Весы (1)' })).toBeVisible()
    await expect(page.getByText('Найдено моделей: 1', { exact: true })).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveText(['Acaia Lunar'])

    await search.fill('no-such-model')
    await expect(page.getByText('Ничего не найдено. Проверьте название модели или очистите поиск.')).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveCount(0)
    await expect(page.getByText(/FUTULA \/ LFSmart.*драйвер есть/)).toBeVisible()

    await page.keyboard.press('Tab')
    const clear = page.getByRole('button', { name: 'Очистить поиск' })
    await expect(clear).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(clear).toHaveCount(0)
    await expect(page.getByText(/Ничего не найдено/)).toHaveCount(0)
    await expect(page.getByText(/Найдено моделей/)).toHaveCount(0)
    await expect(categories).toHaveCount(3)
    await expect(page.locator('details.equipment-category[open]')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    await page.setViewportSize({ width: 390, height: 844 })
    await search.focus()
    await page.keyboard.type('xbloom')
    await expect(page.getByRole('heading', { level: 4, name: 'Кофемолки (1)' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 4, name: 'Устройства для заваривания (1)' })).toBeVisible()
    await expect(page.getByText('Найдено моделей: 1', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByRole('button', { name: 'Очистить поиск' }).press('Enter')
    await expect(categories).toHaveCount(3)
    await expect(page.locator('details.equipment-category[open]')).toHaveCount(0)
  })

  test('equipment catalog search works from a fixed local snapshot when CoffeeJSON is unreachable', async ({ context, page }) => {
    await context.route('https://coffeejson.org/registries/gear.json', route => route.abort())
    await page.addInitScript((snapshot: { sourceVersion: string; checkedAt: number; models: { id: string; label: string; roles: string[] }[] }) => {
      localStorage.setItem('brewmate.equipment-catalog.v2', JSON.stringify(snapshot))
    }, {
      sourceVersion: '2099-12-31',
      checkedAt: Date.now() - 25 * 60 * 60_000,
      models: [
        { id: 'xbloom-studio', label: 'xBloom Studio', roles: ['brewer', 'grinder'] },
        { id: 'acaia-lunar', label: 'Acaia Lunar', roles: ['scale'] },
        { id: '1zpresso-jx', label: '1Zpresso JX', roles: ['grinder'] },
      ],
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/#/lab')
    const summary = page.getByText('Каталог оборудования', { exact: true })
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText(/Показан последний доступный список/)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Реестр CoffeeJSON: 3 моделей' })).toBeVisible()
    const search = page.getByLabel('Поиск по моделям')
    await summary.focus()
    await page.keyboard.press('Tab')
    await expect(search).toBeFocused()
    await page.keyboard.type('  lunar  ')
    await expect(page.getByRole('heading', { level: 4, name: 'Весы (1)' })).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveText(['Acaia Lunar'])
    await expect(page.getByText('Найдено моделей: 1', { exact: true })).toBeVisible()
    await expect(page.getByText(/FUTULA \/ LFSmart.*драйвер есть/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.keyboard.press('Tab')
    const clear = page.getByRole('button', { name: 'Очистить поиск' })
    await expect(clear).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(page.locator('details.equipment-category')).toHaveCount(3)
    await expect(page.locator('details.equipment-category[open]')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })

  test('equipment catalog search keeps query and focus while a delayed CoffeeJSON list replaces the local snapshot', async ({ context, page }) => {
    const source = 'https://coffeejson.org/registries/gear.json'
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await context.route(source, async route => {
      await held
      await route.fulfill({ json: {
        version: '2099-12-31',
        gear: [
          { id: 'xbloom-studio', label: 'xBloom Studio', roles: ['grinder', 'brewer'] },
          { id: 'acaia-lunar', label: 'Acaia Lunar', roles: ['scale'] },
        ],
      }, headers: { 'Access-Control-Allow-Origin': '*' } })
    })
    await page.addInitScript((snapshot: { sourceVersion: string; checkedAt: number; models: { id: string; label: string; roles: string[] }[] }) => {
      localStorage.setItem('brewmate.equipment-catalog.v2', JSON.stringify(snapshot))
    }, {
      sourceVersion: '2099-12-31',
      checkedAt: Date.now() - 25 * 60 * 60_000,
      models: [
        { id: 'xbloom-studio', label: 'xBloom Studio', roles: ['grinder', 'brewer'] },
        { id: '1zpresso-jx', label: '1Zpresso JX', roles: ['grinder'] },
        { id: '1zpresso-jmax', label: '1Zpresso J-Max', roles: ['grinder'] },
      ],
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/#/lab')
    const summary = page.getByText('Каталог оборудования', { exact: true })
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Реестр CoffeeJSON: 3 моделей' })).toBeVisible()
    const search = page.getByLabel('Поиск по моделям')
    await search.focus()
    await page.keyboard.type('  lunar  ')
    await expect(page.getByText('Ничего не найдено. Проверьте название модели или очистите поиск.')).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveCount(0)

    release()
    await expect(page.getByRole('heading', { name: 'Реестр CoffeeJSON: 2 моделей' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 4, name: 'Весы (1)' })).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveText(['Acaia Lunar'])
    await expect(page.getByText('Найдено моделей: 1', { exact: true })).toBeVisible()
    await expect(search).toHaveValue('  lunar  ')
    await expect(search).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  })
})

test('both Lab tool cards share one style with readable 44px headers and keyboard toggles at 320 and 390px', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'bluetooth', { value: undefined, configurable: true })
  })
  await page.route(/coffeejson\.org/, route => route.abort())
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/#/lab')
  const cards = page.locator('.bmux-lab-group details.card.lab-tool-card')
  const r2 = cards.filter({ hasText: 'DiFluid R2: живые показания' })
  const catalog = cards.filter({ hasText: 'Каталог оборудования' })
  await expect(cards).toHaveCount(2)

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    const metrics = await cards.evaluateAll(nodes => nodes.map(node => {
      const summary = node.querySelector('summary') as HTMLElement
      const style = getComputedStyle(summary)
      const rect = summary.getBoundingClientRect()
      return {
        title: summary.textContent?.trim() ?? '',
        minHeight: style.minHeight,
        display: style.display,
        paddingTop: style.paddingTop,
        paddingBottom: style.paddingBottom,
        cursor: style.cursor,
        height: rect.height,
        right: rect.right,
        cardRight: node.getBoundingClientRect().right,
        scrollWidth: summary.scrollWidth,
        clientWidth: summary.clientWidth,
        scrollHeight: summary.scrollHeight,
        clientHeight: summary.clientHeight,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
        viewport: window.innerWidth,
      }
    }))
    expect(metrics.map(metric => metric.title)).toEqual(['Каталог оборудования', 'DiFluid R2: живые показания'])
    for (const metric of metrics) {
      expect(metric.height).toBeGreaterThanOrEqual(44)
      expect(metric.minHeight).toBe('44px')
      expect(metric.display).toBe('flex')
      expect(metric.paddingTop).toBe('0px')
      expect(metric.paddingBottom).toBe('0px')
      expect(metric.cursor).toBe('pointer')
      expect(metric.scrollWidth, metric.title).toBeLessThanOrEqual(metric.clientWidth)
      expect(metric.scrollHeight, metric.title).toBeLessThanOrEqual(metric.clientHeight)
      expect(metric.overflowX, metric.title).not.toBe('hidden')
      expect(metric.overflowY, metric.title).not.toBe('hidden')
      expect(metric.right, metric.title).toBeLessThanOrEqual(Math.min(metric.cardRight, metric.viewport))
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

    await catalog.locator(':scope > summary').click()
    await expect(catalog).toHaveAttribute('open', '')
    await expect(r2).not.toHaveAttribute('open', '')
    await expect(page.getByText(/Реестр CoffeeJSON: \d+ моделей/)).toBeVisible()
    await expect(page.getByText('Bluetooth недоступен в этом браузере.', { exact: true })).toHaveCount(0)
    if (width === 320) {
      for (const title of ['Весы', 'Кофемолки', 'Устройства для заваривания', 'Чайники', 'Корзины для эспрессо']) {
        await expect(page.getByText(new RegExp('^' + title + ' \\(\\d+\\)$'))).toBeVisible()
      }
    }

    await r2.locator(':scope > summary').focus()
    await page.keyboard.press('Enter')
    await expect(r2).toHaveAttribute('open', '')
    await expect(page.getByText('Bluetooth недоступен в этом браузере.', { exact: true })).toBeVisible()
    await expect(catalog).toHaveAttribute('open', '')

    await catalog.locator(':scope > summary').focus()
    await page.keyboard.press('Space')
    await expect(catalog).not.toHaveAttribute('open', '')
    await expect(r2).toHaveAttribute('open', '')
    await r2.locator(':scope > summary').focus()
    await page.keyboard.press('Space')
    await expect(r2).not.toHaveAttribute('open', '')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
})
