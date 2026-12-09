import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
const key = 'brewmate.beans.v1'
const markerKey = 'brewmate.deleted.v1'
const bean = { id: 'qa-bean-writer', name: 'Original', createdAt: 100, updatedAt: 110 }
const other = { id: 'qa-bean-other', name: 'Other', createdAt: 200, updatedAt: 210 }
const raw = (page: Page, slot = key) => page.evaluate(k => localStorage.getItem(k), slot)
const rows = async (page: Page) => JSON.parse(await raw(page) ?? '[]') as typeof bean[]
const hold = async (page: Page) => {
  await page.evaluate(async () => {
    await new Promise<void>(resolve => {
      void navigator.locks.request('brewmate:journal-mutation:v1', async () => {
        await new Promise<void>(release => {
          Object.assign(window, { __qaReleaseBeanLock: release })
          resolve()
        })
      })
    })
  })
}
const release = (page: Page) => page.evaluate(() => (window as unknown as { __qaReleaseBeanLock: () => void }).__qaReleaseBeanLock())
test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await context.addInitScript(({ origin, key, bean, other }) => {
    if (location.origin !== origin || localStorage.getItem('__qaBeanWriterSeed')) return
    localStorage.setItem('__qaBeanWriterSeed', 'yes')
    localStorage.setItem(key, JSON.stringify([bean, other]))
  }, { origin, key, bean, other })
})

test('rapid inputs wait for shared lock, retain both fields across navigation', async ({ page, context }) => {
  await page.goto('/#/beans/' + bean.id)
  const holder = await context.newPage()
  await holder.goto('/#/settings')
  await hold(holder)
  try {
    const name = page.getByPlaceholder('Эфиопия Иргачефф')
    await name.fill('A')
    await name.fill('AB')
    await page.getByPlaceholder('Yirgacheffe').fill('Region')
    await expect(name).toHaveValue('AB')
    await expect(page.getByText('Сохранение зерна…')).toBeVisible()
    expect(await rows(holder)).toEqual([bean, other])
    await page.getByRole('button', { name: '← Зерно', exact: true }).click()
    await expect(page.getByText('AB', { exact: true })).toBeVisible()
  } finally { await release(holder) }
  await expect.poll(async () => (await rows(holder))[0]).toMatchObject({ name: 'AB', origin: 'Region' })
  await expect(page.getByText('Сохранение зерна…')).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('AB', { exact: true })).toBeVisible()
  expect((await rows(page))[1]).toEqual(other)
})

test('quota refusal retains draft and explicit retry saves it', async ({ page }) => {
  await page.goto('/#/beans/' + bean.id)
  await page.evaluate(k => {
    const original = Storage.prototype.setItem
    Object.assign(window, { __qaFailBeanWrite: true })
    Storage.prototype.setItem = function(key, value) {
      if (key === k && (window as unknown as { __qaFailBeanWrite: boolean }).__qaFailBeanWrite) throw new Error('QA quota')
      return original.call(this, key, value)
    }
  }, key)
  await page.getByPlaceholder('Эфиопия Иргачефф').fill('Unsaved draft')
  await expect(page.getByRole('button', { name: 'Повторить сохранение зерна' })).toBeVisible()
  expect(await rows(page)).toEqual([bean, other])
  await expect(page.getByPlaceholder('Эфиопия Иргачефф')).toHaveValue('Unsaved draft')
  await page.evaluate(() => Object.assign(window, { __qaFailBeanWrite: false }))
  await page.getByRole('button', { name: 'Повторить сохранение зерна' }).click()
  await expect.poll(async () => (await rows(page))[0].name).toBe('Unsaved draft')
  await expect(page.getByRole('button', { name: 'Повторить сохранение зерна' })).toHaveCount(0)
})

test('stale sibling edit refuses and keeps both persisted value and local draft', async ({ page, context }) => {
  await page.goto('/#/beans/' + bean.id)
  const sibling = await context.newPage()
  await sibling.goto('/#/beans/' + bean.id)
  await sibling.getByPlaceholder('Эфиопия Иргачефф').fill('Sibling committed')
  await expect.poll(async () => (await rows(sibling))[0].name).toBe('Sibling committed')
  await page.getByPlaceholder('Эфиопия Иргачефф').fill('My draft')
  await expect(page.getByRole('button', { name: 'Повторить сохранение зерна' })).toBeVisible()
  await expect(page.getByPlaceholder('Эфиопия Иргачефф')).toHaveValue('My draft')
  expect((await rows(sibling))[0].name).toBe('Sibling committed')
})

