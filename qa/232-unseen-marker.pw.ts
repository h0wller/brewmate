import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const beansKey = 'brewmate.beans.v1'
const deletedKey = 'brewmate.deleted.v1'
const recipesKey = 'brewmate.recipes.v1'
const recipe = {
  id: 'qa-232-admission-recipe', title: 'QA independent recipe', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 2, updatedAt: 2,
}

async function snapshot(page: Page) {
  return page.evaluate(keys => Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)])), [
    'brewmate.recipes.v1', 'brewmate.beans.v1', 'brewmate.cupping.v1',
    'brewmate.logs.v1', 'brewmate.deleted.v1',
  ])
}

for (const replay of [true, false]) {
  test('unseen sibling deletion: ' + (replay ? 'pre-deletion backup' : 'recipe-only backup'), async ({ page, context }, testInfo) => {
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const initial = await snapshot(page)
    expect(JSON.parse(initial[beansKey] ?? '[]')).toEqual([])
    expect(JSON.parse(initial[deletedKey] ?? '{}')).toEqual({})
    const sibling = await context.newPage()
    await sibling.goto('/#/beans')
    await sibling.getByRole('button', { name: 'Добавить зерно' }).click()
    const name = 'Created after A mounted'
    await sibling.getByPlaceholder('Эфиопия Иргачефф').fill(name)
    await expect.poll(async () => JSON.parse((await snapshot(sibling))[beansKey] ?? '[]')[0]?.name).toBe(name)
    const saved = JSON.parse((await snapshot(sibling))[beansKey]!)
    expect(saved).toHaveLength(1)
    const bean = saved[0]
    expect(bean).toMatchObject({ id: expect.any(String), createdAt: expect.any(Number), updatedAt: expect.any(Number), name })
    await sibling.goto('/#/settings')
    const pending = sibling.waitForEvent('download')
    await sibling.getByRole('button', { name: /Скачать копию$/ }).click()
    const backupPath = testInfo.outputPath('actual-pre-deletion-export.json')
    await (await pending).saveAs(backupPath)
    const backup = JSON.parse(await readFile(backupPath, 'utf8'))
    expect(backup).toMatchObject({ app: 'brewmate', version: 1, beans: [bean], deleted: {} })
    await sibling.goto('/#/beans')
    await sibling.getByRole('button', { name: 'Удалить: ' + name, exact: true }).click()
    await expect.poll(async () => JSON.parse((await snapshot(sibling))[beansKey] ?? '[]')).toEqual([])
    await expect.poll(async () => JSON.parse((await snapshot(sibling))[deletedKey] ?? '{}')[bean.id]).toBeGreaterThan(bean.updatedAt)
    await sibling.close()
    const before = await snapshot(page)
    const marker = JSON.parse(before[deletedKey]!)[bean.id]
    expect(marker).toBeGreaterThan(bean.updatedAt)
    expect(JSON.parse(before[beansKey]!)).toEqual([])
    expect(JSON.parse(before[recipesKey] ?? '[]')).toEqual([])
    // Independent admission recipe is explicit synthetic fixture data, not a localStorage seed.
    const incoming = { ...backup, recipes: [recipe], beans: replay ? backup.beans : [] }
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /Загрузить из файла/ }).click()
    await (await chooser).setFiles({ name: 'qa-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)) })
    const outcome = page.getByText(/Импортировано: рецептов 1|❌ Импорт:/)
    await expect(outcome).toBeVisible()
    const message = await outcome.innerText()
    const after = await snapshot(page)
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const persisted = await snapshot(reopened)
    const evidence = { replay, beanId: bean.id, beanRevision: bean.updatedAt, marker, before, after, persisted, message }
    console.log('UNSEEN_MARKER_EVIDENCE', JSON.stringify(evidence))
    await testInfo.attach('evidence.json', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
    // A success is only acceptable when the recipe is imported and the known
    // deletion remains authoritative. A refusal must preserve all observed slots.
    expect(persisted).toEqual(after)
    if (message.includes('Импортировано:')) {
      expect(JSON.parse(persisted[recipesKey]!)).toContainEqual(recipe)
      expect(JSON.parse(persisted[beansKey]!)).toEqual([])
      expect(JSON.parse(persisted[deletedKey]!)[bean.id]).toBe(marker)
    } else {
      expect(message).toMatch(/❌ Импорт:/)
      expect(persisted).toEqual(before)
    }
  })
}
