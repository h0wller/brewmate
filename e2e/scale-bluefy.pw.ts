import { expect, test } from '@playwright/test'

test('scale pairing offers Bluefy only when an Apple mobile browser lacks Web Bluetooth', async ({ context }) => {
  const recipe = { id: 'scale-help', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
    tempC: 93, steps: [{ duration: 45, pourTo: 250 }], createdAt: 1, updatedAt: 1 }
  for (const available of [false, true]) {
    const page = await context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    try {
      await page.addInitScript(({ recipe, available }) => {
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone' })
        Object.defineProperty(navigator, 'bluetooth', { configurable: true,
          value: available ? { requestDevice: async () => { throw { name: 'NotFoundError' } } } : undefined,
        })
        localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
      }, { recipe, available })
      await page.goto('/#/brew/scale-help', { waitUntil: 'domcontentloaded' })
      const consent = page.getByRole('button', { name: 'Понятно', exact: true })
      if (await consent.isVisible()) await consent.click()
      const connect = page.getByRole('button', { name: /Подключить весы/ })
      const help = page.getByText('Весы на iPhone и iPad: через Bluefy', { exact: true })
      await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
      if (available) {
        await expect(connect).toBeVisible()
        await expect(help).toHaveCount(0)
        await connect.click()
        const notSelected = page.getByRole('status').filter({ hasText: 'Весы не выбраны.' })
        await expect(notSelected).toBeVisible()
        await expect(connect).toBeEnabled()
        await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
        await connect.click()
        await expect(notSelected).toBeVisible()
        await page.getByRole('button', { name: 'Старт', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
      } else {
        await expect(connect).toHaveCount(0)
        await help.click()
        await expect(page.getByRole('link', { name: 'Bluefy', exact: true }))
          .toHaveAttribute('href', 'https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055')
        await expect(page.getByText('Рецепты из Safari не появятся в Bluefy автоматически.', { exact: false })).toBeVisible()
        await expect(page.locator('.scaleBox code')).toHaveText(new URL(page.url()).origin + '/#/')
      }
    } finally { await page.close() }
  }
})

for (const width of [320, 390]) {
  for (const kind of ['unknown', 'wrong-profile', 'confirmed'] as const) {
    test(`scale GATT boundary: ${kind} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.addInitScript(({ kind }) => {
        localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
          id: 'scale-boundary', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
          tempC: 93, steps: [{ duration: 45, pourTo: 250 }], createdAt: 1, updatedAt: 1,
        }]))
        const canonical = (short: string) => '0000' + short + '-0000-1000-8000-00805f9b34fb'
        const writes: { uuid: string; bytes: number[] }[] = []
        const subscriptions: string[] = []
        let connects = 0
        const packet = [0xca, 0x02, 0x06, 0xfa, 0, 0, 0, 0, 4, 0]
        const data = new Uint8Array([...packet, packet.reduce((a, b) => a ^ b)])
        const char = (short: string, write: boolean, notify: boolean) => Object.assign(new EventTarget(), {
          uuid: canonical(short), properties: { write, notify },
          value: new DataView(data.buffer),
          startNotifications: async () => { subscriptions.push(short) },
          stopNotifications: async () => {},
          writeValueWithResponse: async (bytes: Uint8Array) => { writes.push({ uuid: short, bytes: [...bytes] }) },
        })
        const reader = char('fff4', false, true)
        const writer = char('fff1', true, false)
        const other = char('fff5', true, true)
        const device = Object.assign(new EventTarget(), {
          name: kind === 'unknown' ? 'Other Scale' : 'LFSmart Scale',
          gatt: {
            connect: async () => { connects++ },
            disconnect: () => {},
            getPrimaryServices: async () => [{
              uuid: canonical('fff0'),
              getCharacteristics: async () => kind === 'wrong-profile' ? [reader, other] : [reader, writer, other],
            }],
          },
        })
        Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device } })
        Object.assign(window, { scaleWitness: {
          writes, subscriptions, connects: () => connects,
          notify: (wrong = false) => (wrong ? other : reader).dispatchEvent(new Event('characteristicvaluechanged')),
          lost: () => device.dispatchEvent(new Event('gattserverdisconnected')),
        } })
      }, { kind })
      await page.goto('/#/brew/scale-boundary', { waitUntil: 'domcontentloaded' })
      const consent = page.getByRole('button', { name: 'Понятно', exact: true })
      if (await consent.isVisible()) await consent.click()
      await page.getByRole('button', { name: /Подключить весы/ }).click()
      if (kind !== 'confirmed') {
        await expect(page.getByRole('alert')).toContainText('Команды не отправлены')
        await page.evaluate(() => (window as any).scaleWitness.notify(true))
        await expect(page.locator('.scaleWeight')).toHaveCount(0)
        await expect(page.getByRole('button', { name: /Обнулить/ })).toHaveCount(0)
        // Let the old delayed handshake deadline elapse.
        await page.waitForTimeout(700)
        expect(await page.evaluate(() => (window as any).scaleWitness.writes)).toEqual([])
        if (kind === 'unknown') expect(await page.evaluate(() => (window as any).scaleWitness.connects())).toBe(0)
        expect(await page.evaluate(() => (window as any).scaleWitness.subscriptions)).toEqual([])
        await page.getByRole('button', { name: 'Старт', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
      } else {
        const connected = page.locator('.scale-device')
        await expect(connected).toHaveText('LFSmart Scale')
        await connected.click()
        await expect(page.locator('.scale-state')).toHaveText('Подключены')
        await expect(page.getByRole('button', { name: /LFSmart Scale/ })).toHaveCount(0)
        await expect(page.getByText('Нет свежего показания')).toBeVisible()
        await expect.poll(() => page.evaluate(() => (window as any).scaleWitness.writes)).toEqual([{ uuid: 'fff1', bytes: [6, 15, 0, 0] }])
        expect(await page.evaluate(() => (window as any).scaleWitness.subscriptions)).toEqual(['fff4'])
        await page.evaluate(() => (window as any).scaleWitness.notify(true))
        await expect(page.locator('.scaleWeight')).toHaveCount(0)
        await page.evaluate(() => (window as any).scaleWitness.notify())
        await expect(page.locator('.scaleWeight')).toContainText('25.0')
        await page.locator('.scale-options > summary').click()
        await page.getByRole('button', { name: 'Обнулить в приложении', exact: true }).click()
        await expect(page.locator('.scaleWeight')).toContainText('0.0')
        expect(await page.evaluate(() => (window as any).scaleWitness.writes)).toEqual([{ uuid: 'fff1', bytes: [6, 15, 0, 0] }])
        await page.getByRole('button', { name: 'Обнулить весы', exact: true }).click()
        await expect.poll(() => page.evaluate(() => (window as any).scaleWitness.writes.length)).toBe(2)
        expect(await page.evaluate(() => (window as any).scaleWitness.writes.map((w: {uuid: string}) => w.uuid))).toEqual(['fff1', 'fff1'])
        await page.getByRole('button', { name: 'Диагностика весов', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Скачать лог', exact: true })).toBeVisible()
        await expect(page.getByPlaceholder('hex')).toHaveCount(0)
        await page.getByRole('button', { name: 'Миллилитры', exact: true }).click()
        await expect.poll(() => page.evaluate(() => (window as any).scaleWitness.writes.length)).toBe(3)
        await page.getByRole('button', { name: 'Граммы', exact: true }).click()
        await expect.poll(() => page.evaluate(() => (window as any).scaleWitness.writes.length)).toBe(4)
        expect(await page.evaluate(() => (window as any).scaleWitness.writes.every((w: {uuid: string}) => w.uuid === 'fff1'))).toBe(true)
        await page.evaluate(() => (window as any).scaleWitness.lost())
        await expect(page.locator('.scaleWeight')).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Обнулить в приложении', exact: true })).toBeDisabled()
        await page.getByRole('button', { name: 'Отключить весы', exact: true }).click()
        await page.evaluate(() => (window as any).scaleWitness.notify())
        await expect(page.locator('.scaleWeight')).toHaveCount(0)
        await expect(page.getByRole('button', { name: /Подключить весы/ })).toBeEnabled()
      }
    })
  }
}
