import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
const key = 'brewmate.beans.v1'
const bean = { id: 'qa-export-bean', name: 'Saved original', createdAt: 100, updatedAt: 110 }
const other = { id: 'qa-export-other', name: 'Other', createdAt: 200, updatedAt: 210 }
const raw = (page: Page) => page.evaluate(k => localStorage.getItem(k), key)
test('ordinary downloads include unsaved Bean draft without warning about its contents (characterization)', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const unexpected: string[] = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
    unexpected.push(url.origin + url.pathname)
    return route.abort()
  })
  await context.addInitScript(({ origin, key, bean, other }) => {
    if (location.origin !== origin || localStorage.getItem('__qaExportSeed')) return
    localStorage.setItem('__qaExportSeed', 'yes')
    localStorage.setItem(key, JSON.stringify([bean, other]))
  }, { origin, key, bean, other })
  await page.goto('/#/settings')
  const download = async (name: string) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name, exact: true }).click()])
    const path = await file.path()
    expect(path).not.toBeNull()
    return { filename: file.suggestedFilename(), data: JSON.parse(await readFile(path!, 'utf8')) }
  }
  const baseline = await raw(page)
  expect(JSON.parse(baseline!)).toEqual([bean, other])
  const control = await download('⬇️ Скачать копию')
  expect(control.filename).toMatch(/^brewmate-\d{4}-\d{2}-\d{2}\.json$/)
  expect(control.data.beans).toEqual([bean, other])
  await page.evaluate(id => { location.hash = '#/beans/' + id }, bean.id)
  await page.getByPlaceholder('Эфиопия Иргачефф').waitFor()
  await page.evaluate(k => {
    const original = Storage.prototype.setItem
    Object.assign(window, { __qaWrites: [] as string[] })
    Storage.prototype.setItem = function(slot, value) {
      if (slot === k) {
        (window as unknown as { __qaWrites: string[] }).__qaWrites.push(slot)
        throw new Error('QA quota for Bean only')
      }
      return original.call(this, slot, value)
    }
  }, key)
  const draft = { ...bean, name: 'Unsaved optimistic draft' }
  await page.getByPlaceholder('Эфиопия Иргачефф').fill(draft.name)
  await expect(page.getByRole('button', { name: 'Повторить сохранение зерна' })).toBeVisible()
  await expect(page.getByPlaceholder('Эфиопия Иргачефф')).toHaveValue(draft.name)
  expect(await raw(page)).toBe(baseline)
  const writeCount = () => page.evaluate(() => (window as unknown as { __qaWrites: string[] }).__qaWrites.length)
  const attempted = await writeCount()
  expect(attempted).toBeGreaterThan(0)
  const warning = await download('Скачать копию данных')
  expect(warning.filename).toMatch(/^brewmate-\d{4}-\d{2}-\d{2}\.json$/)
  expect(warning.data.beans).toEqual([draft, other])
  await expect(page.getByText('Резервная копия скачана.', { exact: true })).toBeVisible()
  expect(await raw(page)).toBe(baseline)
  expect(await writeCount()).toBe(attempted)
  const explicit = await download('Скачать черновик: ' + draft.name)
  expect(explicit.data).toEqual({kind:'brewmate-bean-draft', version:1, expected:bean, desired:draft})
  await page.evaluate(() => { location.hash = '#/settings' })
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const settings = await download('⬇️ Скачать копию')
  expect(settings.filename).toMatch(/^brewmate-\d{4}-\d{2}-\d{2}\.json$/)
  expect(settings.data.beans).toEqual([draft, other])
  await expect(page.getByText('Резервная копия скачана.', { exact: true }).last()).toBeVisible()
  expect(await raw(page)).toBe(baseline)
  expect(await writeCount()).toBe(attempted)
  expect(unexpected).toEqual([])
  console.log('QA131_DRAFT_EXPORT', JSON.stringify({ persisted: JSON.parse(baseline!), control: {filename:control.filename,beans:control.data.beans}, warning: {filename:warning.filename,beans:warning.data.beans}, settings: {filename:settings.filename,beans:settings.data.beans}, explicit:explicit.data, attemptedBeanWrites:attempted, unchanged:true, unexpected }))
})
