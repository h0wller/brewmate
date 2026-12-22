import { expect, test } from '@playwright/test'

const bean = { id: 'lot-a', name: 'Руанда Киву', roastDate: '2026-12-01', createdAt: 10 }
const cup = {
  id: 'good-cup', title: 'Утренний V60', beanId: bean.id, beanName: bean.name, beanRoastDate: bean.roastDate,
  method: 'v60', doseG: 15, waterG: 243, tempC: 92, steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 243 }],
  createdAt: 1000, startedAt: 100, durationS: 135,
}
const wrong = { ...cup, id: 'same-name', beanId: 'lot-b', waterG: 250, tempC: 96, startedAt: 500 }

test.use({ serviceWorkers: 'block' })

for (const stale of [false, true]) {
  test(`repeats only the saved plan for this V60 lot${stale ? ' and rechecks it before writing' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(({ bean, cup, wrong }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([wrong, cup]))
      for (const log of [wrong, cup]) {
        localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt]), 'Повторить')
      }
    }, { bean, cup, wrong })
    await page.goto('/#/beans/lot-a')
    await page.getByRole('button', { name: 'V60', exact: true }).click()
    await page.getByRole('button', { name: '18 г', exact: true }).click()
    const card = page.getByRole('region', { name: 'Рецепт из журнала для этой партии' })
    await expect(card).toHaveCount(0)
    await page.getByRole('button', { name: '15 г', exact: true }).click()
    await expect(card).toContainText('243 г воды · 92 °C')
    await expect(card.getByRole('link', { name: 'Открыть исходную чашку' })).toHaveAttribute('href', '#/journal/good-cup')
    if (stale) await page.evaluate(wrong => localStorage.setItem('brewmate.logs.v1', JSON.stringify([wrong])), wrong)
    await card.getByRole('button', { name: 'Заварить по плану из журнала' }).click()
    if (stale) {
      await expect(page.getByRole('alert')).toContainText('Чашка или настройки изменились')
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
      return
    }
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toMatchObject([
      { beanId: bean.id, doseG: 15, waterG: 243, tempC: 92, steps: cup.steps },
    ])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([wrong, cup])
  })
}
