import { chromium, expect, test, webkit } from '@playwright/test'
import { BOTTLES_KEY } from '../src/water/bottles'
import { WATER_KEY } from '../src/water/profiles'

test.setTimeout(30_000)

// The acceptance bottles, recorded by mass (g salt / g solution). Nominal Mg 6.15 g.
const massBottles = [
  { id: 'mg', name: 'Магний', axis: 'gh', basis: 'mass', salt: 'MgSO4-7H2O', massG: 6.15, finalG: 502.6 },
  { id: 'ca', name: 'Кальций', axis: 'gh', basis: 'mass', salt: 'CaCl2-2H2O', massG: 3.7, finalG: 501.2 },
  { id: 'buf', name: 'Буфер', axis: 'alkalinity', basis: 'mass', salt: 'NaHCO3', massG: 4.6, finalG: 520 },
]
const volumeBottle = { id: 'vol-ca', name: 'Кальций в мл', axis: 'gh', salt: 'CaCl2-2H2O', massG: 1.469, finalMl: 1000 }

const equalStrengthBottles = [
  { id: 'ca', name: 'Кальций', axis: 'gh', basis: 'mass', concentrationMgKg: 1000 },
  { id: 'mg', name: 'Магний', axis: 'gh', basis: 'mass', concentrationMgKg: 1000 },
  { id: 'buf', name: 'Буфер', axis: 'alkalinity', basis: 'mass', concentrationMgKg: 1000 },
]

async function openWater(page: import('@playwright/test').Page) {
  await page.goto('/#/lab/water')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
}

