import { expect, test } from '@playwright/test'

const bean = { id: 'lot-a', name: 'Руанда Киву', roastDate: '2026-12-01', createdAt: 10 }
const cup = {
  id: 'good-cup', title: 'Утренний V60', beanId: bean.id, beanName: bean.name, beanRoastDate: bean.roastDate,
  method: 'v60', doseG: 15, waterG: 243, tempC: 92, steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 243 }],
  createdAt: 1000, startedAt: 100, durationS: 135,
}
const wrong = { ...cup, id: 'same-name', beanId: 'lot-b', waterG: 250, tempC: 96, startedAt: 500 }

test.use({ serviceWorkers: 'block' })

for (const stale of [false, true]) {
  test(`repeats only the saved plan for this V60 lot${stale ? ' and rechecks it before writing' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(({ bean, cup, wrong }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([wrong, cup]))
      for (const log of [wrong, cup]) {
        localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt]), 'Повторить')
      }
    }, { bean, cup, wrong })
    await page.goto('/#/beans/lot-a')
    await page.getByRole('button', { name: 'V60', exact: true }).click()
    await page.getByRole('button', { name: '18 г', exact: true }).click()
    const card = page.getByRole('region', { name: 'Рецепт из журнала для этой партии' })
    await expect(card).toHaveCount(0)
    await page.getByRole('button', { name: '15 г', exact: true }).click()
    await expect(card).toContainText('243 г воды · 92 °C')
    await expect(card.getByRole('link', { name: 'Открыть исходную чашку' })).toHaveAttribute('href', '#/journal/good-cup')
    if (stale) await page.evaluate(wrong => localStorage.setItem('brewmate.logs.v1', JSON.stringify([wrong])), wrong)
    await card.getByRole('button', { name: 'Заварить по плану из журнала' }).click()
    if (stale) {
      await expect(page.getByRole('alert')).toContainText('Чашка или настройки изменились')
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
      return
    }
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toMatchObject([
      { beanId: bean.id, doseG: 15, waterG: 243, tempC: 92, steps: cup.steps },
    ])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([wrong, cup])
  })
}

for (const scenario of ['bean','grinder','verdict','cancel-and-confirm','matched','lock-busy'] as const) {
  test(`same-lot water repeat verifies context after delayed choice: ${scenario}`, async ({page,context}) => {
    const home = { id:'comandante-c40', label:'Дом', profileId:'01234567-1234-4321-8123-456789abcdef' }
    const waterA = {name:'План A',gh:0}
    const waterB = {name:'Чашка B',gh:20}
    const source = {...cup,id:'water-cup',grind:{size:'medium',setting:'23 клика',grinder:home},waterPlan:waterA,
      waterSnapshot:scenario==='matched'?waterA:waterB}
    await context.addInitScript(({bean,source,home})=>{
      if(localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([source]))
      localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:home,calibration:{}}))
      localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([source.id,source.createdAt]),'Повторить')
    },{bean,source,home})
    await page.setViewportSize({width:320,height:844})
    await page.goto('/#/beans/lot-a')
    await page.getByRole('button',{name:'V60',exact:true}).click()
    await page.getByRole('button',{name:'15 г',exact:true}).click()
    const card=page.getByRole('region',{name:'Рецепт из журнала для этой партии'})
    await card.getByRole('button',{name:'Заварить по плану из журнала'}).click()
    const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
    const recipes=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]'))
    if(scenario==='matched') {
      await expect(dialog).toHaveCount(0)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      expect(await recipes()).toMatchObject([{waterPlan:waterA}])
      return
    }
    await expect(dialog).toBeVisible()
    expect(await recipes()).toEqual([])
    if(scenario==='cancel-and-confirm') {
      await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
      await expect(dialog).toHaveCount(0)
      expect(await recipes()).toEqual([])
      await card.getByRole('button',{name:'Заварить по плану из журнала'}).click()
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      expect(await recipes()).toMatchObject([{waterPlan:waterB}])
      expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([source])
      return
    }
    const other=await context.newPage()
    await other.goto('/')
    if(scenario==='lock-busy') {
      await other.evaluate(async()=>{
        let entered!:()=>void
        const ready=new Promise<void>(resolve=>{entered=resolve})
        void navigator.locks.request('brewmate:bean-recipe-create:v1',()=>new Promise<void>(resolve=>{
          Object.assign(window,{releaseWaterFixtureLock:resolve})
          entered()
        }))
        await ready
      })
      await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
      await expect(dialog.getByRole('alert')).toContainText('В другой вкладке уже сохраняется рецепт')
      expect(await recipes()).toEqual([])
      await other.evaluate(()=>(window as unknown as {releaseWaterFixtureLock:()=>void}).releaseWaterFixtureLock())
      await other.close()
      await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      expect(await recipes()).toMatchObject([{waterPlan:waterB}])
      return
    }
    await other.evaluate(({scenario,bean,source,home})=>{
      if(scenario==='bean')localStorage.setItem('brewmate.beans.v1',JSON.stringify([{...bean,roastDate:'2026-12-02'}]))
      if(scenario==='grinder')localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:{...home,label:'Работа',profileId:'01234567-1234-4321-8123-456789abcdee'},calibration:{}}))
      if(scenario==='verdict')localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([source.id,source.createdAt]),'Не повторять')
    },{scenario,bean,source,home})
    await other.close()
    await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
    await expect(dialog.getByRole('alert')).toContainText(scenario==='bean'?'Партия изменилась':'Чашка или настройки изменились')
    expect(await recipes()).toEqual([])
    await expect(dialog).toBeVisible()
  })
}

for (const width of [320, 390]) {
  test(`beans audit preserves selected method and dose when opening full passport and returning at ${width}px`, async ({page}, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/#/')
    const b = (name: string) => page.getByRole('button', {name, exact:true})
    await b('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Проверка выбора')
    await b('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('v60')
    if (!await b('18 г').isVisible()) await page.getByText('Доза кофе · 15 г', {exact:true}).click()
    await b('18 г').click()
    await expect(page.getByRole('region',{name:'Стартовый рецепт'})).toContainText('18 г кофе · 288 г воды')
    await page.screenshot({path:info.outputPath('starter.png'),fullPage:true})
    const lotUrl = page.url()
    await b('Все настройки зерна').click()
    await expect(b('V60')).toHaveAttribute('aria-pressed','true')
    await expect(b('18 г')).toHaveAttribute('aria-pressed','true')
    await expect(page.getByRole('heading',{name:'V60 · 18 г кофе'})).toBeVisible()
    await b('Готово').click()
    await page.evaluate(url => {location.hash = new URL(url).hash}, lotUrl)
    await expect(b('V60')).toHaveAttribute('aria-pressed','true')
    await expect(b('18 г')).toHaveAttribute('aria-pressed','true')
    // This is in-document selection, not saved recipe data. Reload does not persist it.
    await page.reload()
    await expect(b('V60')).toHaveAttribute('aria-pressed','false')
    await expect(b('18 г')).toHaveAttribute('aria-pressed','false')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
  })

  test(`beans audit different dose shows reference only at ${width}px`, async ({page}, info) => {
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(({bean,cup,wrong}) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup,wrong]))
      for (const item of [cup,wrong]) localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([item.id,item.createdAt]),'Повторить')
    },{bean,cup,wrong})
    await page.goto('/#/beans/lot-a')
    const b = (name:string) => page.getByRole('button',{name,exact:true})
    await b('V60').click()
    await b('18 г').click()
    const card = page.getByRole('region',{name:'Стартовый план'})
    await card.getByText('Почему такой план',{exact:true}).click()
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('different-dose.png'),fullPage:true})
    await expect(page.getByRole('region',{name:'Рецепт из журнала для этой партии'})).toHaveCount(0)
    const hint = page.getByRole('note',{name:'Другая доза в журнале'})
    await expect(hint).toContainText('15 г')
    await expect(hint).toContainText('18 г')
    await expect(hint.getByRole('link',{name:'Открыть чашку'})).toHaveAttribute('href','#/journal/good-cup')
    await expect(hint.getByRole('button')).toHaveCount(0)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]'))).toEqual([])
    await b('15 г').click()
    await expect(hint).toHaveCount(0)
    await expect(page.getByRole('region',{name:'Рецепт из журнала для этой партии'})).toContainText('243 г воды · 92 °C')
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([cup,wrong])
  })
}

for (const width of [320, 390]) test(`journal grind stays with the selected brew through start at ${width}px`, async ({page}, info) => {
  const home = { id:'comandante-c40', label:'Дом', profileId:'01234567-1234-4321-8123-456789abcdef' }
  const source = { ...cup, grind:{size:'medium', setting:'23 клика', grinder:home} }
  await page.setViewportSize({width, height:width === 320 ? 568 : 844})
  await page.addInitScript(({bean,source,home}) => {
    if (localStorage.getItem('brewmate.beans.v1')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([source]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({grinder:home,
      calibration:{medium:'27 кликов', medium_fine:'27 кликов', medium_coarse:'27 кликов'}}))
    localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([source.id,source.createdAt]), 'Повторить')
  }, {bean,source,home})
  await page.goto('/#/beans')
  const study = process.env.VITE_BM_RECIPE_STUDY === '1'
  await page.getByText(bean.name,{exact:true}).click()
  if (study) {
    await expect(page.locator('html')).toHaveAttribute('data-recipe-study','recipe32')
    await page.getByLabel('Метод заваривания').selectOption('v60')
  } else await page.getByRole('button',{name:'V60',exact:true}).click()

  const group = page.getByRole('group',{name:'Помол из журнала'})
  const grind = group.getByText('Comandante C40 · 23 клика · средний',{exact:true})
  const brew = group.getByRole('button',{name:'Заварить по плану из журнала'})
  await expect(grind).toBeVisible()
  await expect(group).not.toContainText('27 кликов')
  await expect(page.getByRole('region',{name:'Стартовый план'}).getByText('27 кликов',{exact:true})).toBeVisible()
  const shot = (name:string) => page.screenshot({path:info.outputPath(name+'.png')})
  if (study) {
    // Navigate the form as a keyboard user. No locator click before checking the viewport.
    for (let i=0; i<12 && !await brew.evaluate(el=>el===document.activeElement); i++) await page.keyboard.press('Tab')
    await expect(brew).toBeFocused()
    await expect.poll(()=>group.evaluate(async el=>{
      const y = scrollY
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      if (y !== scrollY) return false
      const bottom = document.querySelector('.tabs')!.getBoundingClientRect().top
      return [el.querySelector('strong')!,el.querySelector('button')!].every(node=>{
        const r=node.getBoundingClientRect()
        return r.top>=0 && r.bottom<=bottom && r.left>=0 && r.right<=innerWidth &&
          [r.top+2,r.top+r.height/2,r.bottom-2].every(py=>node.contains(document.elementFromPoint(r.left+r.width/2,py)))
      })
    })).toBe(true)
    await shot('selected-plan')
  }
  await brew.click()
  const start=page.getByRole('button',{name:'Старт',exact:true})
  await expect(start).toBeEnabled()
  await expect(page.locator('.timer-summary').getByText(/23 клика/)).toBeVisible()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toMatchObject([
    {grind:source.grind, doseG:15, waterG:243, tempC:92},
  ])
  await shot('ready')
  await start.click()
  await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
  await expect(page.getByRole('timer')).not.toHaveText('0:00')
  await shot('running')
})
