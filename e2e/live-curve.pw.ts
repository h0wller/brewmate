import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

type Method = 'v60' | 'hario-switch'
type ScaleWitness = { notify(g: number, unit?: number, source?: 'other' | 'previous'): void; lost(): void; connectionCount(): number; failNextConnect(): void }
const chart = (page: Page) => page.getByRole('region', { name: 'Живая кривая' })
const mass = (page: Page) => chart(page).getByTestId('live-mass-fact')
const flow = (page: Page) => chart(page).getByTestId('live-flow-fact')
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const factPath = async (locator: Locator) => await locator.count() ? (await locator.getAttribute('d')) ?? '' : ''
const segments = (path: string) => (path.match(/M/g) ?? []).length

async function setup(page: Page, width: number, method: Method, bluetooth: boolean) {
  await page.setViewportSize({ width, height: 844 })
  await page.addInitScript(({ method, bluetooth }) => {
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      id: 'scale-live', title: method === 'v60' ? 'V60 · Live' : 'Switch · Live', method,
      doseG: 15, waterG: 250, tempC: 93, createdAt: 1, updatedAt: 1,
      steps: [
        { duration: 45, pourTo: 45, note: 'Предсмачивание', ...(method === 'hario-switch' ? { valve: 'closed' } : {}) },
        { duration: 45, pourTo: 150, note: 'Пролив', ...(method === 'hario-switch' ? { valve: 'open' } : {}) },
        { duration: 90, pourTo: 250, note: 'Последний пролив', ...(method === 'hario-switch' ? { valve: 'open' } : {}) },
      ],
    }]))
    if (!bluetooth) {
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: undefined })
      return
    }
    const canonical = (short: string) => '0000' + short + '-0000-1000-8000-00805f9b34fb'
    const characteristic = (short: string, write: boolean, notify: boolean) => Object.assign(new EventTarget(), {
      uuid: canonical(short), properties: { write, notify }, value: new DataView(new ArrayBuffer(11)),
      startNotifications: async () => {}, stopNotifications: async () => {},
      writeValueWithResponse: async () => {},
    })
    let reader = characteristic('fff4', false, true)
    let previous = reader
    let other = characteristic('fff5', true, true)
    const writer = characteristic('fff1', true, false)
    let connectionCount = 0
    let failNextConnect = false
    const device = Object.assign(new EventTarget(), {
      name: 'LFSmart Scale',
      gatt: {
        connect: async () => {
          connectionCount++
          if (failNextConnect) { failNextConnect = false; throw new Error('synthetic reconnect failure') }
          previous = reader; reader = characteristic('fff4', false, true); other = characteristic('fff5', true, true)
        },
        disconnect: () => {},
        getPrimaryServices: async () => [{ uuid: canonical('fff0'), getCharacteristics: async () => [reader, writer, other] }],
      },
    })
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device } })
    Object.assign(window, { liveScaleWitness: {
      notify(g: number, unit = 0x04, source?: 'other' | 'previous') {
        const raw = Math.round(Math.abs(g) * 10)
        const packet = [0xca, 0x02, 0x06, raw & 0xff, (raw >> 8) & 0xff, g < 0 ? 1 : 0, 0, 0, unit, 0]
        const data = new Uint8Array([...packet, packet.reduce((a, b) => a ^ b)])
        const target = source === 'previous' ? previous : source === 'other' ? other : reader
        target.value = new DataView(data.buffer)
        target.dispatchEvent(new Event('characteristicvaluechanged'))
      },
      lost: () => device.dispatchEvent(new Event('gattserverdisconnected')),
      connectionCount: () => connectionCount,
      failNextConnect: () => { failNextConnect = true },
    } })
  }, { method, bluetooth })
  await page.goto('/#/brew/scale-live', { waitUntil: 'domcontentloaded' })
  const notice = button(page, 'Понятно')
  if (await notice.isVisible()) await notice.click()
  await expect(button(page, 'Старт')).toBeEnabled()
  await page.clock.install()
}

async function notify(page: Page, g: number, unit = 0x04, source?: 'other' | 'previous') {
  await page.evaluate(({ g, unit, source }) => {
    (window as unknown as { liveScaleWitness: ScaleWitness }).liveScaleWitness.notify(g, unit, source)
  }, { g, unit, source })
}

