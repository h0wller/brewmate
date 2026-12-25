import { expect, type Page } from '@playwright/test'

export async function openBeanPassport(page: Page) {
  const summary = page.getByText('Данные зерна · редактировать', { exact: true })
  await expect(summary).toBeVisible()
  if (!await summary.evaluate(el => (el.parentElement as HTMLDetailsElement).open)) await summary.click()
  await expect(page.getByRole('region', { name: 'Данные зерна' })).toBeVisible()
}
export async function openBeanContext(page: Page) {
  const summary = page.locator('details.bean-brew-context > summary')
  await expect(summary).toBeVisible()
  if (!await summary.evaluate(el => (el.parentElement as HTMLDetailsElement).open)) await summary.click()
}
