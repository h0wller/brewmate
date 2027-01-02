import { methodSteps } from '../src/beans/engine'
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

// Two isolated browser stores. Optional local QA decodes the rendered PNG,
// not the URL from a DOM attribute or a second call to the encoder.
for (const width of [320, 390]) for (const method of ['v60', 'hario-switch']) {
  test(`one recipe · ${method} · ${width}px`, async ({ page, browser, baseURL }, info) => {
    const viewport = { width, height: 844 }
    await page.setViewportSize(viewport)
    const sw = method === 'hario-switch'
    const plan = {
      title: sw ? 'Руанда Киву · сладкая чашка с долгой выдержкой и мягким послевкусием' : 'Эфиопия · утренний фильтр',
      method, doseG: 15, waterG: 250, tempC: 93,
      steps: sw ? [{ duration: 80, pourTo: 250, valve: 'closed' }, { duration: 50, pourTo: 250, valve: 'open' }]
        : [{ duration: 30, pourTo: 45 }, { duration: 120, pourTo: 250 }],
    }
    const original = {
      ...plan, id: 'private-id', createdAt: 1,
      steps: plan.steps.map(step => ({ ...step, note: 'private note' })), grind: { setting: '5,8' },
    }
    await page.addInitScript(recipe => {
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
      Object.defineProperty(navigator, 'share', { value: undefined })
      Object.defineProperty(navigator, 'clipboard', { value: undefined })
    }, original)
    await page.goto('/#/recipes')
    const share = page.getByRole('button', { name: 'Поделиться', exact: true })
    await expect(share).toBeVisible()
    await page.screenshot({ path: info.outputPath('library.png') })
    await share.click()
    const img = page.getByRole('img', { name: 'QR-код рецепта' })
    await expect(img).toBeVisible()
    await expect(page.getByRole('button', { name: 'Отправить…' })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('sheet.png') })
    const pixels = await img.screenshot()
    await page.getByText('Скопировать ссылку', { exact: true }).click()
    const url = await page.getByLabel('Ссылка на рецепт').inputValue()
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/r#d=[A-Za-z0-9_-]+$/)
    let target = url
    if (process.env.BM_QA_JSQR) {
      await page.addScriptTag({ path: process.env.BM_QA_JSQR })
      target = await page.evaluate(async data => {
        const image = new Image()
        image.src = 'data:image/png;base64,' + data
        await image.decode()
        const canvas = window.document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(image, 0, 0)
        const rgba = ctx.getImageData(0, 0, image.width, image.height)
        const decode = (window as unknown as { jsQR: (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null }).jsQR
        return decode(rgba.data, rgba.width, rgba.height)?.data ?? ''
      }, pixels.toString('base64'))
      expect(target).toBe(url)
    }
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([original])
    const recipient = await browser.newContext({ baseURL, viewport })
    try {
      const other = await recipient.newPage()
      const shot = async (name: string) => {
        expect(await other.evaluate(() => window.document.documentElement.scrollWidth)).toBe(width)
        await other.screenshot({ path: info.outputPath(name + '.png') })
      }
      const records = () => other.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
      const save = other.getByRole('button', { name: 'Сохранить себе' })
      await other.goto(target)
      await expect(save).toBeInViewport()
      await expect(other.getByRole('heading', { name: plan.title })).toBeVisible()
      if (sw) await expect(other.getByText('Клапан открыт')).toBeVisible()
      await shot('preview')
      expect(await records()).toEqual([])
      await other.goto('/r#d=bad')
      await expect(other.getByRole('alert')).toBeVisible()
      await expect(save).toHaveCount(0)
      expect(await records()).toEqual([])
      await other.goto(url)
      await save.click()
      const open = other.getByRole('link', { name: 'Открыть рецепт' })
      await expect(open).toBeVisible()
      const stored = await records()
      expect(stored).toHaveLength(1)
      expect(stored[0].id).not.toBe(original.id)
      expect(stored[0]).toEqual({ ...plan, id: expect.any(String), createdAt: expect.any(Number),
        updatedAt: expect.any(Number), planOrigin: expect.objectContaining({ source: 'Рецепт по ссылке' }) })
      await expect(other.getByText('Можно открыть без интернета.')).toBeVisible({ timeout: 15000 })
      await shot('saved')
      await recipient.setOffline(true)
      await other.reload()
      await save.click()
      await expect(other.getByText(/Уже в вашей библиотеке/)).toBeVisible()
      expect(await records()).toEqual(stored)
      await open.click()
      const start = other.getByRole('button', { name: 'Старт', exact: true })
      await expect(start).toBeEnabled()
      await other.reload()
      await expect(start).toBeEnabled()
      await shot('offline')
      await start.click()
      await expect(other.getByRole('button', { name: 'Пауза', exact: true })).toBeVisible()
      await shot('timer')
      expect(await records()).toEqual(stored)
    } finally { await recipient.close() }
  })
}

