import type { Page } from '@playwright/test'

export async function openSoloCupping(page: Page, method: 'sca' | 'coe' | 'cva-103' | 'cva-104' = 'cva-103') {
  const name = { sca: 'Классический SCA', coe: 'CoE', 'cva-103': /SCA-103/, 'cva-104': /SCA-104/ }[method]
  const start = page.getByRole('region', { name: 'Начать каппинг' })
  await start.getByRole('radio', { name }).check()
  await start.getByRole('button', { name: 'Самостоятельно', exact: true }).press('Enter')
}