async function series(page: Page, values: number[]) {
  for (const g of values) {
    await page.clock.runFor(550)
    await notify(page, g)
  }
  await page.clock.runFor(250)
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await expect(button(page, 'Пауза')).toBeEnabled()
  await button(page, 'Пауза').scrollIntoViewIfNeeded()
  const clickable = await button(page, 'Пауза').evaluate(el => {
    const box = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  expect(clickable).toBe(true)
}

for (const width of [320, 390]) for (const method of ['v60', 'hario-switch'] as const) {
  test(`live BLE evidence · ${method} · ${width}px`, async ({ page, context }, info) => {
    test.setTimeout(60_000)
    await setup(page, width, method, true)
    await button(page, /Подключить весы/).click()
    await expect(button(page, /LFSmart Scale/)).toBeVisible()
    await notify(page, 2.5)
    await expect(page.locator('.scaleWeight')).toContainText('2.5')
    await button(page, 'Старт').click()
    await expect(chart(page)).toBeVisible()
    await expect(chart(page).locator('svg[aria-label="Масса по времени"]')).toBeVisible()
    await expect(chart(page).getByTestId('live-mass-plan')).toHaveAttribute('d', /M.+L/)
    await expect(chart(page).locator('svg[aria-label="Изменение массы по времени"]')).toBeVisible()
    expect(await factPath(mass(page))).toBe('')
    expect(await factPath(flow(page))).toBe('')

    // First receipt cannot define a slope. A foreign UUID is not a measurement.
    await series(page, [5])
    expect(await factPath(flow(page))).toBe('')
    await expect(chart(page)).toContainText('Недостаточно данных')
    const firstMass = await factPath(mass(page))
    await notify(page, 600, 0x04, 'other')
    await page.clock.runFor(300)
    expect(await factPath(mass(page))).toBe(firstMass)
    await series(page, [10, 15, 20, 25])
    const observed = await factPath(mass(page))
    expect(observed).toContain('L')
    expect(await factPath(flow(page))).toContain('L')
    expect(segments(observed)).toBe(1)
    await noOverflow(page)
    await chart(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('live-connected.png'), fullPage: true })

    // Absence of notifications: old mass is historical, not a new curve point.
    await page.clock.runFor(2500)
    await expect(chart(page)).toContainText('Нет свежих данных')
    expect(await factPath(mass(page))).toBe(observed)
    await page.screenshot({ path: info.outputPath('live-stale.png'), fullPage: true })
    await series(page, [40, 45, 50, 55])
    const afterGap = await factPath(mass(page))
    expect(segments(afterGap)).toBeGreaterThan(1)
    expect(await factPath(flow(page))).toContain('L')

    // Hardware zero is the sole action for this capable driver; it invalidates continuity.
    const beforeTare = segments(afterGap)
    await expect(page.getByRole('button',{name:/Обнулить|Tare/i})).toHaveCount(1)
    await button(page, 'Обнулить').click()
    await series(page, [0, 5, 10, 15])
    expect(segments(await factPath(mass(page)))).toBeGreaterThan(beforeTare)

    // Non-gram notification is not grams; on returning to grams start new segment.
    const beforeUnit = await factPath(mass(page))
    await notify(page, 100, 0x07)
    await page.clock.runFor(250)
    await expect(chart(page)).toContainText('Нет свежих данных')
    expect(await factPath(mass(page))).toBe(beforeUnit)
    await series(page, [75, 80, 85, 90])
    expect(segments(await factPath(mass(page)))).toBeGreaterThan(segments(beforeUnit))

    // Sending an explicit hardware tare request breaks continuity before any new packet.
    const beforeHardwareTare = await factPath(mass(page))
    await button(page, 'Обнулить').click()
    await expect(chart(page)).toContainText('Нет свежих данных')
    expect(await factPath(mass(page))).toBe(beforeHardwareTare)
    await series(page, [0, 5, 10, 15])
    expect(segments(await factPath(mass(page)))).toBeGreaterThan(segments(beforeHardwareTare))

    // Disconnect cancels access to old notifications; reconnection must not bridge it.
    const beforeDisconnect = await factPath(mass(page))
    await page.evaluate(() => (window as unknown as { liveScaleWitness: ScaleWitness }).liveScaleWitness.lost())
    await page.clock.runFor(250)
    await expect(chart(page)).toContainText('Нет свежих данных')
    await notify(page, 999)
    expect(await factPath(mass(page))).toBe(beforeDisconnect)
    await button(page, 'Отключить весы').click()
    await button(page, /Подключить весы/).click()
    await expect(button(page, /LFSmart Scale/)).toBeVisible()
    await notify(page, 999, 0x04, 'previous')
    expect(await factPath(mass(page))).toBe(beforeDisconnect)

    // Offline still shows BLE samples and chart; a new brew cannot inherit old segments.
    await context.setOffline(true)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await series(page, [95, 100, 105, 110])
    expect(segments(await factPath(mass(page)))).toBeGreaterThan(segments(beforeDisconnect))
    await chart(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('live-offline-reconnected.png'), fullPage: true })
    await button(page, 'Пауза').click()
    page.once('dialog', dialog => dialog.accept())
    await button(page, 'Сброс').click()
    await expect(button(page, 'Старт')).toBeEnabled()
    await button(page, 'Старт').click()
    await expect(chart(page)).toBeVisible()
    expect(await factPath(mass(page))).toBe('')
    expect(await factPath(flow(page))).toBe('')
    await series(page, [5, 10, 15, 20])
    expect(segments(await factPath(mass(page)))).toBe(1)
    await noOverflow(page)

    // Save that fresh brew offline through UI, verify restored journal chart and
    // the original instrument evidence, then repeat from that saved cup.
    await button(page, 'Пауза').click()
    await button(page, /Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const saved = await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    const records = JSON.parse(saved ?? '[]') as { curve?: { t: number; g: number; evidence?: { sourceUnit: string; receivedAtMs: number } }[] }[]
    expect(records).toHaveLength(1)
    expect(records[0].curve?.length).toBeGreaterThan(1)
    expect(records[0].curve?.every(p => p.g >= 0 && p.g <= 20 && p.evidence?.sourceUnit === 'г' &&
      Number.isFinite(p.evidence.receivedAtMs))).toBe(true)
    await page.getByText('Детали заваривания', { exact: true }).click()
    await expect(page.getByRole('img', { name: /График веса по времени/ })).toBeVisible()
    await page.screenshot({ path: info.outputPath('live-saved-journal.png'), fullPage: true })
    await button(page, 'Создать рецепт').click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    await expect(button(page, 'Старт')).toBeEnabled()
    await button(page, 'Старт').click()
    await expect(chart(page)).toBeVisible()
    expect(await factPath(mass(page))).toBe('')
    expect(await factPath(flow(page))).toBe('')
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(saved)
  })

  test(`reload active draft · ${method} · ${width}px`, async ({ page }, info) => {
    await setup(page, width, method, true)
    await button(page, /Подключить весы/).click()
    await expect(button(page, /LFSmart Scale/)).toBeVisible()
    await button(page, 'Старт').click()
    await series(page, [5, 10, 15, 20])
    expect(await factPath(mass(page))).toContain('L')
    // Timer persists its evidence periodically. Require actual samples in the
    // stored active draft before the browser reload, not injected fixtures.
    const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.active-brew.v1:scale-live') ?? 'null'))
    await expect.poll(async () => (await draft())?.samples?.length ?? 0).toBeGreaterThan(1)
    const previousSamples = (await draft()).samples as { t: number; g: number }[]
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(button(page, 'Продолжить')).toBeEnabled()
    await expect(page.getByText(/Восстановлено незавершённое заваривание/)).toBeVisible()
    await expect(chart(page)).toContainText('На паузе: кривая не записывается')
    await expect(chart(page)).toContainText('Ранние точки остаются в черновике чашки')
    await expect(chart(page)).toContainText('Масса: —')
    await expect(chart(page)).toContainText('Изменение массы: —')
    expect(await factPath(mass(page))).toBe('')
    expect(await factPath(flow(page))).toBe('')

    // Reconnected scale may already report weight before resume, but no
    // pre-resume sample is appended to the new live chart.
    await button(page, /Подключить весы/).click()
    await expect(button(page, /LFSmart Scale/)).toBeVisible()
    await notify(page, 25)
    await button(page, 'Продолжить').click()
    expect(await factPath(mass(page))).toBe('')
    await series(page, [30, 35, 40, 45])
    expect(await factPath(mass(page))).toContain('L')
    expect(segments(await factPath(mass(page)))).toBe(1)
    await page.screenshot({ path: info.outputPath('live-restored-draft.png'), fullPage: true })
    await button(page, 'Пауза').click()
    await button(page, /Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const records = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]'))
    expect(records).toHaveLength(1)
    const savedSamples = records[0].curve as { t: number; g: number }[]
    expect(savedSamples.length).toBeGreaterThan(previousSamples.length)
    expect(savedSamples.slice(0, previousSamples.length)).toEqual(previousSamples)
    expect(savedSamples.some(p => p.g >= 30)).toBe(true)
    await page.getByText('Детали заваривания', { exact: true }).click()
    await expect(page.getByRole('img', { name: /График веса по времени/ })).toBeVisible()
    await page.screenshot({ path: info.outputPath('live-restored-journal.png'), fullPage: true })
  })

  test(`plan only without Bluetooth · ${method} · ${width}px`, async ({ page }, info) => {
    await setup(page, width, method, false)
    await button(page, 'Старт').click()
    await expect(chart(page)).toBeVisible()
    await expect(chart(page).locator('svg[aria-label="Масса по времени"]')).toBeVisible()
    await expect(chart(page).getByTestId('live-mass-plan')).toHaveAttribute('d', /M.+L/)
    expect(await factPath(mass(page))).toBe('')
    expect(await factPath(flow(page))).toBe('')
    await page.clock.runFor(3000)
    expect(await factPath(mass(page))).toBe('')
    expect(await factPath(flow(page))).toBe('')
    await noOverflow(page)
    await chart(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('live-plan-only.png'), fullPage: true })
  })
}