for (const width of [320, 390]) {
  test(`one hardness bottle works and two require an explicit choice at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 740 })
    await page.addInitScript(({ key, bottles }) => localStorage.setItem(key, JSON.stringify(bottles)),
      { key: BOTTLES_KEY, bottles: equalStrengthBottles })
    await openWater(page)
    await page.getByText('Подобрать дозы', { exact: true }).click()
    await page.getByLabel('Магний: бутылка').selectOption('mg')
    await page.getByLabel('Буфер: бутылка').selectOption('buf')
    const share = page.getByLabel('Кальций и магний: вклад в добавленную жёсткость')
    const calculate = page.getByRole('button', { name: 'Рассчитать дозы', exact: true })
    const status = page.getByRole('status').filter({ hasText: 'Долить основы' })
    await calculate.click()
    await expect(status).toContainText('Магний 60 г')
    await expect(status).toContainText('Добавленную жёсткость даст магний')
    await expect(share).toHaveCount(0)
    await page.getByLabel('Кальций: бутылка').selectOption('ca')
    await calculate.click()
    await expect(page.getByRole('alert')).toContainText('Выбери вклад кальция и магния')
    await expect(status).toHaveCount(0)
    await expect(share).toBeFocused()
    await share.selectOption('0.5')
    await expect(share).toHaveValue('0.5')
    await calculate.click()
    await expect(status).toContainText('Кальций 30 г · Магний 30 г · Буфер 25 г')
    await expect(status).toContainText('Долить основы: 915 г')
    await expect(status).toContainText('GH 60 · щёлочность 25 мг/кг')
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: info.outputPath(`concentrate-explicit-share-${width}.png`), fullPage: true })

    // A changed pair must not silently reuse the previous choice.
    await page.getByLabel('Магний: бутылка').selectOption('')
    await calculate.click()
    await expect(status).toContainText('Добавленную жёсткость даст кальций')
    await page.getByLabel('Магний: бутылка').selectOption('mg')
    await expect(share).toHaveValue('')

    // Even two selected GH bottles don't require a choice for a buffer-only goal.
    await page.getByLabel('Цель GH, мг/кг CaCO₃').fill('0')
    await expect(share).toHaveCount(0)
    await calculate.click()
    await expect(status).toContainText('Буфер 25 г')
    await expect(status).toContainText('Долить основы: 975 г')

    await page.getByLabel('Основа').selectOption('custom')
    await page.getByLabel('GH основы, мг/кг').fill('50')
    await page.getByLabel('Щёлочность основы, мг/кг').fill('0')
    await page.getByLabel('Цель GH, мг/кг CaCO₃').fill('45')
    await page.getByLabel('Цель щёлочность, мг/кг CaCO₃').fill('100')
    await expect(share).toHaveCount(0)
    await calculate.click()
    await expect(status).toContainText('Долить основы: 900 г')
    await expect(status).toContainText('GH 45 · щёлочность 100 мг/кг')

    // Equal GH alone does not mean concentrate can be skipped: buffer dilutes the base.
    await page.getByLabel('Цель GH, мг/кг CaCO₃').fill('50')
    await expect(share).toBeVisible()
  })
}

test('mass dose picker gives the 1 kg instruction and saves an honest mg/kg profile', async ({ page }) => {
  await page.addInitScript(({ key, bottles }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(bottles))
  }, { key: BOTTLES_KEY, bottles: massBottles })
  await openWater(page)
  await page.getByText('Подобрать дозы', { exact: true }).click()
  await page.getByLabel('Магний: бутылка').selectOption('mg')
  await page.getByLabel('Кальций: бутылка').selectOption('ca')
  await page.getByLabel('Буфер: бутылка').selectOption('buf')
  await page.getByLabel('Итоговая масса, г').fill('1000')
  await page.getByLabel('Цель GH, мг/кг CaCO₃').fill('60')
  await page.getByLabel('Цель щёлочность, мг/кг CaCO₃').fill('25')
  await page.getByLabel('Шаг инструмента, г').fill('0.1')
  await page.getByLabel('Кальций и магний: вклад в добавленную жёсткость').selectOption('0.3333333333333333')
  await page.getByRole('button', { name: 'Рассчитать дозы', exact: true }).click()
  const status = page.getByRole('status').filter({ hasText: 'Долить основы' })
  await expect(status).toContainText('Магний 8,1 г')
  await expect(status).toContainText('Кальций 4 г')
  await expect(status).toContainText('Буфер 4,7 г')
  await expect(status).toContainText('Долить основы: 983,2 г')
  await expect(status).toContainText(/до итоговых 1\s?000 г/)
  await expect(status).toContainText('Это расчёт, не измерение')
  await page.getByRole('button', { name: 'Сохранить как профиль' }).click()
  await expect(page.getByRole('heading', { name: 'Профиль из расчёта' })).toBeVisible()
  await page.getByLabel('Название воды').fill('Массовая смесь')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), WATER_KEY)
  expect(saved[0]).toMatchObject({ name: 'Массовая смесь', unit: 'mass' })
  expect(saved[0].ghMgKg).toBeCloseTo(60.35, 1)
  expect(saved[0].gh).toBeUndefined()
  expect(saved[0].massMix.parts.map((p: { g: number }) => p.g)).toEqual([4, 8.1, 4.7])
})

test('distillate with GH 0 and only a buffer bottle succeeds with zero calcium and magnesium', async ({ page }) => {
  await page.addInitScript(({ key, bottles }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(bottles))
  }, { key: BOTTLES_KEY, bottles: massBottles })
  await openWater(page)
  await page.getByText('Подобрать дозы', { exact: true }).click()
  await page.getByLabel('Буфер: бутылка').selectOption('buf')
  await page.getByLabel('Итоговая масса, г').fill('1000')
  await page.getByLabel('Цель GH, мг/кг CaCO₃').fill('0')
  await page.getByLabel('Цель щёлочность, мг/кг CaCO₃').fill('25')
  await page.getByLabel('Шаг инструмента, г').fill('0.1')
  await page.getByRole('button', { name: 'Рассчитать дозы', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  const status = page.getByRole('status').filter({ hasText: 'Долить основы' })
  await expect(status).toContainText('Буфер 4,7 г')
  await expect(status).not.toContainText('Кальций')
  await expect(status).not.toContainText('Магний')
  await expect(status).toContainText('Долить основы: 995,3 г')
  await expect(status).toContainText('GH 0 · щёлочность 24,77')
})

test('the manual mL calculator never offers bottles recorded in grams', async ({ page }) => {
  await page.addInitScript(({ key, bottles }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(bottles))
  }, { key: BOTTLES_KEY, bottles: [...massBottles, volumeBottle] })
  await openWater(page)
  await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
  const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
  await expect(mixer.getByRole('option', { name: /Кальций в мл/ }).first()).toBeAttached()
  for (const name of ['Магний', 'Кальций', 'Буфер']) {
    await expect(mixer.getByRole('option', { name: new RegExp('^' + name + ' ·') })).toHaveCount(0)
  }
})

test('unknown base and rounding overflow are explained, not faked', async ({ page }) => {
  await page.addInitScript(({ key, bottles }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(bottles))
  }, { key: BOTTLES_KEY, bottles: equalStrengthBottles })
  await openWater(page)
  await page.getByText('Подобрать дозы', { exact: true }).click()
  await page.getByLabel('Магний: бутылка').selectOption('mg')
  await page.getByLabel('Кальций: бутылка').selectOption('ca')
  await page.getByLabel('Буфер: бутылка').selectOption('buf')
  await page.getByLabel('Основа').selectOption('unknown')
  await page.getByRole('button', { name: 'Рассчитать дозы', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Состав основы неизвестен')
  await page.getByLabel('Основа').selectOption('distillate')
  await page.getByLabel('Итоговая масса, г').fill('10')
  await page.getByLabel('Цель GH, мг/кг CaCO₃').fill('500')
  await page.getByLabel('Цель щёлочность, мг/кг CaCO₃').fill('500')
  await page.getByLabel('Кальций и магний: вклад в добавленную жёсткость').selectOption('0.5')
  await page.getByLabel('Шаг инструмента, г').fill('1')
  await page.getByRole('button', { name: 'Рассчитать дозы', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('не помещаются')
})


for (const width of [320, 390]) {
  test(`save real mass doses and reopen cold offline at ${width}px`, async ({ baseURL, browserName, request }, info) => {
    test.setTimeout(120_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (offline = false) => engine.launchPersistentContext(info.outputPath('profile'), {
      baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: 740 },
    })
    const online = await launch()
    try {
      const page = await online.newPage()
      await openWater(page)
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true)
      await page.evaluate(({ key, bottles }) => localStorage.setItem(key, JSON.stringify(bottles)), { key: BOTTLES_KEY, bottles: massBottles })
      await page.reload()
      await page.getByText('Подобрать дозы', { exact: true }).click()
      for (const [label, value] of [['Магний', 'mg'], ['Кальций', 'ca'], ['Буфер', 'buf']]) {
        await page.getByLabel(label + ': бутылка').selectOption(value)
      }
      await page.getByLabel('Кальций и магний: вклад в добавленную жёсткость').selectOption('0.3333333333333333')
      await page.getByRole('button', { name: 'Рассчитать дозы', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Долить основы' })).toContainText('983,2 г')
      await page.getByRole('button', { name: 'Сохранить как профиль' }).click()
      await page.getByLabel('Название воды').fill('Массовая смесь')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page.locator('.library-record-title').getByText('Массовая смесь', { exact: true })).toBeVisible()
      await page.evaluate(key => localStorage.removeItem(key), BOTTLES_KEY)
    } finally { await online.close() }

    const offline = await launch(true)
    try {
      const page = await offline.newPage()
      await openWater(page)
      await page.locator('.library-record-title').getByText('Массовая смесь', { exact: true }).click()
      const recipe = page.getByRole('region', { name: 'Рецепт смеси по массе' })
      await expect(recipe).toContainText('Конечная масса: 1000 г')
      await expect(recipe).toContainText('отвесить 4 г')
      await expect(recipe).toContainText('отвесить 8,1 г')
      await expect(recipe).toContainText('отвесить 4,7 г')
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    } finally { await offline.close() }
  })
}

for(const width of [320,390]) {
  test(`dose picker preserves unrelated draft and invalidates selected bottle changes at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844})
    await page.addInitScript(({key,bottles})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(bottles))},{key:BOTTLES_KEY,bottles:equalStrengthBottles})
    await openWater(page);await page.getByText('Мои концентраты',{exact:true}).click();await page.getByText('Подобрать дозы',{exact:true}).click()
    const ca=page.getByLabel('Кальций: бутылка'),mg=page.getByLabel('Магний: бутылка'),buf=page.getByLabel('Буфер: бутылка')
    const final=page.getByLabel('Итоговая масса, г'),gh=page.getByLabel('Цель GH, мг/кг CaCO₃'),alk=page.getByLabel('Цель щёлочность, мг/кг CaCO₃')
    const base=page.getByLabel('Основа'),baseGh=page.getByLabel('GH основы, мг/кг',{exact:true}),baseAlk=page.getByLabel('Щёлочность основы, мг/кг',{exact:true})
    const step=page.getByLabel('Шаг инструмента, г'),share=page.getByLabel('Кальций и магний: вклад в добавленную жёсткость')
    const result=page.getByRole('status').filter({hasText:'Долить основы'})
    const save=page.getByRole('button',{name:'Сохранить как профиль',exact:true}),calculate=page.getByRole('button',{name:'Рассчитать дозы',exact:true})
    await ca.selectOption('ca');await mg.selectOption('mg');await buf.selectOption('buf')
    await final.fill('1200');await gh.fill('70');await alk.fill('30');await base.selectOption('custom')
    await baseGh.fill('10');await baseAlk.fill('5');await step.fill('0,2');await share.selectOption('0.3333333333333333')
    const values=async()=>{
      for(const [field,value] of [[final,'1200'],[gh,'70'],[alk,'30'],[baseGh,'10'],[baseAlk,'5'],[step,'0,2']] as const)await expect(field).toHaveValue(value)
      await expect(base).toHaveValue('custom')
    }
    const form=page.getByRole('form',{name:'Мои концентраты'})
    const add=async(name:string,basis:'mass'|'volume')=>{
      await page.getByRole('button',{name:'Добавить концентрат',exact:true}).click()
      await form.getByLabel('Название концентрата').fill(name);await form.getByLabel('Считать по').selectOption(basis)
      await form.getByLabel('Как записан концентрат').selectOption('known');await form.getByLabel(/Концентрация по оси GH/).fill('800')
      await form.getByRole('button',{name:'Сохранить концентрат'}).click()
    }
    await add('Дополнительная масса','mass')
    await expect(ca).toBeVisible() // RED: remount closes picker, loses selected IDs and all fields.
    await expect(ca).toHaveValue('ca');await expect(mg).toHaveValue('mg');await expect(buf).toHaveValue('buf')
    await values();await expect(share).toHaveValue('0.3333333333333333');await expect(result).toHaveCount(0)
    await calculate.click();await expect(result).toBeVisible();const previous=await result.innerText()
    await add('Дополнительный объём','volume')
    await expect(result).toBeVisible();expect(await result.innerText()).toBe(previous);await expect(save).toBeVisible()
    await expect(ca).toHaveValue('ca');await expect(share).toHaveValue('0.3333333333333333');await values()
    const rec=(name:string)=>page.locator('.library-record-title').getByText(name,{exact:true})
    await rec('Кальций').click();await form.getByLabel(/Концентрация по оси GH/).fill('1200')
    await form.getByRole('button',{name:'Сохранить концентрат'}).click()
    await expect(ca).toHaveValue('ca');await expect(mg).toHaveValue('mg');await expect(share).toHaveValue('0.3333333333333333');await values()
    await expect(result).toHaveCount(0);await expect(save).toHaveCount(0);await expect(page.getByText(/Выбранный концентрат изменился/i)).toBeVisible()
    await calculate.click();await expect(result).toBeVisible();expect(await result.innerText()).not.toBe(previous)
    await rec('Магний').click();page.once('dialog',d=>d.accept());await form.getByRole('button',{name:'Удалить концентрат'}).click()
    await expect(mg).toHaveValue('');await expect(ca).toHaveValue('ca');await expect(buf).toHaveValue('buf')
    await expect(share).toHaveCount(0);await expect(result).toHaveCount(0);await values()
    await expect(page.getByText(/Концентрат недоступен или изменил тип/i)).toBeVisible()
    await rec('Кальций').click();await form.getByLabel('Что добавляет концентрат').selectOption('alkalinity')
    await form.getByLabel(/Концентрация по оси щёлочность/).fill('1200');await form.getByRole('button',{name:'Сохранить концентрат'}).click()
    await expect(ca).toHaveValue('');await expect(buf).toHaveValue('buf');await values()
    await rec('Буфер').click();page.once('dialog',d=>d.accept());await form.getByRole('button',{name:'Удалить концентрат'}).click()
    await expect(buf).toHaveValue('');await values();await expect(result).toHaveCount(0);await expect(save).toHaveCount(0)
    expect(await page.evaluate(key=>localStorage.getItem(key),WATER_KEY)).toBeNull()
  })
}

