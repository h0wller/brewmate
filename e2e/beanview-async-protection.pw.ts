import { openBeanPassport, openBeanContext } from './bean-disclosures'
import { expect, test, type Page, type Route } from '@playwright/test'

// Genuine decodable image; proxy responses use its actual contract, not BYOK chat payloads.
const image = { name: 'bag.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGN8tD6fgRTARJLqUQ2jGoaUBgBQ3QIggE2fygAAAABJRU5ErkJggg==', 'base64') }
const raw = (page: Page) => page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))
const aiButton = (page: Page) => page.getByRole('button', { name: /Фото пачки → AI-рецепт/ })
const photoButton = (page: Page) => page.getByRole('button', { name: /Оценить обжарку по фото/ })
const card = (page: Page) => page.locator('.aiResult')
const nameInput = (page: Page) => page.getByLabel('Название', { exact: true })
async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 })
  await page.addInitScript(() => {
    // Observe actual consumption of the intercepted response, not merely
    // route.fulfill returning. No mock of the production result handler.
    document.addEventListener('DOMContentLoaded', () => {
      const original = Response.prototype.json
      Response.prototype.json = async function () {
        const value = await original.call(this)
        const marker = this.headers.get('x-qa-scan')
        if (marker) setTimeout(() => document.documentElement.setAttribute('data-qa-scan-read', marker), 0)
        return value
      }
    }, { once: true })
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
      grinder: { id: 'timemore-c3-esp', label: 'C3 ESP Pro', profileId: '01234567-1234-4321-8123-456789abcdef' },
      calibration: { medium: '48 кликов' },
    }))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ id: 'mix', name: '60/30', gh: 60, alkalinity: 30 }]))
    if (!localStorage.getItem('brewmate.beans.v1')) localStorage.setItem('brewmate.beans.v1', JSON.stringify([{ id: 'lot', name: 'Исходное зерно', createdAt: 1 }]))
  })
  await page.goto('/#/beans/lot')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await openBeanPassport(page)
  await expect(nameInput(page)).toHaveValue('Исходное зерно')
  await page.getByRole('button', { name: 'V60', exact: true }).click()
  await page.getByRole('button', { name: '15 г', exact: true }).click()
  await expect(aiButton(page)).toBeEnabled()
}
async function upload(page: Page, photo = false) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), (photo ? photoButton(page) : aiButton(page)).click()])
  await chooser.setFiles(image)
}
async function requests(page: Page) {
  const pending: Array<{ route: Route; release: () => void; done: Promise<void> }> = []
  page.on('close', () => pending.forEach(req => req.release()))
  await page.route('**/api/vision', async route => {
    const gate = Promise.withResolvers<void>()
    const done = Promise.withResolvers<void>()
    pending.push({ route, release: gate.resolve, done: done.promise })
    await gate.promise
    done.resolve()
  })
  return {
    async take(n: number) {
      await expect.poll(() => pending.length).toBeGreaterThanOrEqual(n)
      const req = pending[n - 1]
      expect(req.route.request().postDataJSON()).toMatchObject({ task: 'package', image: expect.stringMatching(/^data:image\//) })
      return async (name: string) => {
        await req.route.fulfill({ headers: { 'x-qa-scan': String(n) }, json: { result: { bean: { name, origin: 'AI origin', roastLevel: 'light' }, recipe: { title: name + ' · рецепт' } } } })
        req.release()
        await req.done
        await expect(page.locator('html')).toHaveAttribute('data-qa-scan-read', String(n))
        // Let the promise continuations and UI commit complete before checking
        // persisted data and absence of a stale card.
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      }
    },
  }
}
test.use({ serviceWorkers: 'block' })
for (const width of [320, 390]) {
  test('A→B→A discards delayed recognition and leaves same bean bytes at ' + width, async ({ page }) => {
    await open(page, width)
    const before = await raw(page)
    const req = await requests(page)
    await upload(page)
    const resolve = await req.take(1)
    await page.getByRole('button', { name: 'Френч-пресс', exact: true }).click()
    await page.getByRole('button', { name: 'V60', exact: true }).click()
    await resolve('Устаревший ответ')
    await expect(aiButton(page)).toBeEnabled()
    await expect(nameInput(page)).toHaveValue('Исходное зерно')
    await expect(card(page)).toHaveCount(0)
    expect(await raw(page)).toBe(before)
  })
  test('manual edit invalidates old request, newer scan can complete at ' + width, async ({ page }) => {
    await open(page, width)
    const req = await requests(page)
    await upload(page)
    const old = await req.take(1)
    await nameInput(page).fill('Ручная правка')
    await expect.poll(async () => JSON.parse((await raw(page))!)[0].name).toBe('Ручная правка')
    await page.getByRole('button', { name: '18 г', exact: true }).click()
    await expect(aiButton(page)).toBeEnabled()
    await upload(page)
    const fresh = await req.take(2)
    const before = await raw(page)
    await old('Старое зерно')
    await expect(page.getByRole('button', { name: /Думаю/ })).toBeVisible()
    await expect(nameInput(page)).toHaveValue('Ручная правка')
    expect(await raw(page)).toBe(before)
    await fresh('Новое зерно')
    await expect(card(page)).toContainText('Новое зерно')
    await expect(card(page)).toContainText('18 г кофе')
    await expect(aiButton(page)).toBeEnabled()
    await nameInput(page).fill('Моя запись')
    await expect(card(page)).toHaveCount(0)
    await expect.poll(async () => JSON.parse((await raw(page))!)[0].name).toBe('Моя запись')
  })
  test('photo analysis supersedes AI and releases both controls at ' + width, async ({ page }) => {
    await open(page, width)
    const req = await requests(page)
    await upload(page)
    const old = await req.take(1)
    await upload(page, true)
    await expect(photoButton(page)).toBeVisible()
    await expect.poll(async () => JSON.parse((await raw(page))!)[0].agtron).toBeGreaterThan(0)
    const before = await raw(page)
    await old('Старое зерно')
    await expect(aiButton(page)).toBeEnabled()
    await expect(nameInput(page)).toHaveValue('Исходное зерно')
    await expect(card(page)).toHaveCount(0)
    expect(await raw(page)).toBe(before)
    await expect(page.getByText('Запись (зерно) изменилась. Устаревший результат не применён.', { exact: true })).toHaveCount(0)
    await upload(page)
    const fresh = await req.take(2)
    await fresh('Новая пачка')
    await expect(card(page)).toContainText('Новая пачка')
    await expect(aiButton(page)).toBeEnabled()
  })
  test('named water and manual grind change invalidate request without changing recipe storage at ' + width, async ({ page }) => {
    await open(page, width)
    const req = await requests(page)
    const before = await raw(page)
    const recipes = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
    await upload(page)
    const old = await req.take(1)
    await openBeanContext(page)
    await page.getByLabel('Плановая вода', { exact: true }).selectOption('profile:mix')
    await page.getByLabel('Настройка помола', { exact: true }).fill('50 кликов')
    await old('Старая вода')
    await expect(card(page)).toHaveCount(0)
    expect(await raw(page)).toBe(before)
    await expect(aiButton(page)).toBeEnabled()
    await upload(page)
    const fresh = await req.take(2)
    await fresh('Свежий план')
    await expect(card(page)).toContainText('Свежий план')
    await expect(card(page)).toContainText('60/30')
    await expect(card(page)).toContainText('50 кликов')
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(recipes)
  })
  test('leaving the page before reply preserves saved bean at ' + width, async ({ page }) => {
    await open(page, width)
    const before = await raw(page)
    const req = await requests(page)
    await upload(page)
    const old = await req.take(1)
    await page.goto('/#/beans')
    await expect(page).toHaveURL(/#\/beans$/)
    await expect(nameInput(page)).toHaveCount(0)
    await old('Устаревший ответ')
    await page.goto('/#/beans/lot')
    await openBeanPassport(page)
    await expect(nameInput(page)).toHaveValue('Исходное зерно')
    expect(await raw(page)).toBe(before)
  })
}

for(const width of [320,390]) test('Moccamaster automatic heating on AI photo recipe '+width,async({page})=>{
 await open(page,width);await page.getByRole('button',{name:'Moccamaster',exact:true}).click();const req=await requests(page);await upload(page);const resolve=await req.take(1);await resolve('Пачка Moccamaster');await expect(card(page)).toContainText('автонагрев');await expect(card(page)).not.toContainText('°C');expect(await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
 await card(page).getByRole('button',{name:'Открыть рецепт →'}).click();await expect(page.getByLabel('Температура, °C',{exact:true})).toHaveValue('94')
})
