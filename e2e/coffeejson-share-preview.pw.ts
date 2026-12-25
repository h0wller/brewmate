import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const document = {
  coffeejson: '1.3',
  beans: [{ id: 'gesha-buesaco', name: 'Gesha Buesaco', roaster: { name: 'The Angry Roaster' }, process: ['washed'],
    varietals: ['Gesha'], origin: { type: 'single', items: [{ country: 'CO', region: 'Nariño, Buesaco', altitude: { value: 1870, unit: 'meter' } }] } }],
  recipes: [{ title: 'Gesha Buesaco · V60', bean_ref: 'gesha-buesaco', recommended: true, brewer: { id: 'hario-v60' },
    method: 'pour_over', coffee: { value: 15, unit: 'gram' }, water: { value: 250, unit: 'gram' },
    water_temp: { value: 93, unit: 'celsius' }, grind: { size: 'medium_fine' }, finish_s: 150,
    based_on: 'https://theangryroaster.com/blogs/news/colombia-gesha-buesaco-v60-recipe',
    steps: [
      { kind: 'bloom', at_s: 0, to_water: { value: 45, unit: 'gram' } },
      { kind: 'pour', at_s: 30, to_water: { value: 150, unit: 'gram' } },
      { kind: 'pour', at_s: 75, to_water: { value: 250, unit: 'gram' } },
    ],
  }],
}
for (const width of [320, 390]) {
  test(`CoffeeJSON share preview at ${width}px does not write to the journal`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: 844 })
    let sourceVisited = false
    await page.route('https://theangryroaster.com/**', route => { sourceVisited = true; return route.abort() })
    const plain = Buffer.from(JSON.stringify(document)).toString('base64url')
    let url = '/r?d=' + plain
    if (width === 320) {
      await mkdir(info.outputDir, { recursive: true })
      const input = info.outputPath('lot.json')
      const qr = info.outputPath('lot.svg')
      await writeFile(input, JSON.stringify(document))
      url = execFileSync(process.execPath, ['scripts/coffeejson-qr.mjs', '--public', baseURL!, input, qr], { encoding: 'utf8' }).trim()
      expect(await readFile(qr, 'utf8')).toContain('<svg')
    }
    await page.goto(url)
    await expect(page.getByRole('heading', { name: 'Gesha Buesaco', exact: true })).toBeVisible()
    await expect(page.getByText('93 °C', { exact: true })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Шаги из ссылки' }).getByRole('listitem')).toHaveText([
      '0:00 · до 45 г · Предсмачивание', '0:30 · до 150 г · Вливание', '1:15 · до 250 г · Вливание',
    ])
    await expect(page.getByRole('link', { name: 'Источник, указанный в ссылке' })).toHaveAttribute('href', document.recipes[0].based_on)
    expect(sourceVisited).toBe(false)
    expect(await page.evaluate(() => window.localStorage.length)).toBe(0)
    expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBe(width)
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать CoffeeJSON' }).click()])
    const file = await download.path()
    expect(JSON.parse(await readFile(file!, 'utf8'))).toEqual(document)
    expect(await page.evaluate(() => window.localStorage.length)).toBe(0)
  })
}
test('missing payload gives a readable return path without treating it as a new recipe', async ({ page }) => {
  await page.goto('/r?d=')
  await expect(page.getByRole('alert')).toContainText('не найден')
  await expect(page.getByRole('link', { name: '← BrewMate' })).toHaveAttribute('href', '/')
  await expect(page.getByRole('button', { name: 'Скачать CoffeeJSON' })).toHaveCount(0)
})

