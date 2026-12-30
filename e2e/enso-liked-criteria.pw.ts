import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { Recipe } from '../src/types'

const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const cooling = 'Проверить сладость при остывании. Сравни сладость тёплой и остывшей чашки. Недостаток сладости не означает, что кофе слабый. Если хочется новой пробы, измени только один параметр вручную.'
const setup = 'Сначала нужна исходная настройка помола. Запиши настройку той же кофемолки в исходной чашке. Не переношу число на чужую шкалу.'
const intensity = 'Вся чашка слишком интенсивная'
const base = 'Новая базовая чашка с текущей кофемолкой'

// P1 and P2 match the two pilot inputs. Only the extra grind controls supply equipment.
for (const [id, liked] of [
  ['P1', ''], ['P1', 'Сладость'], ['P1', 'Аромат'],
  ['P2', ''], ['P2', 'Сладость'], ['known', ''], ['known', 'Сладость'],
] as const) test('Existing comparison · ' + id + ' · ' + (liked || 'без отметки'), async ({ page }, info) => {
  const sw = id === 'P1'
  const known = id === 'known'
  const goal = sw ? 'Больше сладости' : 'Меньше горечи'
  const plan: Recipe = {
    id, title: id, createdAt: 1,
    grind: known ? { size: 'medium', grinder, setting: '20 кликов' } : { size: 'medium' },
    ...(sw ? { method: 'hario-switch', doseG: 15, waterG: 250, tempC: 92,
      steps: [{ duration: 120, pourTo: 250, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' }] }
      : { method: 'moccamaster', doseG: 30, waterG: 500, tempC: 93, steps: [{ duration: 300, pourTo: 500 }] }),
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(recipe => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
    if (recipe.grind?.grinder) localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: recipe.grind.grinder, calibration: {} }))
  }, plan)
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(id, { exact: true }).click()
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  if (sw) {
    await page.clock.fastForward(121_000)
    await page.clock.fastForward(59_000)
  } else await page.clock.fastForward(300_000)
  await expect(page.getByRole('timer')).toHaveText(sw ? '3:00' : '5:00')
  await page.getByRole('button', { name: 'Завершить заваривание', exact: true }).click()
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)

  const panel = page.getByRole('region', { name: 'Быстрая оценка' })
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  const raw = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)!])))
  await expect(button('Да')).toBeVisible()
  const before = await raw()
  expect(JSON.parse(before['brewmate.recipes.v1'])).toHaveLength(1)
  const cups = JSON.parse(before['brewmate.logs.v1'])
  expect(cups).toHaveLength(1)
  expect(cups[0]).toMatchObject({ recipeId: id, method: plan.method, doseG: plan.doseG, waterG: plan.waterG,
    tempC: plan.tempC, grind: plan.grind, steps: plan.steps, durationS: sw ? 180 : 300,
    provenance: { fields: { durationS: { kind: 'timer', clock: 'app_wall_clock' }, steps: { kind: 'recipe_snapshot' } } } })
  await button('Да').click()
  await panel.locator('.taste-liked > summary').click()
  const likes = panel.getByRole('group', { name: 'Что понравилось', exact: true })
  const selected = likes.getByRole('button', { pressed: true })
  await expect(selected).toHaveCount(0)
  if (liked) await likes.getByRole('button', { name: liked, exact: true }).click()
  await expect(selected).toHaveText(liked ? [liked] : [])
  await panel.screenshot({ path: info.outputPath('choice.png') })
  await button(goal).click()
  await expect(panel.locator('.guided-goal-choice > summary')).toContainText(goal)
  await expect(button(intensity)).toHaveAttribute('aria-pressed', 'false')
  const guided = panel.locator('.taste-guided')
  const actions = guided.getByRole('button')
  const copy = guided.locator(':scope > p.small').last()
  let criterion = copy
  if (known) {
    const card = guided.locator('.guided-grind-proposal')
    await expect(card.locator('h3')).toHaveText('Попробуй помол чуть крупнее')
    await expect(card.locator('.guided-values strong')).toHaveText('20 кликов')
    await expect(card.getByRole('textbox')).toHaveValue('')
    const start = card.locator('.taste-grind-submit')
    await expect(start).toBeDisabled()
    await expect(actions).toHaveText([/^Заварить пробу(?: · помол крупнее)?$/, 'Не сейчас', intensity])
    const why = card.locator('details > summary')
    if (await why.isVisible()) await why.click()
    criterion = card.locator('.study-trial-check p, details p').filter({ hasText: 'Сравни горечь' })
    await expect(criterion).toBeVisible()
  } else {
    await expect(guided.locator('.guided-proposal')).toHaveCount(0)
    await expect(actions).toHaveText(sw ? [intensity] : [base, intensity])
    await expect(copy).toBeVisible()
  }
  const exact = await criterion.innerText()
  const visible = await panel.innerText()
  const after = await raw()
  expect(after).toEqual(before)
  console.log({ id, liked, goal, exact, actions: await actions.allInnerTexts(), rawUnchanged: true })
  await writeFile(info.outputPath('evidence.json'), JSON.stringify({ id, liked, goal, exact, visible, before, after }, null, 2))
  await panel.screenshot({ path: info.outputPath('result.png') })
  if (known) {
    expect(exact).toContain('Сравни горечь, сухость и сладость двух чашек.')
  } else if (!sw) {
    expect(exact).toBe(setup)
  } else if (liked === 'Аромат') {
    expect(exact).toContain('Проверить сладость при остывании.')
    expect(exact).toContain('Недостаток сладости не означает, что кофе слабый. Если хочется новой пробы, измени только один параметр вручную.')
    // Scope the criterion to the existing cooling comparison, never a chip or CTA.
    const comparison = exact.split('Недостаток сладости')[0]
    expect(comparison).toMatch(/тёплой.*остывшей/i)
    expect(comparison).toMatch(/сравни.*сладост.*аромат|сравни.*аромат.*сладост/i)
  } else {
    expect(exact).toBe(cooling)
  }
})