test('create and delete use confirmed writes with a retained marker', async ({ page }) => {
  await page.goto('/#/beans')
  await page.getByRole('button', { name: 'Добавить зерно' }).click()
  await expect(page.getByPlaceholder('Эфиопия Иргачефф')).toBeVisible()
  await page.getByPlaceholder('Эфиопия Иргачефф').fill('Created')
  await expect.poll(async () => (await rows(page))[0].name).toBe('Created')
  const created = (await rows(page))[0]
  await expect(page.getByText('Сохранение зерна…')).toHaveCount(0)
  await page.getByRole('button', { name: '← Зерно', exact: true }).click()
  await page.getByRole('button', { name: 'Удалить: Created', exact: true }).click()
  await expect.poll(async () => (await rows(page)).some(row => row.id === created.id)).toBe(false)
  expect(JSON.parse(await raw(page, markerKey) ?? '{}')[created.id]).toBeGreaterThanOrEqual(created.updatedAt)
  await page.reload()
  expect(await rows(page)).toEqual([bean, other])
})

test('mount does not rewrite malformed Bean storage', async ({ page }) => {
  await page.goto('/#/settings')
  await page.evaluate(k => localStorage.setItem(k, '{broken'), key)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await raw(page)).toBe('{broken')
})

test('mixed import and sibling Bean edit serialize through the same lock', async ({ page, context }) => {
  await page.goto('/#/settings')
  const sibling = await context.newPage()
  await sibling.goto('/#/beans/' + bean.id)
  const holder = await context.newPage()
  await holder.goto('/#/settings')
  const incoming = { id: 'qa-imported-bean', name: 'Imported bean', createdAt: 300, updatedAt: 310 }
  const recipe = { id: 'qa-imported-recipe', title: 'Imported recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 300, updatedAt: 310 }
  const pending = () => holder.evaluate(async () => (await navigator.locks.query()).pending?.filter(lock => lock.name === 'brewmate:journal-mutation:v1').length ?? 0)
  await hold(holder)
  try {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /Загрузить из файла/ }).click()])
    await chooser.setFiles({ name: 'mixed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, beans: [incoming], recipes: [recipe], deleted: {} })) })
    await expect.poll(pending).toBe(1)
    await sibling.getByPlaceholder('Эфиопия Иргачефф').fill('Sibling after import')
    await expect.poll(pending).toBe(2)
    expect(await rows(holder)).toEqual([bean, other])
    expect(JSON.parse(await raw(holder, 'brewmate.recipes.v1') ?? '[]')).not.toContainEqual(recipe)
  } finally { await release(holder) }
  await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
  await expect.poll(async () => (await rows(holder)).find(row => row.id === bean.id)?.name).toBe('Sibling after import')
  await expect(sibling.getByText('Сохранение зерна…')).toHaveCount(0)
  const persisted = await rows(holder)
  expect(persisted).toContainEqual(incoming)
  expect(persisted).toContainEqual(other)
  expect(JSON.parse(await raw(holder, 'brewmate.recipes.v1') ?? '[]')).toContainEqual(recipe)
  const before = await raw(holder)
  await page.close()
  await sibling.close()
  await holder.reload()
  await expect(holder.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await raw(holder)).toBe(before)
  console.log('BEAN_SERIALIZATION_EVIDENCE', JSON.stringify({ persisted, reopened: await rows(holder) }))
})

test('conflicting draft can be exported and explicitly discarded without overwriting sibling', async ({ page, context }) => {
  await page.goto('/#/beans/' + bean.id)
  const sibling = await context.newPage()
  await sibling.goto('/#/beans/' + bean.id)
  await sibling.getByPlaceholder('Эфиопия Иргачефф').fill('Sibling committed')
  await expect.poll(async () => (await rows(sibling))[0].name).toBe('Sibling committed')
  await page.getByPlaceholder('Эфиопия Иргачефф').fill('My draft')
  const discard = page.getByRole('button', { name: 'Отбросить черновик: My draft', exact: true })
  await expect(discard).toBeVisible()
  const before = await raw(sibling)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать черновик: My draft', exact: true }).click()])
  const path = await download.path()
  expect(path).not.toBeNull()
  const draft = JSON.parse(await readFile(path!, 'utf8'))
  expect(draft).toEqual({ kind: 'brewmate-bean-draft', version: 1, expected: bean, desired: { ...bean, name: 'My draft' } })
  page.once('dialog', dialog => dialog.dismiss())
  await discard.click()
  await expect(discard).toBeVisible()
  expect(await raw(sibling)).toBe(before)
  page.once('dialog', dialog => dialog.accept())
  await discard.click()
  await expect(page.getByPlaceholder('Эфиопия Иргачефф')).toHaveValue('Sibling committed')
  await expect(discard).toHaveCount(0)
  expect(await raw(sibling)).toBe(before)
  await page.getByPlaceholder('Yirgacheffe').fill('New region')
  await expect.poll(async () => (await rows(sibling))[0]).toMatchObject({ name: 'Sibling committed', origin: 'New region' })
})
