import { createRequire } from 'node:module'
import { expect, test } from '@playwright/test'

const decodeInvite = (invite: import('@playwright/test').Locator, decoder: string) =>
  invite.evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas
    return { width, height, rgba: Array.from(canvas.getContext('2d')!.getImageData(0, 0, width, height).data) }
  }).then(({ rgba, width, height }) => {
    const decode = createRequire(import.meta.url)(decoder)
    return decode(Uint8ClampedArray.from(rgba), width, height)?.data
  })

test('two isolated mobile profiles enter the same blind cupping room', async ({ browser, baseURL }) => {
  const options = { baseURL, viewport: { width: 390, height: 844 } }
  const host = await browser.newContext(options)
  const first = await browser.newContext(options)
  const second = await browser.newContext(options)
  try {
    const owner = await host.newPage(), a = await first.newPage(), b = await second.newPage()
    await owner.goto('/')
    await expect(owner.getByLabel('Количество образцов')).toBeHidden()
    await owner.getByRole('button', { name: 'Создать комнату' }).click()
    const invite = owner.getByRole('img', { name: 'QR-код для входа в комнату' })
    await expect(invite).toBeVisible()
    await expect.poll(() => invite.evaluate((canvas: HTMLCanvasElement) => canvas.width === canvas.height && canvas.width > 300)).toBe(true)
    const decoder = process.env.BREWMATE_QR_DECODER
    const expected = new URL('/', owner.url())
    expected.hash = new URL(owner.url()).hash
    const link = decoder ? await decodeInvite(invite, decoder) : expected.href
    expect(link).toBe(expected.href)
    const hostRecord = await owner.evaluate(hash => JSON.parse(localStorage.getItem('bm-cupping-prototype:' + hash.slice(1))!), expected.hash)
    expect(link).not.toContain(hostRecord.host)
    for (const phone of [a, b]) await phone.goto(link)
    for (const phone of [a, b]) {
      await expect(phone.getByRole('status')).toContainText('Ждём, пока ведущий создаст каппинг')
      await expect(phone.getByRole('button', { name: 'Создать каппинг', exact: true })).toBeHidden()
      await expect(phone.getByRole('button', { name: 'Отправить оценки' })).toBeHidden()
    }
    await a.route(/\/rooms\/[a-f0-9]{32}$/, route => route.abort(), { times: 1 })
    await expect(a.getByRole('status')).toContainText('Нет связи')
    await owner.getByLabel('Количество образцов').fill('2')
    await owner.getByRole('button', { name: 'Создать каппинг', exact: true }).click()
    await expect(owner).toHaveURL(link)
    await expect(invite).toBeVisible()
    for (const phone of [a, b]) await expect(phone.getByText('Образцы: A, B')).toBeVisible()
    for (const phone of [a, b]) await expect(phone.getByRole('img', { name: 'QR-код для входа в комнату' })).toBeHidden()
    const lot = (page: typeof a, name: string) => page.getByRole('group', { name: 'Образец ' + name, exact: true })
    const ratings = (page: typeof a, name: string) => lot(page, name).getByLabel(/^Качество:/)
    const fillCard = async (page: typeof a, name: string, value: string, note?: string) => {
      for (const select of await ratings(page, name).all()) await select.selectOption(value)
      await lot(page, name).getByLabel('Я проверил все пять чашек').check()
      if (note) await lot(page, name).getByLabel('Заметки к качеству').fill(note)
    }
    await expect(ratings(a, 'A')).toHaveCount(8)
    await expect(ratings(a, 'A').first()).toHaveValue('')
    await expect(a.getByRole('button', { name: 'Отправить оценки' })).toBeDisabled()
    await fillCard(a, 'A', '5', 'Карамель-A')
    await fillCard(a, 'B', '7')
    await expect(lot(a, 'A').getByText('Итог SCA-104: 79,00')).toBeVisible()
    await expect(lot(a, 'B').getByText('Итог SCA-104: 89,50')).toBeVisible()
    const firstCup = lot(a, 'B').getByRole('group', { name: 'Чашка 1', exact: true })
    await firstCup.getByLabel('Неоднородная').check()
    await expect(a.getByRole('button', { name: 'Отправить оценки' })).toBeDisabled()
    await firstCup.getByLabel('Неоднородная').uncheck()
    await lot(a, 'B').getByLabel('Я проверил все пять чашек').check()
    await a.reload()
    await expect(ratings(a, 'A').first()).toHaveValue('5')
    await expect(ratings(a, 'B').first()).toHaveValue('7')
    await expect(lot(a, 'A').getByLabel('Заметки к качеству')).toHaveValue('Карамель-A')
    await first.setOffline(true)
    await a.getByRole('button', { name: 'Отправить оценки' }).click()
    await expect(a.getByRole('status')).toContainText('Нет связи')
    await first.setOffline(false)
    // The server accepted this write, but its response did not reach the participant.
    await a.route('**/rooms/*/submit', async route => {
      const response = await route.fetch()
      expect(response.status()).toBe(201)
      await route.abort()
    }, { times: 1 })
    await a.getByRole('button', { name: 'Отправить оценки' }).click()
    await expect(a.getByRole('status')).toContainText('Можно повторить отправку')
    await a.getByRole('button', { name: 'Отправить оценки' }).click()
    await expect(a.getByRole('status')).toHaveText('Оценки приняты.')
    await expect(ratings(b, 'A').first()).toHaveValue('')
    await fillCard(b, 'A', '7', 'Ягоды-B')
    await fillCard(b, 'B', '5')
    await b.getByRole('button', { name: 'Отправить оценки' }).click()
    await expect(b.getByRole('status')).toHaveText('Оценки приняты.')
    const refresh = (page: typeof owner) => page.getByRole('button', { name: 'Обновить статус комнаты' }).click()
    await refresh(owner)
    await expect(owner.getByText('Отправлено карточек: 2')).toBeVisible()
    await expect(owner.getByRole('table', { name: 'Оценки участников' })).toBeHidden()
    await refresh(a)
    await expect(a.getByRole('table', { name: 'Оценки участников' })).toBeHidden()
    await owner.getByRole('button', { name: 'Раскрыть оценки и завершить приём' }).click()
    await refresh(a)
    const table = a.getByRole('table', { name: 'Оценки участников' })
    await expect(table.getByRole('row')).toHaveCount(3)
    const result = (row: number, lot: number) => table.getByRole('row').nth(row).getByRole('cell').nth(lot)
    await expect(result(1, 1).locator('strong')).toHaveText('79,00')
    await expect(result(1, 1).locator('p')).toHaveText('Карамель-A')
    await expect(result(1, 2).locator('strong')).toHaveText('89,50')
    await expect(result(2, 1).locator('strong')).toHaveText('89,50')
    await expect(result(2, 1).locator('p')).toHaveText('Ягоды-B')
    await expect(result(2, 2).locator('strong')).toHaveText('79,00')
    await result(1, 1).getByText('Поля карточки', { exact: true }).click()
    await expect(result(1, 1).getByText('Аромат сухого кофе: 5', { exact: true })).toBeVisible()
  } finally { await Promise.all([host.close(), first.close(), second.close()]) }
})

test('QR encodes the configured HTTPS origin rather than the internal host', async ({ page }) => {
  const decoder = process.env.BREWMATE_QR_DECODER
  test.skip(!decoder, 'Independent QR decoder not configured')
  const staging = 'https://cupping.example.test'
  // Combine the real browser render with a synthetic canonical origin; the
  // companion Node test proves this value is emitted only to the host.
  await page.route(/\/rooms\/[a-f0-9]{32}$/, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), inviteOrigin: staging } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Создать комнату' }).click()
  const invite = page.getByRole('img', { name: 'QR-код для входа в комнату' })
  await expect(invite).toBeVisible()
  expect(await decodeInvite(invite, decoder!)).toBe(staging + '/' + new URL(page.url()).hash)
})
