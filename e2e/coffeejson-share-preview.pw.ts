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