test('cancelled system share, clipboard and failed save are recoverable', async ({ page, browser, baseURL }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      id: 'keep', title: 'Киву · проверенный ориентир · 5/5', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, createdAt: 1, steps: [{ duration: 90, pourTo: 250, note: 'private' }],
    }]))
    Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => {
      sessionStorage.setItem('sent', JSON.stringify(data))
      throw new DOMException('cancelled', 'AbortError')
    } })
    Object.defineProperty(navigator, 'canShare', { value: () => true })
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (url: string) => sessionStorage.setItem('copied', url),
    } })
  })
  await page.goto('/#/recipes')
  await page.getByRole('button', { name: 'Поделиться' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Киву', { exact: true })).toBeVisible()
  await dialog.getByText('Отправить…').click()
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await dialog.getByText('Скопировать ссылку').click()
  await expect(dialog.getByRole('status')).toHaveText('Ссылка скопирована')
  const url = await page.evaluate(() => sessionStorage.getItem('copied')!)
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('sent')!))).toEqual({ url })
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  await expect(dialog).toHaveCount(0)
  const other = await browser.newPage({ baseURL, viewport: { width: 320, height: 844 } })
  try {
    await other.goto(url)
    await other.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'brewmate.recipes.v1') throw new DOMException('Full', 'QuotaExceededError')
        write.call(this, key, value)
      }
    })
    await other.getByRole('button', { name: 'Сохранить себе' }).click()
    await expect(other.getByRole('alert')).toContainText('Не удалось сохранить')
    await expect(other.getByRole('link', { name: 'Открыть рецепт' })).toHaveCount(0)
    expect(await other.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
    await other.screenshot({ path: info.outputPath('quota.png') })
    await other.reload()
    await other.getByRole('button', { name: 'Сохранить себе' }).click()
    await expect(other.getByRole('link', { name: 'Открыть рецепт' })).toBeVisible()
  } finally { await other.close() }
})

