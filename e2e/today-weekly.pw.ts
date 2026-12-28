import { expect, test } from '@playwright/test'
import { formatRoute } from '../src/route'
import type { Locator } from '@playwright/test'
import type { Recipe } from '../src/types'
import { brewPlanWitness } from '../src/brewlog/activeSession'

async function expectStackedSummary(summary: Locator) {
  const boxes = await Promise.all([
    summary.getByRole('heading', { name: 'Твоя неделя' }).boundingBox(),
    summary.getByText('Последние 7 дней').boundingBox(),
    summary.locator('.today-weekly-counts').boundingBox(),
  ])
  const [title, caption, counts] = boxes
  if (!title || !caption || !counts) throw new Error('Missing weekly layout element')
  expect(title.height).toBeLessThan(30)
  expect(caption.y).toBeGreaterThanOrEqual(title.y + title.height)
  expect(counts.y).toBeGreaterThanOrEqual(caption.y + caption.height)
  expect(Math.abs(title.x - counts.x)).toBeLessThan(1)
}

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
    await expect(summary).toContainText('2 чашки · 1 лот · 1 к повтору')
    await expectStackedSummary(summary)
    await expect(summary).not.toContainText('Старая проба')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    const link = summary.getByRole('link', { name: 'К повтору: Кения, удачная проба' })
    const target = formatRoute({ name: 'entry', id: 'marked' })
    await expect(link).toHaveAttribute('href', target)
    await link.press('Enter')
    await expect(page).toHaveURL(url => url.hash === target)
  })
}

test('Today weekly card stacks like the iPhone layout without a repeat decision', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    if (localStorage.getItem('brewmate.logs.v1') !== null) return
    const now = Date.now()
    const base = { createdAt: now, startedAt: now - 60_000, method: 'v60', doseG: 15,
      waterG: 250, tempC: 93, durationS: 45, steps: [{ duration: 45, pourTo: 250 }], beanId: 'kenya' }
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([
      { ...base, id: 'one', title: 'Кения' }, { ...base, id: 'two', title: 'Вторая чашка' },
    ]))
  })
  await page.goto('/#/')
  const summary = page.getByRole('region', { name: 'Твоя неделя' })
  await expect(summary).toContainText('2 чашки · 1 лот')
  await expect(summary.getByRole('link')).toHaveCount(0)
  await expect(page.getByText('Нет незавершённых чашек.', { exact: false })).toHaveCount(0)
  await expectStackedSummary(summary)
  await testInfo.attach('Недельная карточка · 390 px, тёмная тема', {
    body: await summary.screenshot(), contentType: 'image/png',
  })
})

// Synthetic Today hierarchy acceptance: no invented timer state or storage writes.
const todayBean = { id: 'today-bean', name: 'QA Колумбия', createdAt: 1 }
const todayPlan: Recipe = { id: 'today-v60', title: 'QA сохранённый V60', method: 'v60', beanId: todayBean.id,
  doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }], createdAt: 1 }
