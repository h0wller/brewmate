import type { Page } from '@playwright/test'
// Rare operations live in closed <details>; open one the way a person would, only once.
export async function openSection(page: Page, name: 'rename' | 'catalog' | 'tools') {
  const box = page.locator('.grinder-' + name)
  if (await box.getAttribute('open') === null) await box.locator(':scope > summary').click()
}
export async function calibrationField(page: Page, size: string) {
  await page.getByLabel('Что настраиваем').selectOption(size)
  return page.locator('.grinder-dial input')
}
