import { expect, test } from '@playwright/test'
import { formatRoute } from '../src/route'

test('Today leaves the first-bag flow alone in an empty journal', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/')
  await expect(page.getByRole('heading', { name: 'Новая пачка кофе' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Твоя неделя' })).toHaveCount(0)
})

for (const width of [320, 390]) {
  test(`Today shows recent journal facts and opens the last marked cup offline at ${width}px`, async ({ page, context, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: 740 })
    await page.addInitScript(() => {
      if (localStorage.getItem('brewmate.logs.v1') !== null) return
      const now = Date.now()
      const base = { createdAt: now, startedAt: now - 60_000, method: 'v60', doseG: 15,
        waterG: 250, tempC: 93, durationS: 45, steps: [{ duration: 45, pourTo: 250 }] }
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([
        { ...base, id: 'marked', title: 'Кения, удачная проба', beanId: 'kenya' },
        { ...base, id: 'unmarked', title: 'Другая проба', beanId: 'kenya', rating: 5 },
        { ...base, id: 'outside', title: 'Старая проба', beanId: 'another', startedAt: now - 8 * 86400_000 },
      ]))
      for (const id of ['marked', 'outside']) {
        localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([id, now]), 'Повторить')
      }
    })
    await page.goto('/#/')
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await context.setOffline(true)
    await page.reload()
    const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await prompt.isVisible()) await prompt.click()
    const summary = page.getByRole('region', { name: 'Твоя неделя' })
    await expect(summary).toContainText('Чашки: 2')
    await expect(summary).toContainText('Лоты: 1')
    await expect(summary).toContainText('«Повторить»: 1')
    await expect(summary).not.toContainText('Старая проба')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    const link = summary.getByRole('link', { name: 'К повтору: Кения, удачная проба' })
    const target = formatRoute({ name: 'entry', id: 'marked' })
    await expect(link).toHaveAttribute('href', target)
    await link.press('Enter')
    await expect(page).toHaveURL(url => url.hash === target)
  })
}