// File import projects only recipes; explicitly disclose other supplied entities.
for (const width of [320, 390]) {
  test(`CoffeeJSON file import discloses unsupported data · ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const bean = { id: 'local-lot', name: 'Моё зерно', createdAt: 1, updatedAt: 1 }
    const recipe = { id: 'local-recipe', title: 'Мой рецепт', method: 'v60', beanId: bean.id,
      doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }], createdAt: 1, updatedAt: 1 }
    const cup = { ...recipe, id: 'local-cup', recipeId: recipe.id, startedAt: 2, durationS: 180, createdAt: 3, updatedAt: 3 }
    const seed = { 'brewmate.recipes.v1': [recipe], 'brewmate.beans.v1': [bean], 'brewmate.logs.v1': [cup] }
    await page.addInitScript(seed => {
      for (const [key, value] of Object.entries(seed)) if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value))
    }, seed)
    await page.goto('/#/settings', { waitUntil: 'domcontentloaded' })
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await page.getByText('Только рецепты (CoffeeJSON)', { exact: true }).click()
    const region = page.getByRole('region', { name: 'Только рецепты (CoffeeJSON)' })
    const status = region.getByRole('status')
    const snapshot = () => page.evaluate(() => ({
      recipes: localStorage.getItem('brewmate.recipes.v1'),
      beans: localStorage.getItem('brewmate.beans.v1'),
      logs: localStorage.getItem('brewmate.logs.v1'),
    }))
    const before = await snapshot()
    expect(JSON.parse(before.recipes!)).toEqual(seed['brewmate.recipes.v1'])
    expect(JSON.parse(before.beans!)).toEqual(seed['brewmate.beans.v1'])
    expect(JSON.parse(before.logs!)).toEqual(seed['brewmate.logs.v1'])
    const importFile = async (doc: object) => {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'), region.getByRole('button', { name: 'Рецепты из CoffeeJSON' }).click(),
      ])
      await chooser.setFiles({ name: 'transfer.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) })
    }
    const existingPreserved = async (title: string, count: number) => {
      const current = await snapshot()
      expect(current.beans).toBe(before.beans)
      expect(current.logs).toBe(before.logs)
      const recipes = JSON.parse(current.recipes!)
      expect(recipes).toHaveLength(count)
      expect(recipes.find((r: { id: string }) => r.id === recipe.id)).toEqual(recipe)
      const imported = recipes.find((r: { title: string }) => r.title === title)
      expect(imported).toMatchObject({ method: 'v60', doseG: 20, waterG: 300, tempC: 94 })
      expect(imported.beanId).toBeUndefined()
    }
    const incoming = { title: 'Внешний рецепт', id: recipe.id, method: 'pour_over',
      coffee: { value: 20, unit: 'gram' }, water: { value: 300, unit: 'gram' }, water_temp: { value: 94, unit: 'celsius' } }
    await importFile({
      coffeejson: '1.3', beans: [{ id: bean.id, name: 'Чужой лот' }],
      tastings: [{ id: cup.id, recipe_ref: recipe.id, note: 'Чужая дегустация' }],
      recipes: [{ ...incoming, bean_ref: bean.id }],
    })
    await expect(status).toContainText('✅ Импортировано рецептов: 1')
    await expect(status).toContainText('Зерно из CoffeeJSON не импортируется; связи рецептов с зерном не переносятся.')
    await expect(status).toContainText('Дегустации из CoffeeJSON не импортируются в журнал.')
    await existingPreserved(incoming.title, 2)
    await importFile({ coffeejson: '1.3', beans: [], recipes: [{ ...incoming, title: 'Ссылка без зерна', bean_ref: bean.id }], tastings: [] })
    await expect(status).toContainText('Связи рецептов с зерном из CoffeeJSON не переносятся.')
    await expect(status).not.toContainText('Дегустации из CoffeeJSON')
    await existingPreserved('Ссылка без зерна', 3)
    await importFile({ coffeejson: '1.3', beans: [], recipes: [{ ...incoming, title: 'Обычный рецепт' }], tastings: [] })
    await expect(status).toHaveText('✅ Импортировано рецептов: 1')
    await existingPreserved('Обычный рецепт', 4)
    const beforeUnsupported = await snapshot()
    await importFile({ coffeejson: '1.3', tastings: [{ note: 'Чашка без рецепта' }] })
    await expect(status).toContainText('в документе только дегустации — без зерна или рецептов CoffeeJSON неполон; BrewMate импортирует только рецепты')
    expect(await snapshot()).toEqual(beforeUnsupported)
    expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}