for (const width of [320,390]) for (const [mode,doseG,waterG] of [['standard',75,1250],['manual-prewet',60,1000]] as const) {
  test(`Moccamaster shared public actions survive save, offline launch and journal · ${mode} · ${width}px`, async ({ page,browser,baseURL },info) => {
    const viewport={width,height:844}
    await page.setViewportSize(viewport)
    const steps=methodSteps('moccamaster',doseG,waterG,{bloom:35,moccamasterMode:mode})
    const original={id:'private-rec',title:'Moccamaster shared plan',method:'moccamaster',doseG,waterG,tempC:94,steps,createdAt:1,grind:{setting:'private grind'},note:'private note'}
    await page.addInitScript(recipe=>{
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
      Object.defineProperty(navigator,'share',{value:undefined})
      Object.defineProperty(navigator,'clipboard',{value:undefined})
    },original)
    await page.goto('/#/recipes')
    await page.getByRole('button',{name:'Поделиться',exact:true}).click()
    await expect(page.getByRole('img',{name:'QR-код рецепта'})).toBeVisible()
    await page.getByRole('button',{name:'Скопировать ссылку'}).click()
    const url=await page.getByLabel('Ссылка на рецепт').inputValue()
    const receiver=await browser.newContext({baseURL,viewport})
    try {
      const other=await receiver.newPage()
      const shot=async(name:string)=>{
        expect(await other.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        await other.screenshot({path:info.outputPath(name+'.png')})
      }
      await other.goto(url)
      const list=other.getByRole('list',{name:'Шаги заваривания'})
      await expect(list.getByText('Промой бумажный фильтр',{exact:false})).toBeVisible()
      await expect(list.getByText('Запусти Moccamaster',{exact:false})).toBeVisible()
      await expect(list).not.toContainText('private')
      await shot('received')
      await other.getByRole('button',{name:'Сохранить себе'}).click()
      await expect(other.getByText('Можно открыть без интернета.')).toBeVisible({timeout:15000})
      const read=()=>other.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]'))
      const stored=await read()
      expect(stored).toHaveLength(1)
      expect(stored[0].steps).toEqual(steps)
      expect(stored[0]).not.toHaveProperty('grind')
      expect(JSON.stringify(stored[0])).not.toContain('private')
      await receiver.setOffline(true)
      await other.getByRole('link',{name:'Открыть рецепт'}).click()
      await other.reload()
      await expect(other.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
      await other.clock.install()
      await other.getByRole('button',{name:'Старт',exact:true}).click()
      await expect(other.getByText('Подготовь фильтр и кофе',{exact:true})).toBeVisible()
      await expect(other.getByText('Только таймер:',{exact:false})).toHaveCount(0)
      await shot('prep')
      await other.clock.fastForward(31000)
      if(mode==='manual-prewet'){
        await expect(other.getByText('Предсмочи кофе вручную',{exact:true})).toBeVisible()
        await shot('prewet')
        await other.clock.fastForward(35000)
      }
      await expect(other.getByText('Налей воду в резервуар',{exact:true})).toBeVisible()
      await expect(other.getByText('В резервуар · '+(mode==='standard'?1250:850)+' г воды',{exact:false})).toBeVisible()
      await shot('reservoir')
      await other.clock.fastForward(30000)
      await expect(other.getByText('Включи Moccamaster',{exact:true})).toBeVisible()
      await shot('machine-start')
      await other.getByRole('button',{name:'Завершить заваривание',exact:true}).click()
      await other.getByRole('button',{name:'📓 Записать в журнал',exact:true}).click()
      await expect(other).toHaveURL(/#\/journal\/[^/]+$/)
      const logs=()=>other.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')||'[]'))
      expect(await logs()).toHaveLength(1)
      expect((await logs())[0].steps).toEqual(steps)
      expect((await logs())[0]).not.toHaveProperty('grind')
      await other.reload()
      expect((await logs())[0].steps).toEqual(steps)
      await shot('journal')
      const repeatMark=other.getByRole('button',{name:'Повторить',exact:true})
      if(!await repeatMark.isVisible())await other.locator('summary').filter({hasText:'Дополнить запись'}).click()
      await repeatMark.click()
      await other.getByRole('button',{name:'Сохранить удачный план',exact:true}).click()
      await expect(other.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
      const repeated=(await read()).find((r:{id:string})=>r.id!==stored[0].id)
      expect(repeated.steps).toEqual(steps)
      expect(repeated).not.toHaveProperty('grind')
      expect(await logs()).toHaveLength(1)
      await other.getByRole('button',{name:'Старт',exact:true}).click()
      await expect(other.getByText('Подготовь фильтр и кофе',{exact:true})).toBeVisible()
      await shot('repeat')
    } finally {await receiver.close()}
  })
}

for(const width of [320,390]) test(`Moccamaster shared coffee grinder stays an explicit personal choice · ${width}px`,async({page,browser,baseURL},info)=>{
  const viewport={width,height:844}
  await page.setViewportSize(viewport)
  const plan={id:'private',title:'Moccamaster grinder choice',method:'moccamaster',doseG:75,waterG:1250,tempC:94,createdAt:1,
    steps:methodSteps('moccamaster',75,1250,{bloom:35,moccamasterMode:'standard'}),grind:{setting:'author-only'}}
  await page.addInitScript(recipe=>{
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    Object.defineProperty(navigator,'share',{value:undefined})
    Object.defineProperty(navigator,'clipboard',{value:undefined})
  },plan)
  await page.goto('/#/recipes')
  await page.getByRole('button',{name:'Поделиться',exact:true}).click()
  await page.getByRole('button',{name:'Скопировать ссылку',exact:true}).click()
  const url=await page.getByLabel('Ссылка на рецепт').inputValue()
  const receiver=await browser.newContext({baseURL,viewport})
  try{
    const active={grinder:{id:'timemore-c3',label:'Домашняя Timemore',profileId:'01234567-1234-4321-8123-456789abcdef'},calibration:{medium:'18 кликов'}}
    await receiver.addInitScript(profile=>{if(!localStorage.getItem('brewmate.grinder.v1'))localStorage.setItem('brewmate.grinder.v1',JSON.stringify(profile))},active)
    const other=await receiver.newPage()
    const button=(name:string)=>other.getByRole('button',{name,exact:true})
    const read=()=>other.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]'))
    const savedProfile=()=>other.evaluate(()=>localStorage.getItem('brewmate.grinder.v1'))
    const shot=async(name:string)=>{
      expect(await other.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await other.screenshot({path:info.outputPath(name+'.png')})
    }
    await other.goto(url)
    await button('Сохранить себе').click()
    await expect(other.getByRole('link',{name:'Зерно и кофемолка'})).toBeVisible()
    const before=await savedProfile()
    expect((await read())[0]).not.toHaveProperty('grind')
    await other.getByRole('link',{name:'Открыть рецепт'}).click()
    const summary=other.locator('.timer-summary')
    await expect(summary).toContainText('Помол можно указать перед стартом.')
    await expect(summary).not.toContainText('Timemore')
    await expect(button('Старт')).toBeEnabled()
    await button('Зерно и кофемолка').click()
    await expect(other.getByRole('heading',{name:'Зерно и кофемолка'})).toBeVisible()
    await other.getByLabel('Название',{exact:true}).fill('Moccamaster renamed')
    await button('Сохранить и открыть').click()
    await expect(button('Старт')).toBeEnabled()
    expect((await read())[0]).not.toHaveProperty('grind')
    expect(await savedProfile()).toBe(before)
    await button('Зерно и кофемолка').click()
    await button('Выбрать кофемолку').click()
    await other.getByLabel('Модель для рецепта').fill('Drogheria')
    await button('Eureka Drogheria MCD4').click()
    const setting=other.getByLabel('Настройка',{exact:true})
    await expect(setting).toHaveValue('')
    await expect(setting).toHaveAttribute('placeholder','Деления шкалы')
    await setting.fill('6.1')
    await shot('explicit-drogheria')
    await button('Сохранить и открыть').click()
    await expect(button('Старт')).toBeEnabled()
    const local=(await read())[0]
    expect(local.grind).toMatchObject({grinder:{id:'eureka-drogheria'},setting:'6.1'})
    expect(local.grind.grinder).not.toHaveProperty('profileId')
    await expect(summary).toContainText('Eureka Drogheria MCD4 · 6.1')
    await expect(summary).not.toContainText('Timemore')
    await expect(summary).not.toContainText('Помол можно указать перед стартом.')
    expect(await savedProfile()).toBe(before)
    await other.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined))
    await receiver.setOffline(true)
    await other.reload()
    await expect(button('Старт')).toBeEnabled()
    await expect(summary).toContainText('Eureka Drogheria MCD4 · 6.1')
    await other.clock.install()
    await button('Старт').click()
    await other.clock.fastForward(61000)
    await button('Завершить заваривание').click()
    await button('📓 Записать в журнал').click()
    await expect(other).toHaveURL(/#\/journal\/[^/]+$/)
    const logs=()=>other.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')||'[]'))
    expect((await logs())[0].grind).toEqual(local.grind)
    const mark=button('Повторить')
    if(!await mark.isVisible())await other.locator('summary').filter({hasText:'Дополнить запись'}).click()
    await mark.click()
    await button('Сохранить удачный план').click()
    await expect(button('Старт')).toBeEnabled()
    await expect(summary).toContainText('Eureka Drogheria MCD4 · 6.1')
    const repeat=(await read()).find((r:{id:string})=>r.id!==local.id)
    expect(repeat.grind).toEqual(local.grind)
    expect(await savedProfile()).toBe(before)
    await shot('repeat-own-grinder')
  }finally{await receiver.close()}
})

test('editing a saved Moccamaster plan never invents the active grinder',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  const base={id:'repeat-no-grind',title:'Repeat without grinder',method:'moccamaster',doseG:75,waterG:1250,tempC:94,createdAt:1,
    steps:methodSteps('moccamaster',75,1250,{bloom:35,moccamasterMode:'standard'})}
  const profile={grinder:{id:'timemore-c3',label:'Домашняя Timemore',profileId:'01234567-1234-4321-8123-456789abcdef'},calibration:{medium:'18 кликов'}}
  await page.addInitScript(({base,profile})=>{
    if(!localStorage.getItem('brewmate.recipes.v1'))localStorage.setItem('brewmate.recipes.v1',JSON.stringify([base,{...base,id:'unknown-grinder',grind:{setting:'6.1'}}]))
    if(!localStorage.getItem('brewmate.grinder.v1'))localStorage.setItem('brewmate.grinder.v1',JSON.stringify(profile))
  },{base,profile})
  const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]'))
  for (const id of ['repeat-no-grind','unknown-grinder']){
    await page.goto('/#/brew/'+id+'/edit')
    await page.getByLabel('Название',{exact:true}).fill('Renamed '+id)
    const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
    await page.getByRole('button',{name:'Сохранить',exact:true}).click()
    await expect.poll(async()=> (await read()).find((x:{id:string})=>x.id===id)?.title).toBe('Renamed '+id)
    expect((await read()).find((x:{id:string})=>x.id===id)?.grind).toEqual(id==='repeat-no-grind'?undefined:{setting:'6.1'})
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.grinder.v1')!))).toEqual(profile)
  }
})