for(const width of [320,390]) {
  test(`dose picker refuses stale external basis before saving at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844})
    await page.addInitScript(({key,bottles})=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(bottles))},{key:BOTTLES_KEY,bottles:equalStrengthBottles})
    await openWater(page);await page.getByText('Подобрать дозы',{exact:true}).click()
    const mg=page.getByLabel('Магний: бутылка'),buf=page.getByLabel('Буфер: бутылка')
    await mg.selectOption('mg');await buf.selectOption('buf')
    await page.getByLabel('Итоговая масса, г').fill('1100')
    await page.getByRole('button',{name:'Рассчитать дозы',exact:true}).click()
    const save=page.getByRole('button',{name:'Сохранить как профиль',exact:true})
    await expect(save).toBeVisible()
    // A second writer replaced the same selected ID with another measurement basis.
    await page.evaluate(key=>{
      const rows=JSON.parse(localStorage.getItem(key)!)
      localStorage.setItem(key,JSON.stringify(rows.map((b:{id:string})=>b.id==='mg'?{id:'mg',name:'Магний',axis:'gh',concentration:1000}:b)))
    },BOTTLES_KEY)
    await save.click()
    await expect(page.getByRole('heading',{name:'Профиль из расчёта'})).toHaveCount(0)
    await expect(mg).toHaveValue('');await expect(buf).toHaveValue('buf')
    await expect(page.getByLabel('Итоговая масса, г')).toHaveValue('1100')
    await expect(save).toHaveCount(0);await expect(page.getByText(/Концентрат недоступен или изменил тип/i)).toBeVisible()
    expect(await page.evaluate(key=>localStorage.getItem(key),WATER_KEY)).toBeNull()
  })
}
