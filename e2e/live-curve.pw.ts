import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

type Method = 'v60' | 'hario-switch'
type ScaleWitness = { notify(g: number, unit?: number, source?: 'other' | 'previous'): void; lost(): void }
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
    const device = Object.assign(new EventTarget(), {
      name: 'LFSmart Scale',
      gatt: {
        connect: async () => { previous = reader; reader = characteristic('fff4', false, true); other = characteristic('fff5', true, true) },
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

    // A site tare invalidates continuity even when the previous reading is reused by UI.
    const beforeTare = segments(afterGap)
    await button(page, 'Tare (сайт)').click()
    await series(page, [55, 60, 65, 70])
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
    await button(page, 'Tare (весы)').click()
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
    await button(page, /LFSmart Scale/).click()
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