// Real receipt clocks may be corrected backwards; elapsed time must still advance,
// and the receipt epoch must split, never fabricate a monotonic wall timestamp.
for (const method of ['v60', 'hario-switch'] as const) {
  for (const boundary of ['timer tick', 'first receipt'] as const) {
    test(`fresh real receipts continue after backward clock correction · ${method} · ${boundary}`, async ({ page }) => {
      await setup(page, 390, method, true)
      await button(page, /Подключить весы/).click()
      await expect(button(page, /LFSmart Scale/)).toBeVisible()
      await button(page, 'Старт').click()
      await series(page, [0, 5, 10, 15])
      await expect(chart(page)).toContainText('Масса: 15.0 г')
      const before = await factPath(mass(page))
      const readDraft = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.active-brew.v1:scale-live')!))
      const beforeDraft = await readDraft()
      const wall = await page.evaluate(() => Date.now())
      await page.clock.setSystemTime(wall - 7000)
      if (boundary === 'timer tick') {
        await page.clock.runFor(250)
        await series(page, [20, 30, 40])
      } else {
        // Notification comes before polling observes the clock correction.
        await notify(page, 20)
        await series(page, [30, 40])
      }
      await expect(page.locator('.scaleWeight')).toContainText('40.0')
      await expect(chart(page)).toContainText('Масса: 40.0 г', { timeout: 1000 })
      const after = await factPath(mass(page))
      expect(after).not.toEqual(before)
      expect(segments(after)).toBe(segments(before) + 1)
      await expect(chart(page)).toContainText(/Изменение массы: [\d.]+ г\/с/)
      // Wait for the next local persistence tick, then prove both receipt epochs were saved.
      await page.clock.runFor(1000)
      const afterDraft = await readDraft()
      const points: {t: number; g: number; evidence: {receivedAtMs: number}}[] = afterDraft.samples
      expect(points.slice(0, beforeDraft.samples.length)).toEqual(beforeDraft.samples)
      expect(points.some(point => point.g === 40)).toBe(true)
      expect(points.every((point, index) => index === 0 || point.t > points[index - 1].t)).toBe(true)
      expect(points.some((point, index) => index > 0 && point.evidence.receivedAtMs < points[index - 1].evidence.receivedAtMs)).toBe(true)
    })
  }
}

test('zero negative flow and saved samples preserve original receipt evidence', async ({page}) => {
  await setup(page,320,'v60',true)
  await button(page,/Подключить весы/).click()
  await expect(button(page,/LFSmart Scale/)).toBeVisible()
  await button(page,'Старт').click()
  await series(page,[20,10,0,-10])
  await expect(chart(page)).toContainText('Масса: -10.0 г')
  await expect(chart(page)).toContainText(/Изменение массы: -/)
  expect(await factPath(mass(page))).not.toMatch(/NaN|Infinity/)
  expect(await factPath(flow(page))).not.toMatch(/NaN|Infinity/)
  await button(page,'Пауза').click()
  await button(page,/Закончить и записать в журнал/).click()
  const logs=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
  const points=logs[0].curve
  expect(points.map((p:{g:number})=>p.g)).toEqual([20,10,0,-10])
  expect(points.every((p:any)=>p.evidence && p.evidence.deviceValueG === p.g)).toBe(true)
  expect(points.every((p:any,i:number)=>i===0 || p.evidence.receivedAtMs>points[i-1].evidence.receivedAtMs && p.t>points[i-1].t)).toBe(true)
})