// Physical iPhone regression #535: check the visible cross, not only its click target.
for (const [width, height] of [[320,568],[390,844]]) test(`share sheet close icon centered · Moccamaster · ${width}px`, async ({page},info) => {
  await page.setViewportSize({width,height})
  const recipe = {id:'moccamaster-close-fixture',title:'Руанда Киву · Moccamaster',method:'moccamaster',
    doseG:77,waterG:1250,tempC:94,createdAt:1,steps:[{duration:30,pourTo:0},{duration:30,pourTo:1250},{duration:240,pourTo:1250}]}
  await page.addInitScript(recipe=>localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe])),recipe)
  await page.goto('/#/recipes')
  const share=page.getByRole('button',{name:'Поделиться',exact:true})
  await share.click()
  const dialog=page.getByRole('dialog',{name:'Поделиться'})
  const close=dialog.getByRole('button',{name:'Закрыть'})
  await expect(close).toBeVisible()
  await expect(dialog.getByRole('img',{name:'QR-код рецепта'})).toBeVisible()
  const geometry=await close.evaluate(button=>{
    const b=button.getBoundingClientRect()
    const graphic=button.querySelector('svg')
    const range=window.document.createRange();range.selectNodeContents(button)
    const i=graphic?.getBoundingClientRect()??range.getBoundingClientRect()
    return {width:b.width,height:b.height,dx:i.x+i.width/2-b.x-b.width/2,dy:i.y+i.height/2-b.y-b.height/2,svg:!!graphic}
  })
  expect(geometry.width).toBeGreaterThanOrEqual(44)
  expect(geometry.height).toBeGreaterThanOrEqual(44)
  expect(Math.abs(geometry.dx)).toBeLessThanOrEqual(1)
  expect(Math.abs(geometry.dy)).toBeLessThanOrEqual(1)
  expect(geometry.svg).toBe(true)
  await page.screenshot({path:info.outputPath('share-moccamaster-close.png')})
  await close.click()
  await expect(dialog).toHaveCount(0)
  await expect(share).toBeFocused()
  await share.press('Enter')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([recipe])
})