const todayDraftKey = 'brewmate.active-brew.v1:' + todayPlan.id
for (const width of [320, 390]) {
  for (const mode of ['empty', 'library', 'prepared', 'pause', 'done', 'opaque'] as const) {
    test(`Today priority ${mode} ${width}px`, async ({ page, context, request }, info) => {
      await request.post('/__e2e/switch', { data: { version: 'v1' } })
      const draft = mode === 'opaque' ? '{"version":99,"raw":"opaque"}' : mode === 'pause' || mode === 'done'
        ? JSON.stringify({ version: 1, recipeId: todayPlan.id, status: mode, elapsed: mode === 'done' ? 180 : 60, savedAt: 10, samples: [], planWitness: brewPlanWitness(todayPlan) }) : null
      const fixture = { 'brewmate.beans.v1': mode === 'empty' ? '[]' : JSON.stringify([todayBean]),
        'brewmate.recipes.v1': mode === 'empty' || mode === 'library' ? '[]' : JSON.stringify([todayPlan]),
        'brewmate.logs.v1': '[]', [todayDraftKey]: draft }
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.addInitScript(fixture => {
        if (sessionStorage.getItem('today-priority-seeded')) return
        sessionStorage.setItem('today-priority-seeded', '1')
        for (const [key, raw] of Object.entries(fixture)) if (raw !== null) localStorage.setItem(key, raw)
      }, fixture)
      await page.goto('/#/')
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
      const notice = page.getByRole('button', { name: 'Понятно', exact: true })
      if (await notice.isVisible()) await notice.click()
      const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
      const add = page.getByRole('button', { name: 'Добавить новую пачку', exact: true })
      const ready = page.getByRole('button', { name: process.env.VITE_BM_RECIPE_STUDY === '1' ? 'Открыть план' : 'Открыть V60', exact: true })
      const active = page.getByRole('button', { name: `${mode === 'done' ? 'Записать в журнал' : 'Продолжить'} · ${todayPlan.title}`, exact: true })
      const bytes = () => page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), Object.keys(fixture))
      expect(await bytes()).toEqual(fixture)
      if (mode === 'empty') {
        await expect(bag).toBeVisible(); await expect(add).toHaveCount(0)
      } else {
        await expect(bag).toBeHidden(); await expect(add).toHaveAttribute('aria-expanded', 'false')
        if (mode === 'prepared') {
          await expect(ready).toBeVisible(); await expect(ready).toBeInViewport({ ratio: 1 })
          expect((await ready.boundingBox())!.y).toBeLessThan((await add.boundingBox())!.y)
        } else if (mode === 'pause' || mode === 'done') {
          await expect(active).toBeVisible(); await expect(active).toBeInViewport({ ratio: 1 })
          expect((await active.boundingBox())!.y).toBeLessThan((await add.boundingBox())!.y)
          await expect(ready).toHaveCount(0)
        } else if (mode === 'library') {
          await expect(page.getByRole('button', { name: 'Выбрать зерно', exact: true })).toBeVisible()
        } else {
          await expect(ready).toHaveCount(0); await expect(active).toHaveCount(0)
          await expect(page.getByRole('status').filter({ hasText: 'Незавершённое заваривание' })).toBeVisible()
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      const shot = info.outputPath('today.png')
      await page.screenshot({ path: shot })
      await info.attach(`Today ${mode} ${width}`, { path: shot, contentType: 'image/png' })
      if (mode === 'library') {
        await add.press('Enter')
        const collapse = page.getByRole('button', { name: 'Свернуть добавление пачки', exact: true })
        await expect(collapse).toHaveAttribute('aria-expanded', 'true')
        await bag.getByRole('button', { name: 'Ввести вручную', exact: true }).click()
        await bag.getByLabel('Название зерна').fill('QA черновик')
        await collapse.click()
        await expect(bag).toBeHidden(); await expect(add).toBeFocused(); expect(await bytes()).toEqual(fixture)
        await add.click(); await expect(bag.getByLabel('Название зерна')).toHaveValue('QA черновик')
        await page.screenshot({ path: info.outputPath('draft-reopened.png') })
        await context.setOffline(true)
        await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
        await expect(page.getByRole('heading', { name: 'QA черновик', exact: true })).toBeVisible()
        expect(JSON.parse((await bytes())['brewmate.beans.v1']!)).toHaveLength(2)
        expect((await bytes())['brewmate.recipes.v1']).toBe(fixture['brewmate.recipes.v1'])
        expect((await bytes())['brewmate.logs.v1']).toBe('[]')
      } else if (mode === 'prepared') {
        await context.setOffline(true)
        const response = await page.reload(); expect(response?.fromServiceWorker()).toBe(true)
        await expect(ready).toBeVisible(); await expect(bag).toBeHidden(); expect(await bytes()).toEqual(fixture)
        await ready.press('Enter'); await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
        expect(await bytes()).toEqual(fixture)
      } else {
        expect(await bytes()).toEqual(fixture)
        await expect(page.getByRole('timer')).toHaveCount(0)
        if (mode === 'pause' || mode === 'done') {
          await active.press('Enter')
          await expect(page).toHaveURL(/#\/brew\/today-v60$/)
          await expect(page.getByRole('button', { name: mode === 'done' ? /Записать в журнал/ : 'Продолжить', exact: mode === 'pause' })).toBeVisible()
          expect((await bytes())['brewmate.logs.v1']).toBe('[]')
          expect((await bytes())['brewmate.recipes.v1']).toBe(fixture['brewmate.recipes.v1'])
        }
      }
    })
  }
}

for (const width of [320, 390]) {
  test(`Today priority stale guard ${width}px`, async ({ page, request }) => {
    await request.post('/__e2e/switch', { data: { version: 'v1' } })
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ plan, bean }) => {
      if (sessionStorage.getItem('today-stale-seeded')) return
      sessionStorage.setItem('today-stale-seeded', '1')
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    }, { plan: todayPlan, bean: todayBean })
    await page.goto('/#/')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    const ready = page.getByRole('button', { name: process.env.VITE_BM_RECIPE_STUDY === '1' ? 'Открыть план' : 'Открыть V60', exact: true })
    await expect(ready).toBeVisible()
    // Same-document write deliberately produces no storage event: exercise the existing click-time guard.
    const changed = JSON.stringify([{ ...todayPlan, doseG: 16 }])
    await page.evaluate(raw => localStorage.setItem('brewmate.recipes.v1', raw), changed)
    await ready.press('Enter')
    await expect(page).toHaveURL(/#\/$/)
    await expect(ready).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: 'Быстрый переход недоступен' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Добавить новую пачку', exact: true })).toHaveAttribute('aria-expanded', 'false')
    expect(await page.evaluate(key => [localStorage.getItem('brewmate.recipes.v1'), localStorage.getItem(key)], todayDraftKey)).toEqual([changed, null])
  })
}

test('Today priority collapsed bag draft survives PWA activation at 390px', async ({ page, request }) => {
  await request.post('/__e2e/switch', { data: { version: 'v1' } })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(bean => {
    if (!localStorage.getItem('brewmate.beans.v1')) localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    sessionStorage.setItem('today-priority-docs', String(Number(sessionStorage.getItem('today-priority-docs') || '0') + 1))
    navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('today-priority-controller', 'changed'))
  }, todayBean)
  await page.goto('/#/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  const add = page.getByRole('button', { name: 'Добавить новую пачку', exact: true })
  await add.click()
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.getByRole('button', { name: 'Ввести вручную', exact: true }).click()
  await bag.getByLabel('Название зерна').fill('QA не сохранённая пачка')
  await page.getByRole('button', { name: 'Свернуть добавление пачки', exact: true }).click()
  await expect(bag).toBeHidden()
  const before = await page.evaluate(() => ({ beans: localStorage.getItem('brewmate.beans.v1'), docs: sessionStorage.getItem('today-priority-docs') }))
  await page.evaluate(() => sessionStorage.removeItem('today-priority-controller'))
  await request.post('/__e2e/switch', { data: { version: 'v2' } })
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() }).catch(() => undefined)
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('today-priority-controller'))).toBe('changed')
  await expect(page.getByText('Обновление ожидает подтверждения зерна')).toBeVisible()
  await add.click()
  await expect(bag.getByLabel('Название зерна')).toHaveValue('QA не сохранённая пачка')
  expect(await page.evaluate(() => ({ beans: localStorage.getItem('brewmate.beans.v1'), docs: sessionStorage.getItem('today-priority-docs') }))).toEqual(before)
})
