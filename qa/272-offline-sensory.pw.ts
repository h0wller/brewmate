import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

test('actual offline sensory evaluation, dose trial, comparison and cold repeat', async ({ request }) => {
  test.setTimeout(90_000)
  const roots = await Promise.all(['known', 'fresh'].map(s => mkdtemp(join(tmpdir(), 'bm272-' + s))))
  const launch = (dir: string, offline = false) => chromium.launchPersistentContext(dir, {
    executablePath: process.env.BREWMATE_E2E_CHROMIUM_PATH || undefined,
    baseURL: 'http://127.0.0.1:4173', viewport: { width: 390, height: 844 }, offline,
  })
  let context = await launch(roots[0])
  try {
    let page = context.pages()[0]
    const raw = () => page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    const records = async () => JSON.parse((await raw()) ?? '[]') as BrewLog[]
    const recipes = async () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[])
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.goto('/#/')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await context.setOffline(true)
    await page.reload()
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    expect(await records()).toEqual([])
    await page.getByRole('button', { name: 'Начать с V60', exact: true }).click()
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    const initial = (await recipes())[0]
    expect(initial.doseG).toBe(15)
    await page.getByText(initial.title, { exact: true }).click()
    await page.clock.install()
    const brew = async () => {
      await page.getByRole('button', { name: 'Старт', exact: true }).click()
      await page.clock.fastForward(181_000)
      await page.getByRole('button', { name: /Записать в журнал/ }).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    }
    await brew()
    const [unrated] = await records()
    expect(unrated.doseG).toBe(15)
    await page.getByRole('button', { name: 'Оценка: 2 из 5', exact: true }).click()
    await page.getByRole('button', { name: 'Водянисто', exact: true }).click()
    await expect.poll(async () => (await records())[0]).toMatchObject({
      rating: 2, taste: 'weak', provenance: { version: 1, fields: { rating: { kind: 'user_reported' }, taste: { kind: 'user_reported' } } },
    })
    const [first] = await records()
    const beforeAdvice = await raw()
    const recipesBeforeAdvice = await recipes()
    await page.getByRole('button', { name: 'Открыть компаньона' }).click()
    const chat = page.locator('.companion-panel')
    await chat.getByRole('button', { name: 'Совет по экстракции', exact: true }).click()
    await expect(chat.getByRole('log', { name: 'Сообщения компаньона' })).toContainText('с 15 до 15.8 г')
    expect(await raw()).toBe(beforeAdvice)
    expect(await recipes()).toEqual(recipesBeforeAdvice)
    await chat.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await page.getByRole('button', { name: 'Создать отдельный пробный рецепт', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    const trialId = decodeURIComponent(new URL(page.url()).hash.split('/').at(-1)!)
    const trial = (await recipes()).find(r => r.id === trialId)!
    expect(trial.id).not.toBe(initial.id)
    expect(trial).toMatchObject({ doseG: 15.8, waterG: initial.waterG, tempC: initial.tempC, steps: initial.steps,
      trial: { sourceLogId: first.id, variable: 'dose', baselineTaste: 'weak' } })
    expect(trial.grind).toEqual(initial.grind)
    expect((await recipes()).find(r => r.id === initial.id)).toEqual(initial)
    expect(await raw()).toBe(beforeAdvice)
    await brew()
    await page.getByRole('button', { name: 'Оценка: 4 из 5', exact: true }).click()
    await page.getByRole('button', { name: 'Баланс', exact: true }).click()
    await expect.poll(async () => (await records())[0]).toMatchObject({
      rating: 4, taste: 'balanced', provenance: { version: 1, fields: { rating: { kind: 'user_reported' }, taste: { kind: 'user_reported' } } },
    })
    const [second, unchanged] = await records()
    expect(await records()).toHaveLength(2)
    expect(unchanged).toEqual(first)
    expect(second).toMatchObject({ doseG: 15.8, waterG: first.waterG, tempC: first.tempC, steps: first.steps, trial: trial.trial })
    expect(second.grind).toEqual(first.grind)
    for (const log of [first, second]) for (const k of ['finalG', 'curve', 'tds']) expect(log).not.toHaveProperty(k)
    console.log('Synthetic sensory evidence: 2/5 weak -> 4/5 balanced; distinct trial, confirmed provenance, original recipe untouched')
    const saved = await raw()
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByText('Журнал', { exact: true }).click()
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    await panel.getByLabel('Первая чашка').selectOption(first.id)
    await panel.getByLabel('Вторая чашка').selectOption(second.id)
    await expect(panel.getByRole('row', { name: /Доза по плану/ }).getByRole('cell')).toHaveText(['15 г', '15.8 г'])
    await expect(panel.getByRole('row', { name: /Оценка чашки/ }).getByRole('cell')).toHaveText(['2 / 5', '4 / 5'])
    await expect(panel.getByRole('row', { name: /Отметка вкуса/ }).getByRole('cell')).toHaveText(['Водянисто', 'Баланс'])
    expect(await raw()).toBe(saved)
    console.log('Offline comparison: both reported ratings and tastes, journal bytes unchanged')
    await context.close()
    const fresh = await launch(roots[1], true)
    try { await expect(fresh.pages()[0].goto('/#/journal')).rejects.toThrow('ERR_INTERNET_DISCONNECTED') }
    finally { await fresh.close() }
    context = await launch(roots[0], true)
    page = context.pages()[0]
    const response = await page.goto('/#/journal/' + second.id)
    expect(response?.fromServiceWorker()).toBe(true)
    expect(await raw()).toBe(saved)
    await expect(page.getByRole('button', { name: 'Оценка: 4 из 5', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Баланс', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Создать рецепт по плану записи', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
    const repeatId = decodeURIComponent(new URL(page.url()).hash.split('/').at(-1)!)
    const repeat = (await recipes()).find(r => r.id === repeatId)!
    expect(repeat).toMatchObject({ doseG: 15.8, waterG: second.waterG, tempC: second.tempC, steps: second.steps })
    expect(await raw()).toBe(saved)
    console.log('Cold offline repeat: title=%j, dose=%d, timer idle; journal bytes unchanged', repeat.title, repeat.doseG)
    for (const k of ['rating', 'taste', 'provenance', 'finalG', 'curve', 'tds', 'trial']) expect(repeat).not.toHaveProperty(k)
    expect(repeat.grind).toEqual(second.grind)
    expect(repeat.title).toMatch(/^Повтор · /)
  } finally {
    await context.close()
    await Promise.all(roots.map(dir => rm(dir, { recursive: true, force: true })))
  }
})