// A native close event is queued after focus returns; keyboard reopening
// must not depend on that event having reached React already.
for (const [width, height, dismiss] of [[320,568,'button'],[390,844,'escape']] as const) test(`share sheet rapid keyboard reopen · ${dismiss} · ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height})
  const recipe = {id:'moccamaster-reopen-fixture',title:'Руанда Киву · Moccamaster',method:'moccamaster',
    doseG:77,waterG:1250,tempC:94,createdAt:1,steps:[{duration:30,pourTo:0},{duration:30,pourTo:1250},{duration:240,pourTo:1250}]}
  await page.addInitScript(recipe=>localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe])),recipe)
  await page.goto('/#/recipes')
  const share=page.getByRole('button',{name:'Поделиться',exact:true})
  const dialog=page.getByRole('dialog',{name:'Поделиться'})
  await share.click()
  await expect(dialog.getByRole('img',{name:'QR-код рецепта'})).toBeVisible()
  const old=await dialog.elementHandle()
  if(!old)throw Error('Missing native dialog')
  // Hold delivery of only the old native close event, not the native
  // closing action or focus restoration. Replay it after the new open.
  await old.evaluate(node=>document.addEventListener('close',event=>{
    if(event.target===node)event.stopImmediatePropagation()
  },true))
  if(dismiss==='button')await dialog.getByRole('button',{name:'Закрыть'}).click()
  else await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(share).toBeFocused()
  await share.press('Enter')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('img',{name:'QR-код рецепта'})).toBeVisible()
  await expect(page.locator('dialog.recipe-sheet')).toHaveCount(1)
  await old.evaluate(node=>node.dispatchEvent(new Event('close')))
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(share).toBeFocused()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([recipe])
})