for (const width of [320,390]) for (const change of ['lost-curve', 'receipt', 'provenance', 'water', 'bean', 'sensory'] as const) {
  test(`retry preserves measured draft on journal identity conflict · ${change} · ${width}px`, async ({page}) => {
    await setup(page,width,'v60',true)
    const key='brewmate.active-brew.v1:scale-live'
    const read=(k:string)=>page.evaluate(k=>localStorage.getItem(k),k)
    await button(page,/Подключить весы/).click()
    await button(page,/LFSmart Scale/).waitFor()
    await button(page,'Старт').click()
    await series(page,[0,5,10,15,20])
    await button(page,'Пауза').click()
    await page.evaluate(key=>{const remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(name){if(name===key)throw new DOMException('qa cleanup fault','QuotaExceededError');return remove.call(this,name)}},key)
    await button(page,/Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\//)
    const existing=JSON.parse((await read('brewmate.logs.v1'))!)[0]
    const durableRaw=await read(key)
    const before=JSON.parse(durableRaw!)
    expect(existing.curve.length).toBeGreaterThanOrEqual(3)
    expect(before.samples).toEqual(existing.curve)
    expect(existing.id).toBe(before.entryId)
    await page.evaluate(change=>{
      const rows=JSON.parse(localStorage.getItem('brewmate.logs.v1')!)
      const cup=rows[0]
      if(change==='lost-curve'){delete cup.curve;delete cup.finalG}
      if(change==='receipt')cup.curve[0].evidence.receivedAtMs += 1
      if(change==='provenance')delete cup.provenance.fields.finalG
      if(change==='water')cup.waterSnapshot={name:'Другой состав'}
      if(change==='bean')cup.beanId='different-bean'
      if(change==='sensory'){
        cup.notes='Дополненная заметка';cup.rating=4
        cup.provenance.fields.notes={kind:'user_reported',capturedAtMs:Date.now()}
        cup.provenance.fields.rating={kind:'user_reported',capturedAtMs:Date.now()}
      }
      cup.updatedAt=Date.now()+1
      localStorage.setItem('brewmate.logs.v1',JSON.stringify(rows))
    },change)
    const replaced=await read('brewmate.logs.v1')
    await page.reload()
    await page.goto('/#/brew/scale-live')
    await expect(button(page,'Открыть чашку')).toBeVisible()
    const originalRaw=await read(key)
    expect(originalRaw).toBe(durableRaw)
    await button(page,'Открыть чашку').click()
    if(change==='sensory'){
      await expect(page).toHaveURL(new RegExp('#/journal/'+existing.id+'$'))
      expect(await read(key)).toBeNull()
    }else{
      await expect(page.getByText(/Не удалось сохранить чашку в журнал/)).toBeVisible({timeout:1500})
      expect(await read(key)).toBe(originalRaw)
      expect(JSON.parse((await read(key))!).samples).toEqual(before.samples)
      const downloading=page.waitForEvent('download')
      await button(page,'Скачать черновик').click()
      const download=await downloading
      expect(download.suggestedFilename()).toBe('brewmate-brew-draft.json')
      expect(await (await import('node:fs/promises')).readFile(await download.path(),'utf8')).toBe(durableRaw)
    }
    expect(await read('brewmate.logs.v1')).toBe(replaced)
  })
}

for (const method of ['v60', 'hario-switch'] as const) {
  test(`pause then resume without reload keeps plan and facts apart · ${method}`, async ({ page }) => {
    await setup(page, 390, method, true)
    await button(page, /Подключить весы/).click()
    await expect(button(page, /LFSmart Scale/)).toBeVisible()
    await button(page, 'Старт').click()
    await series(page, [5, 10, 15, 20])
    const plan = await chart(page).getByTestId('live-mass-plan').getAttribute('d')
    await button(page, 'Пауза').click()
    const paused = await factPath(mass(page))
    await series(page, [200, 210, 220])
    await expect(chart(page)).toContainText('На паузе: кривая не записывается')
    expect(await factPath(mass(page))).toBe(paused)
    await button(page, 'Продолжить').click()
    await series(page, [30, 35, 40, 45])
    expect(segments(await factPath(mass(page)))).toBe(segments(paused) + 1)
    expect(await chart(page).getByTestId('live-mass-plan').getAttribute('d')).toBe(plan)
    await button(page, 'Пауза').click()
    await button(page, /Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const [cup] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
    expect(cup.curve.map((p: { g: number }) => p.g)).toEqual([5, 10, 15, 20, 30, 35, 40, 45])
    await page.getByText('Детали заваривания', { exact: true }).click()
    await expect(page.getByRole('img', { name: /График веса по времени/ })).toBeVisible()
  })
}

const HOUR = 3_600_000
const timeAlert = (page: Page) => page.getByRole('alert').filter({ hasText: 'Часть времени нельзя проверить' })
const jump = async (page: Page, ms: number) => page.clock.setSystemTime(await page.evaluate(() => Date.now()) + ms)
const draftOf = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.active-brew.v1:scale-live')!))
async function startMeasured(page: Page, method: Method) {
  await setup(page, 390, method, true)
  await button(page, /Подключить весы/).click()
  await expect(button(page, /LFSmart Scale/)).toBeVisible()
  await button(page, 'Старт').click()
  await series(page, [5, 10, 15, 20])
}
async function save(page: Page) {
  await button(page, /Закончить и записать в журнал/).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const [cup] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
  return cup as { durationS: number; curve: { t: number; g: number }[] }
}

for (const method of ['v60', 'hario-switch'] as const) {
  // A +1h wall jump with no monotonic time: a clock change and a frozen-timer sleep look identical.
  for (const include of [false, true]) {
    test(`clock +1h is not counted until confirmed · ${method} · ${include ? 'include' : 'keep'}`, async ({ page }) => {
      await startMeasured(page, method)
      await jump(page, HOUR)
      await series(page, [25, 30, 35, 40])
      await expect(timeAlert(page)).toBeVisible()
      expect((await draftOf(page)).elapsed).toBeLessThan(30)
      await button(page, 'Пауза').click()
      await button(page, /Закончить и записать в журнал/).click()
      await expect(page).toHaveURL(/#\/brew\//)
      expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBeNull()
      await expect(timeAlert(page)).toContainText('Оценка непроверенного времени: ≈3600 с по часам устройства')
      await expect(timeAlert(page)).toContainText('учитывать ли его во времени заваривания')
      await expect(button(page, 'Не добавлять ≈3600 с')).toBeVisible()
      await expect(button(page, 'Добавить ≈3600 с')).toBeVisible()
      await button(page, include ? 'Добавить ≈3600 с' : 'Не добавлять ≈3600 с').click()
      await expect(timeAlert(page)).toHaveCount(0)
      const cup = await save(page)
      expect(cup.curve.map(p => p.g)).toEqual([5, 10, 15, 20, 25, 30, 35, 40])
      expect(cup.curve[3].t).toBeLessThan(5)
      if (include) {
        expect(cup.durationS).toBeGreaterThan(3599)
        expect(cup.curve[4].t).toBeGreaterThan(3599)
      } else {
        expect(cup.durationS).toBeLessThan(30)
        expect(cup.curve.at(-1)!.t).toBeLessThan(30)
      }
    })
  }

  test(`clock -1h keeps monotonic duration silently · ${method}`, async ({ page }) => {
    await startMeasured(page, method)
    await jump(page, -HOUR)
    await series(page, [25, 30, 35, 40])
    await expect(timeAlert(page)).toHaveCount(0)
    await button(page, 'Пауза').click()
    const cup = await save(page)
    expect(cup.durationS).toBeGreaterThanOrEqual(4)
    expect(cup.durationS).toBeLessThan(10)
  })

  test(`ordinary sleep with both clocks running is counted · ${method}`, async ({ page }) => {
    await startMeasured(page, method)
    await page.clock.fastForward(120_000)
    await series(page, [25, 30])
    await expect(timeAlert(page)).toHaveCount(0)
    await button(page, 'Пауза').click()
    const cup = await save(page)
    expect(cup.durationS).toBeGreaterThan(122)
    expect(cup.durationS).toBeLessThan(130)
  })

  test(`time and clock changes during pause are not counted · ${method}`, async ({ page }) => {
    await startMeasured(page, method)
    await button(page, 'Пауза').click()
    await page.clock.fastForward(60_000)
    await jump(page, HOUR)
    await button(page, 'Продолжить').click()
    await series(page, [25, 30])
    await expect(timeAlert(page)).toHaveCount(0)
    await button(page, 'Пауза').click()
    expect((await save(page)).durationS).toBeLessThan(10)
  })

  for (const away of [60_000, -HOUR]) {
    test(`reload of a running draft asks, keeps samples · ${method} · ${away > 0 ? 'later' : 'clock back'}`, async ({ page }) => {
      // Freeze the clock for the intended no-intervening-tick branch: otherwise
      // WebKit may checkpoint the backward jump before navigation starts.
      await startFrozen(page, method)
      await series(page, [5, 10, 15, 20])
      await page.clock.runFor(1000)
      const before = await draftOf(page)
      // pagehide-free reload: the draft still says "run" with the pre-jump savedAt.
      await jump(page, away)
      expect(await draftOf(page)).toEqual(before)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(timeAlert(page)).toBeVisible()
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(timeAlert(page)).toBeVisible()
      expect((await draftOf(page)).samples).toEqual(before.samples)
      expect((await draftOf(page)).elapsed).toBeCloseTo(before.elapsed, 8)
      expect((await draftOf(page)).elapsed).toBeLessThan(10)
      await expect(button(page, /^Добавить ≈\d+ с$/)).toHaveCount(away > 0 ? 1 : 0)
      if (away > 0) {
        const seconds = Math.round((await draftOf(page)).gaps.reduce((sum: number, gap: { s: number }) => sum + gap.s, 0))
        await expect(timeAlert(page)).toContainText(`Оценка непроверенного времени: ≈${seconds} с по часам устройства`)
        await expect(button(page, `Не добавлять ≈${seconds} с`)).toBeVisible()
        await button(page, `Добавить ≈${seconds} с`).click()
      } else {
        await expect(timeAlert(page)).toContainText('Не удалось оценить дополнительное время')
        await button(page, 'Оставить время без изменений').click()
      }
      const cup = await save(page)
      expect(cup.curve).toEqual(before.samples)
      if (away > 0) expect(cup.durationS).toBeGreaterThan(62)
      else expect(cup.durationS).toBeLessThan(10)
    })
  }
}

// The other valid branch: a detecting tick persisted the rollback before reload.
// Monotonic elapsed is known, so restoring it must not ask a redundant question.
for (const method of ['v60', 'hario-switch'] as const) {
  test(`reload after an observed backward clock jump restores without a question · ${method}`, async ({ page }) => {
    await startFrozen(page, method)
    const receipt = await receive(page, 3400, 10)
    await page.clock.runFor(600)
    const before = await draftOf(page)
    expect(before.elapsed).toBeCloseTo(4, 8)
    await jump(page, -HOUR)
    await page.clock.runFor(200)
    const observed = await draftOf(page)
    expect(observed.status).toBe('run')
    expect(observed.elapsed).toBeCloseTo(4.2, 8)
    expect(observed.savedAt).toBeLessThan(before.savedAt - HOUR + 1000)
    expect(observed.samples).toEqual(before.samples)
    expect(observed.gaps).toBeUndefined()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(button(page, 'Продолжить')).toBeVisible()
    await expect(timeAlert(page)).toHaveCount(0)
    const restored = await draftOf(page)
    expect(restored.status).toBe('pause')
    expect(restored.elapsed).toBeCloseTo(observed.elapsed, 8)
    expect(restored.samples).toEqual(observed.samples)
    expect(restored.gaps).toBeUndefined()
    const cup = await save(page)
    expect(cup.durationS).toBe(4)
    expect(cup.curve).toEqual(observed.samples)
    expect(facts(cup.curve as Curve)).toEqual([[10, receipt]])
  })
}

test('two unverified intervals shift each later point by what preceded it', async ({ page }) => {
  await startMeasured(page, 'v60')
  await jump(page, HOUR)
  await series(page, [25, 30])
  await jump(page, HOUR)
  await series(page, [35, 40])
  await button(page, 'Пауза').click()
  await expect(button(page, 'Не добавлять ≈7200 с')).toBeVisible()
  await button(page, 'Добавить ≈7200 с').click()
  const cup = await save(page)
  expect(cup.curve.map(p => Math.round(p.t / 3600))).toEqual([0, 0, 0, 0, 1, 1, 2, 2])
  expect(cup.durationS).toBeGreaterThan(7199)
})

// Sample times are rounded to 0.1 s; a gap boundary taken before rounding can move an earlier point.
type Curve = { t: number; g: number; evidence: { receivedAtMs: number } }[]
async function startFrozen(page: Page, method: Method) {
  await setup(page, 390, method, true)
  await button(page, /Подключить весы/).click()
  await expect(button(page, /LFSmart Scale/)).toBeVisible()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await button(page, 'Старт').click()
}
async function receive(page: Page, afterMs: number, g: number) {
  await page.clock.runFor(afterMs)
  const at = await page.evaluate(() => Date.now())
  await notify(page, g)
  return at
}
async function includeAndSave(page: Page) {
  if (await button(page, 'Пауза').isVisible()) await button(page, 'Пауза').click()
  await button(page, /^Добавить ≈\d+ с$/).click()
  return (await save(page)).curve as Curve
}
const facts = (curve: Curve) => curve.map(p => [p.g, p.evidence.receivedAtMs])

for (const method of ['v60', 'hario-switch'] as const) {
  test(`point at 0.551 s stays put when the break is added · ${method}`, async ({ page }) => {
    await startFrozen(page, method)
    const before = await receive(page, 551, 5)
    await jump(page, HOUR)
    const after = await receive(page, 550, 10)
    const curve = await includeAndSave(page)
    expect(curve[0].t).toBe(0.6)
    expect(curve[1].t).toBeGreaterThan(3600)
    expect(facts(curve)).toEqual([[5, before], [10, after]])
  })
}

test('boundary survives reload of a pending question', async ({ page }) => {
  await startFrozen(page, 'v60')
  const before = await receive(page, 551, 5)
  await jump(page, HOUR)
  const after = await receive(page, 550, 10)
  await button(page, 'Пауза').click()
  await page.reload({ waitUntil: 'domcontentloaded' })
  const curve = await includeAndSave(page)
  expect(curve[0].t).toBe(0.6)
  expect(curve[1].t).toBeGreaterThan(3600)
  expect(facts(curve)).toEqual([[5, before], [10, after]])
})

test('gap created by reload keeps a point rounded past the stored elapsed', async ({ page }) => {
  await startFrozen(page, 'v60')
  const before = await receive(page, 551, 5)
  // Pause then resume writes a running draft with elapsed 0.551 and the sample at 0.6.
  await button(page, 'Пауза').click()
  await button(page, 'Продолжить').click()
  expect((await draftOf(page)).elapsed).toBeCloseTo(0.551, 6)
  await jump(page, HOUR)
  await page.reload({ waitUntil: 'domcontentloaded' })
  const curve = await includeAndSave(page)
  expect(curve.map(p => p.t)).toEqual([0.6])
  expect(facts(curve)).toEqual([[5, before]])
})

test('several gaps: each point moves only by the gaps before it', async ({ page }) => {
  await startFrozen(page, 'v60')
  const a = await receive(page, 551, 5)
  await jump(page, HOUR)
  const b = await receive(page, 551, 10)
  await jump(page, HOUR)
  const c = await receive(page, 550, 15)
  const curve = await includeAndSave(page)
  expect(curve[0].t).toBe(0.6)
  expect(curve.map(p => Math.floor(p.t / 3599))).toEqual([0, 1, 2])
  expect(facts(curve)).toEqual([[5, a], [10, b], [15, c]])
})

test('boundary holds on a downsampled draft after reload', async ({ page }) => {
  test.setTimeout(120_000)
  await startFrozen(page, 'v60')
  for (let i = 0; i < 260; i++) await receive(page, 551, i % 50)
  await jump(page, HOUR)
  await receive(page, 550, 99)
  await button(page, 'Пауза').click()
  const stored = (await draftOf(page)).samples as Curve
  expect(stored).toHaveLength(240)
  await page.reload({ waitUntil: 'domcontentloaded' })
  const curve = await includeAndSave(page)
  expect(curve.slice(0, -1)).toEqual(stored.slice(0, -1))
  expect(curve.at(-1)!.t).toBeGreaterThan(3600)
  expect(facts(curve)).toEqual(facts(stored))
})

for (const method of ['v60', 'hario-switch'] as const) {
  test(`reported case [0.6, 1.3] · ${method}`, async ({ page }) => {
    await startFrozen(page, method)
    await receive(page, 551, 5)
    await jump(page, HOUR)
    await receive(page, 700, 10)
    expect(((await includeAndSave(page))).map(p => p.t)).toEqual([0.6, 3601.3])
  })
}

// Keep the full estimate and both action labels legible at narrow phone widths.
for (const width of [320, 390]) {
  test(`gap choices fit and are keyboard-operable · ${width}px`, async ({ page }) => {
    await setup(page, width, 'v60', false)
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    await button(page, 'Старт').click()
    await page.clock.runFor(1000)
    await jump(page, 60_000)
    await page.clock.runFor(400)
    await button(page, 'Пауза').click()
    const keep = button(page, 'Не добавлять ≈60 с')
    const include = button(page, 'Добавить ≈60 с')
    await expect(timeAlert(page)).toContainText('Оценка непроверенного времени: ≈60 с по часам устройства')
    for (const choice of [keep, include]) {
      await choice.scrollIntoViewIfNeeded()
      await expect(choice).toBeVisible()
      const box = await choice.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1)
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }
    await keep.focus()
    await expect(keep).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(include).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(timeAlert(page)).toHaveCount(0)
    expect((await save(page)).durationS).toBeGreaterThanOrEqual(61)
  })
}

for (const method of ['v60', 'hario-switch'] as const) {
  test(`gap choice does not invent elapsed tenths · ${method}`, async ({ page }) => {
    await startFrozen(page, method)
    const monoStart = await page.evaluate(() => performance.now())
    const before = await receive(page, 5400, 10)
    expect(await page.evaluate(() => performance.now()) - monoStart).toBe(5400)
    await jump(page, HOUR)
    await button(page, 'Пауза').click()
    expect(await page.evaluate(() => performance.now()) - monoStart).toBe(5400)
    const pending = await draftOf(page)
    await button(page, 'Не добавлять ≈3600 с').click()
    const confirmed = await draftOf(page)
    const cup = await save(page)
    console.log('DURATION_WITNESS', JSON.stringify({ method, pending, confirmed, cup }))
    expect(cup.durationS).toBe(5)
    expect(pending.elapsed).toBeCloseTo(5.4, 8)
    expect(confirmed.elapsed).toBeCloseTo(5.4, 8)
    expect(cup.curve.map(p => p.t)).toEqual([5.4])
    expect(facts(cup.curve as Curve)).toEqual([[10, before]])
  })
}

for (const method of ['v60', 'hario-switch'] as const) {
  test(`adding gap at frozen instant preserves exact elapsed · ${method}`, async ({ page }) => {
    await startFrozen(page, method)
    const monoStart = await page.evaluate(() => performance.now())
    const before = await receive(page, 5400, 10)
    await jump(page, HOUR)
    await button(page, 'Пауза').click()
    expect(await page.evaluate(() => performance.now()) - monoStart).toBe(5400)
    const pending = await draftOf(page)
    await button(page, 'Добавить ≈3600 с').click()
    const confirmed = await draftOf(page)
    const cup = await save(page)
    expect(cup.durationS).toBe(3605)
    expect(pending.elapsed).toBeCloseTo(5.4, 8)
    expect(confirmed.elapsed).toBeCloseTo(3605.4, 8)
    expect(cup.curve.map(p => p.t)).toEqual([5.4])
    expect(facts(cup.curve as Curve)).toEqual([[10, before]])
  })

  for (const include of [false, true]) {
    test(`two immediate gaps survive reload without accumulating tenths · ${method} · ${include ? 'add' : 'keep'}`, async ({ page }) => {
      await startFrozen(page, method)
      const monoStart = await page.evaluate(() => performance.now())
      const before = await receive(page, 5400, 10)
      await jump(page, HOUR)
      await notify(page, 11) // actual receipt at the same monotonic instant
      await jump(page, HOUR / 2)
      await notify(page, 12)
      expect(await page.evaluate(() => performance.now()) - monoStart).toBe(5400)
      const after = await receive(page, 700, 20)
      await button(page, 'Пауза').click()
      const pending = await draftOf(page)
      expect(await page.evaluate(() => performance.now()) - monoStart).toBe(6100)
      expect(pending.gaps.map((gap: { s: number }) => gap.s)).toEqual([3600, 1800])
      expect(pending.elapsed).toBeCloseTo(6.1, 8)
      // The saved curve's existing cadence drops same-instant points, but preserves actual receipted endpoints.
      expect(pending.samples.map((p: { t: number }) => p.t)).toEqual([5.4, 6.1])
      expect(facts(pending.samples)).toEqual([[10, before], [20, after]])
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(timeAlert(page)).toBeVisible()
      expect(await draftOf(page)).toEqual(pending)
      await button(page, include ? 'Добавить ≈5400 с' : 'Не добавлять ≈5400 с').click()
      const confirmed = await draftOf(page)
      const cup = await save(page)
      expect(confirmed.elapsed).toBeCloseTo(6.1 + (include ? 5400 : 0), 8)
      expect(cup.durationS).toBe(6 + (include ? 5400 : 0))
      expect(cup.curve.map(p => p.t)).toEqual([5.4, include ? 5406.1 : 6.1])
      expect(facts(cup.curve as Curve)).toEqual([[10, before], [20, after]])
    })
  }
}

for (const include of [false, true]) {
  test(`live curve stays in receipt order after immediate gap choice · ${include ? 'add' : 'keep'}`, async ({ page }) => {
    await startFrozen(page, 'v60')
    const monoStart = await page.evaluate(() => performance.now())
    const before = await receive(page, 5400, 10)
    await jump(page, HOUR)
    await notify(page, 11)
    await expect(timeAlert(page)).toBeVisible()
    await button(page, include ? 'Добавить ≈3600 с' : 'Не добавлять ≈3600 с').click()
    const middle = await receive(page, 10, 12)
    await expect(chart(page)).toContainText('Масса: 12.0 г')
    const xs = [...(await factPath(mass(page))).matchAll(/[ML]([\d.]+) /g)].map(match => Number(match[1]))
    console.log('CONTINUATION_X', { include, xs })
    expect(xs).toHaveLength(3)
    expect(xs).toEqual(xs.slice().sort((a, b) => a - b))
    const after = await receive(page, 690, 20)
    await button(page, 'Пауза').click()
    expect(await page.evaluate(() => performance.now()) - monoStart).toBe(6100)
    const confirmed = await draftOf(page)
    const cup = await save(page)
    expect(confirmed.elapsed).toBeCloseTo(6.1 + (include ? 3600 : 0), 8)
    expect(cup.durationS).toBe(6 + (include ? 3600 : 0))
    // Adding the gap legitimately makes the next actual receipt eligible for the saved cadence.
    // Its saved time is the observed time, not the temporary display ordering coordinate.
    expect(cup.curve.map(p => p.t)).toEqual(include ? [5.4, 3605.4, 3606.1] : [5.4, 6.1])
    expect(facts(cup.curve as Curve)).toEqual(include ? [[10, before], [12, middle], [20, after]] : [[10, before], [20, after]])
  })
}

for (const method of ['v60', 'hario-switch'] as const) {
  test(`5400 ms no-gap control rounds journal duration to five · ${method}`, async ({ page }) => {
    await startFrozen(page, method)
    const monoStart = await page.evaluate(() => performance.now())
    const before = await receive(page, 5400, 10)
    await button(page, 'Пауза').click()
    expect(await page.evaluate(() => performance.now()) - monoStart).toBe(5400)
    await expect(timeAlert(page)).toHaveCount(0)
    expect((await draftOf(page)).elapsed).toBeCloseTo(5.4, 8)
    const cup = await save(page)
    expect(cup.durationS).toBe(5)
    expect(cup.curve.map(p => p.t)).toEqual([5.4])
    expect(facts(cup.curve as Curve)).toEqual([[10, before]])
  })
}

for (const include of [false, true]) {
  test(`ten immediate wall gaps must not pad saved sample cadence · ${include ? 'add' : 'keep'}`, async ({ page }) => {
    await startFrozen(page, 'v60')
    const monoStart = await page.evaluate(() => performance.now())
    const before = await receive(page, 5400, 10)
    for (let i = 1; i <= 10; i++) {
      await jump(page, HOUR)
      await notify(page, 10 + i)
    }
    expect(await page.evaluate(() => performance.now()) - monoStart).toBe(5400)
    const after = await receive(page, 700, 30)
    await button(page, 'Пауза').click()
    const pending = await draftOf(page)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(timeAlert(page)).toBeVisible()
    await button(page, include ? 'Добавить ≈36000 с' : 'Не добавлять ≈36000 с').click()
    const confirmed = await draftOf(page)
    const cup = await save(page)
    console.log('SAVED_CADENCE_WITNESS', JSON.stringify({ include, gaps: pending.gaps, pending: pending.samples, confirmed, curve: cup.curve }))
    expect(pending.elapsed).toBeCloseTo(6.1, 8)
    expect(pending.samples.map((p: {t: number}) => p.t)).toEqual([5.4, 6.1])
    expect(cup.curve.map(p => p.t)).toEqual([5.4, include ? 36006.1 : 6.1])
    expect(facts(cup.curve as Curve)).toEqual([[10, before], [30, after]])
    expect(cup.durationS).toBe(include ? 36006 : 6)
  })
}

test('ten immediate gaps keep live receipt attribution separate from saved cadence', async ({ page }) => {
  await startFrozen(page, 'v60')
  const before = await receive(page, 5400, 10)
  for (let i = 1; i <= 10; i++) {
    await jump(page, HOUR)
    await notify(page, 10 + i)
  }
  const after = await receive(page, 700, 30)
  await button(page, 'Пауза').click()
  await button(page, 'Добавить ≈36000 с').click()
  const xs = [...(await factPath(mass(page))).matchAll(/[ML]([\d.]+) /g)].map(match => Number(match[1]))
  // The normalized plot positions place each actual receipt after only its preceding gaps.
  // The live trace's temporary tenth-position ordering is not the saved curve.
  expect(xs).toHaveLength(12)
  expect(xs.map(x => Math.round((x - xs[0]) * 10 / (xs.at(-1)! - xs[0])))).toEqual([0,1,2,3,4,5,6,7,8,9,10,10])
  const cup = await save(page)
  expect(cup.durationS).toBe(36006)
  expect(cup.curve.map(p => p.t)).toEqual([5.4, 36006.1])
  expect(facts(cup.curve as Curve)).toEqual([[10, before], [30, after]])
})

const timerDraftKey = 'brewmate.active-brew.v1:scale-live'
const timerDraft = (page:Page) => page.evaluate(key=>localStorage.getItem(key),timerDraftKey)
const timerWitness = async (page:Page, action:'lost'|'connectionCount'|'failNextConnect') =>
  page.evaluate(action=>(window as unknown as {liveScaleWitness:ScaleWitness}).liveScaleWitness[action](),action)

for(const width of [320,390]) {
  test(`timer control Switch completion owns primary focus at ${width}px`,async({page})=>{
    await setup(page,width,'hario-switch',false)
    await button(page,'Старт').focus()
    await page.keyboard.press('Enter')
    await expect(button(page,'Пауза')).toBeFocused()
    await page.keyboard.down(' ')
    await page.clock.fastForward(181000)
    const finish=button(page,'Завершить заваривание')
    await expect(finish).toBeFocused() // RED old primary node is still Pause.
    await expect(button(page,'Пауза')).toBeEnabled()
    await page.keyboard.up(' ')
    // Held Space from Pause must not finish the brew under the new label.
    await expect(finish).toBeFocused()
    await expect(finish).toBeEnabled()
    expect(JSON.parse((await timerDraft(page))!).status).toBe('run')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Заваривание завершено',{exact:true})).toBeVisible()
    await expect(button(page,/Записать в журнал/)).toBeFocused()
    const saved=JSON.parse((await timerDraft(page))!)
    expect(saved.status).toBe('done')
    expect(saved.elapsed).toBeGreaterThanOrEqual(180)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBeNull()
  })
  test(`timer control reset requires explicit discard at ${width}px`,async({page})=>{
    await setup(page,width,'v60',true)
    await button(page,/Подключить весы/).click()
    await button(page,'Старт').click()
    await series(page,[5,10,15])
    await button(page,'Пауза').click()
    const before=await timerDraft(page)
    expect(JSON.parse(before!).samples.length).toBeGreaterThan(0)
    const elapsed=await page.getByRole('timer').innerText()
    const messages:string[]=[];let discard=false
    page.on('dialog',async d=>{messages.push(d.message());if(discard)await d.accept();else await d.dismiss()})
    await button(page,'Сброс').click()
    expect(await timerDraft(page)).toBe(before) // RED old reset deletes immediately.
    expect(messages).toEqual([expect.stringMatching(/Черновик.*кривая/i)])
    await expect(page.getByRole('timer')).toHaveText(elapsed)
    await expect(button(page,'Продолжить')).toBeVisible()
    discard=true
    await button(page,'Сброс').click()
    await expect(button(page,'Старт')).toBeEnabled()
    expect(await timerDraft(page)).toBeNull()
    expect(messages).toHaveLength(2)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBeNull()
  })
  test(`timer control storage fallback stays truthful after dismissing global warning at ${width}px`,async({page})=>{
    await setup(page,width,'v60',false)
    await page.evaluate(key=>{
      const native=Storage.prototype.setItem
      Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException('synthetic quota','QuotaExceededError');native.call(this,k,v)}
      Object.assign(window,{restoreTimerStorage:()=>{Storage.prototype.setItem=native}})
    },timerDraftKey)
    await button(page,'Старт').click()
    await expect(button(page,'Пауза')).toBeVisible()
    expect(await timerDraft(page)).toBeNull()
    const global=page.locator('.storageWarn')
    await expect(global).toBeVisible() // Existing warning does exist; manual timer intentionally continues.
    await global.getByRole('button',{name:'Закрыть'}).click()
    await expect(page.locator('.brew-clock').getByText(/Черновик заваривания не сохранён/i)).toBeVisible()
    await page.clock.runFor(1200)
    await expect(page.locator('.brew-clock').getByText(/Черновик заваривания не сохранён/i)).toBeVisible()
    await expect(button(page,'Пауза')).toBeEnabled()
    await page.evaluate(()=>(window as unknown as {restoreTimerStorage:()=>void}).restoreTimerStorage())
    await page.clock.runFor(1300)
    const recovered=JSON.parse((await timerDraft(page))!)
    expect(recovered.status).toBe('run');expect(recovered.elapsed).toBeGreaterThan(1)
    await expect(page.locator('.brew-clock').getByText(/Черновик заваривания не сохранён/i)).toHaveCount(0)
    await button(page,'Пауза').click()
    await button(page,/Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\//)
    const cups=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')??'[]'))
    expect(cups).toHaveLength(1);expect(cups[0].durationS).toBeGreaterThan(1)
  })
  test(`timer control reconnect cannot be accidentally cancelled at ${width}px`,async({page},info)=>{
    await setup(page,width,'v60',true)
    const study = process.env.VITE_BM_RECIPE_STUDY === '1'
    const scale = page.locator('.scale-inline')
    const summary = scale.locator('> summary')
    const legacy = button(page,/LFSmart Scale/)
    const assertConnected = async () => {
      if (study) {
        await expect(summary).toBeVisible()
        await expect(summary).toContainText('нет данных')
        await expect(legacy).toHaveCount(0) // The device label is not a disconnect control.
      } else {
        await expect(legacy).toBeVisible()
        await expect(legacy).toBeEnabled()
      }
    }
    const assertDeviceIdentity = async () => {
      if (!study) return
      await expect(scale).not.toHaveAttribute('open','')
      await summary.click()
      await expect(scale).toHaveAttribute('open','')
      await expect(scale.getByText('LFSmart Scale',{exact:true})).toBeVisible()
      await summary.click()
      await expect(scale).not.toHaveAttribute('open','')
    }
    const assertMass = async (g:number) => {
      if (study) {
        await expect(page.locator('.now')).toContainText(`Сейчас ${g.toFixed(1)} г`)
        await expect(summary).toContainText('на связи')
        await expect(summary).not.toContainText(`${g.toFixed(1)} г`)
      } else await expect(page.locator('.scaleWeight')).toContainText(g.toFixed(1))
    }
    await button(page,/Подключить весы/).click()
    await assertConnected()
    await assertDeviceIdentity()
    await button(page,'Старт').click()
    await series(page,[5,10])
    expect(await timerWitness(page,'connectionCount')).toBe(1)
    await timerWitness(page,'lost')
    const waiting=study ? summary : legacy
    if (study) {
      await expect(waiting).toContainText('поиск связи')
      await expect(scale).not.toHaveAttribute('open','')
    } else {
      await expect(waiting).toBeDisabled() // RED: tapping old lost-connection chip disconnects.
      await expect(waiting).toContainText(/переподключение/i)
    }
    await waiting.scrollIntoViewIfNeeded()
    const box=(await waiting.boundingBox())!
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
    if (study) {
      await expect(scale).toHaveAttribute('open','') // Opening details must not abort the pending reconnection.
      await expect(scale.getByText('LFSmart Scale',{exact:true})).toBeVisible()
      await expect(button(page,'Отключить весы')).toBeVisible()
      await expect(button(page,'Обнулить')).toBeDisabled()
      await expect(button(page,'Подключить заново')).toHaveCount(0)
      await summary.click()
      await expect(scale).not.toHaveAttribute('open','')
      await expect(summary).toContainText('поиск связи')
      await page.screenshot({path:info.outputPath('reconnect-pending.png')})
    }
    await page.clock.runFor(2200)
    expect(await timerWitness(page,'connectionCount')).toBe(2)
    await assertConnected()
    await assertDeviceIdentity()
    await notify(page,25);await assertMass(25)
    await timerWitness(page,'lost')
    if (study) await summary.click()
    await button(page,'Отключить весы').click()
    await page.clock.runFor(2200)
    expect(await timerWitness(page,'connectionCount')).toBe(2)
    await button(page,/Подключить весы/).click()
    await assertConnected()
    expect(await timerWitness(page,'connectionCount')).toBe(3)
    await timerWitness(page,'failNextConnect')
    await timerWitness(page,'lost')
    await page.clock.runFor(2200)
    if (study) {
      await expect(summary).toContainText('не подключены')
      await expect(summary).not.toContainText('поиск связи')
      await summary.click()
      await expect(scale).toHaveAttribute('open','')
      await expect(button(page,'Обнулить')).toBeDisabled()
      await page.screenshot({path:info.outputPath('reconnect-failed.png')})
    }
    await expect(button(page,'Подключить заново')).toBeEnabled()
    await button(page,'Подключить заново').click()
    await assertConnected()
    expect(await timerWitness(page,'connectionCount')).toBe(5)
    await notify(page,35);await assertMass(35)
    await expect(button(page,'Пауза')).toBeEnabled()
    await page.screenshot({path:info.outputPath('reconnect-restored.png')})
  })
  test(`timer control future mass target is not a past timed step at ${width}px`,async({page},info)=>{
    await setup(page,width,'v60',true)
    const study = process.env.VITE_BM_RECIPE_STUDY === '1'
    await button(page,/Подключить весы/).click()
    if (study) {
      const scale=page.locator('.scale-inline')
      const summary=scale.locator('> summary')
      await expect(summary).toContainText('нет данных')
      await summary.click()
      await expect(scale.getByText('LFSmart Scale',{exact:true})).toBeVisible()
      await summary.click()
      await expect(scale).not.toHaveAttribute('open','')
    } else await expect(button(page,/LFSmart Scale/)).toBeVisible()
    await button(page,'Старт').click()
    await series(page,[235,240])
    const massText = study ? 'Сейчас 240.0 г' : 'сейчас 240.0 г'
    await expect(page.locator('.brew-clock .now')).toContainText(massText)
    const steps=page.getByRole('region',{name:'План рецепта'}).getByRole('listitem')
    // Inspect weight and classes atomically: polling a negative class assertion
    // could pass only after the live reading expires.
    const snapshot = await page.evaluate(() => ({
      now:document.querySelector('.brew-clock .now')?.textContent,
      rows:[...document.querySelectorAll('.pour-plan .steps li')].map(el=>({className:el.className,current:el.getAttribute('aria-current')})),
    }))
    expect(snapshot.now).toContain(massText)
    expect(snapshot.rows[0].current).toBe('step')
    expect(snapshot.rows[1].className).not.toMatch(/\b(?:done|past)\b/) // RED while weight is actually fresh.
    expect(snapshot.rows[2].className).not.toMatch(/\b(?:done|past)\b/)
    if (study) {
      await expect(page.locator('.scale-inline > summary')).not.toContainText('240.0 г')
      await page.locator('.guided-plan-sheet > summary').click()
      await expect(steps.nth(0)).toBeVisible()
      await expect(steps.nth(0)).toHaveAttribute('aria-current','step')
    }
    await page.screenshot({path:info.outputPath('future-mass-not-past.png'),fullPage:true})
    await page.clock.fastForward(46000)
    await expect(steps.nth(0)).toHaveClass(/\bpast\b/)
    await expect(steps.nth(1)).toHaveAttribute('aria-current','step')
    await expect(steps.nth(2)).not.toHaveClass(/\b(?:done|past)\b/)
    await page.screenshot({path:info.outputPath('timed-step-advanced.png'),fullPage:true})
  })
}
