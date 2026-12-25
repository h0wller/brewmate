import { expect,test } from '@playwright/test'
import type { BrewLog,Recipe } from '../src/types'
const cases=[
 {width:320,method:'v60',field:'Кофе, г',invalid:'',valid:'15'},
 {width:390,method:'v60',field:'Вода, г',invalid:'0',valid:'250'},
 {width:390,method:'hario-switch',field:'Кофе, г',invalid:'-1',valid:'12'},
 {width:320,method:'hario-switch',field:'Вода, г',invalid:'',valid:'200'},
] as const
const bean={id:'lot',name:'Синтетический лот',roastDate:'2026-12-01',createdAt:1}
const grinder={id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'}
for(const s of cases)test(`required amount ${s.method} ${s.field} ${s.width}px rejects ${JSON.stringify(s.invalid)} then corrects without losing draft`,async({page},info)=>{
 await page.setViewportSize({width:s.width,height:s.width===320?640:844})
 await page.addInitScript(({bean,grinder})=>{
   if(localStorage.getItem('brewmate.beans.v1'))return
   localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
   localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
 },{bean,grinder})
 await page.goto('/#/recipes')
 await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined))
 const notice=page.getByRole('button',{name:'Понятно',exact:true});await notice.waitFor({state:'visible',timeout:3000}).catch(()=>undefined);if(await notice.isVisible())await notice.click()
 await page.getByRole('button',{name:'Создать свой рецепт',exact:true}).click()
 await page.getByRole('combobox',{name:'Зерно',exact:true}).selectOption(bean.id)
 if(s.method==='hario-switch'){
   await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption(s.method)
   await page.getByRole('button',{name:'Взять настройки',exact:true}).click()
 }
 const title=page.getByLabel('Название',{exact:true})
 const amount=page.getByRole('textbox',{name:s.field,exact:true})
 const save=page.getByRole('button',{name:'Сохранить',exact:true})
 await title.fill('Проверка дозы')
 await page.getByLabel('Настройка',{exact:true}).fill('24 клика')
 await page.getByRole('textbox',{name:'Температура, °C',exact:true}).fill('')
 const recipes=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]') as Recipe[])
 await amount.fill(s.invalid)
 await expect(amount).not.toHaveAttribute('aria-invalid','true')
 await save.click()
 expect(await recipes()).toEqual([])
 await expect(page).toHaveURL(/#\/brew\/new$/)
 await expect(amount).toBeFocused()
 await expect(amount).toHaveAttribute('aria-invalid','true')
 const error=page.locator('[id="'+await amount.getAttribute('aria-describedby')+'"]')
 await expect(error).toContainText('больше нуля')
 await expect(title).toHaveValue('Проверка дозы')
 await expect(page.getByRole('combobox',{name:'Зерно',exact:true})).toHaveValue(bean.id)
 await expect(page.getByLabel('Настройка',{exact:true})).toHaveValue('24 клика')
 await page.screenshot({path:info.outputPath('required-error.png')})
 await amount.fill(s.valid)
 await expect(amount).not.toHaveAttribute('aria-invalid','true')
 await expect(error).toHaveCount(0)
 await save.click()
 await expect(page).toHaveURL(/#\/recipes$/)
 const [recipe]=await recipes()
 expect(recipe).toMatchObject({method:s.method,beanId:bean.id,grind:{setting:'24 клика'},tempC:0})
 expect(recipe.doseG).toBeGreaterThan(0);expect(recipe.waterG).toBeGreaterThan(0)
 await page.getByRole('link',{name:/^Проверка дозы/}).click()
 await expect(page.getByRole('timer')).toHaveText('0:00')
 await expect(page.locator('.timer-summary')).toContainText('24 клика')
 await expect(page.locator('.timer-summary')).not.toContainText('0 °C')
 await page.getByRole('button',{name:'Старт',exact:true}).click()
 await page.getByRole('button',{name:'Пауза',exact:true}).click()
 await page.getByRole('button',{name:/Закончить и записать/}).click()
 await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
 const rows=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')||'[]') as BrewLog[])
 expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({doseG:recipe.doseG,waterG:recipe.waterG,tempC:0,beanId:bean.id})
 await expect(page.getByText('План записи неполный или повреждён — повтор недоступен.')).toHaveCount(0)
 await page.getByRole('button',{name:'Повторить',exact:true}).click()
 await page.getByRole('button',{name:'Сохранить удачный план',exact:true}).click()
 await expect(page.getByRole('timer')).toHaveText('0:00')
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')||'[]'))).toEqual(rows)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(s.width)
})
test('legacy incomplete recipe is readable and unchanged by opening and cancelling editor',async({page})=>{
 const old={id:'old',title:'Старый неполный',method:'v60',doseG:0,waterG:250,tempC:0,steps:[{duration:60,pourTo:250}],createdAt:1}
 await page.addInitScript(old=>{if(!localStorage.getItem('brewmate.recipes.v1'))localStorage.setItem('brewmate.recipes.v1',JSON.stringify([old]))},old)
 await page.goto('/#/recipes')
 await page.getByRole('link',{name:/^Старый неполный/}).click()
 await expect(page.getByRole('timer')).toHaveText('0:00')
 await page.getByRole('button',{name:/Изменить рецепт/}).click()
 await page.getByRole('button',{name:'← Назад',exact:true}).click()
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]'))).toEqual([old])
})


// Step duration is a required plan amount too. Never silently drop a step.
test.describe('required manual step duration', () => {
  const recipeKey = 'brewmate.recipes.v1'
  const bean = { id: 'bean-a', name: 'Тестовое зерно', createdAt: 1 }
  const steps = [{ duration: 45, pourTo: 50, note: 'Блюминг' }, { duration: 135, pourTo: 250, note: 'Пролив' }]
  const a = { id: 'a', title: 'Рецепт А', method: 'v60', doseG: 15, waterG: 250, tempC: 93, beanId: bean.id, steps, createdAt: 1, updatedAt: 1 }
  const b = { ...a, id: 'b', title: 'Рецепт Б' }
  for (const width of [320, 390]) for (const { intent, value } of [
    { intent: 'normal', value: '' }, { intent: 'copy', value: '0' }, { intent: 'rebase', value: '-1' },
  ] as const) {
    test(`step duration ${intent} ${JSON.stringify(value)} at ${width}px is never silently removed`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 })
      const raw = JSON.stringify([a,b], null, 2)
      await page.addInitScript(({ raw, recipeKey, bean }) => {
        if (!localStorage.getItem(recipeKey)) localStorage.setItem(recipeKey, raw)
        if (!localStorage.getItem('brewmate.beans.v1')) localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      }, { raw, recipeKey, bean })
      await page.goto('/#/brew/a/edit')
      const title = page.getByLabel('Название', { exact: true })
      await title.fill('Мой исправляемый рецепт')
      const save = page.getByRole('button', { name: 'Сохранить', exact: true })
      const storedRaw = () => page.evaluate(key => localStorage.getItem(key), recipeKey)
      let expectedRaw = raw
      if (intent !== 'normal') {
        const changed = intent === 'copy' ? [{ ...a, title: 'Свежий А', updatedAt: 2 }, b] : [a, { ...b, title: 'Свежий Б', updatedAt: 2 }]
        expectedRaw = JSON.stringify(changed, null, 2)
        await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: recipeKey, raw: expectedRaw })
        await save.click()
      }
      const retry = intent === 'normal' ? save : page.getByRole('button', {
        name: intent === 'copy' ? 'Сохранить как новый' : 'Обновить список и сохранить', exact: true,
      })
      await expect(retry).toBeVisible()
      const index = width === 320 ? 0 : 1
      const duration = page.getByRole('textbox', { name: `Шаг ${index + 1}: секунды`, exact: true })
      await duration.fill(value)
      await retry.press('Enter')
      expect(await storedRaw()).toBe(expectedRaw)
      await expect(page).toHaveURL(/#\/brew\/a\/edit$/)
      await expect(duration).toBeFocused()
      await expect(duration).toHaveAttribute('aria-invalid', 'true')
      await expect(duration).toHaveAccessibleDescription(/больше нуля/)
      await expect(title).toHaveValue('Мой исправляемый рецепт')
      await expect(page.getByText('Зерно · Тестовое зерно', { exact: true })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await expect(page.getByRole('textbox', { name: /Шаг \d+: секунды/ })).toHaveCount(2)
      await expect(page.getByRole('textbox', { name: `Шаг ${index + 1}: заметка`, exact: true })).toHaveValue(steps[index].note)
      const remove = intent === 'rebase'
      if (remove) {
        await page.getByRole('button', { name: `Удалить шаг ${index + 1}`, exact: true }).click()
        await expect(page.getByRole('textbox', { name: /Шаг \d+: секунды/ })).toHaveCount(1)
      } else {
        await duration.fill(String(steps[index].duration + 5))
        await expect(duration).not.toHaveAttribute('aria-invalid', 'true')
      }
      await retry.click()
      await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
      const records = JSON.parse((await storedRaw())!)
      const result = records.find((r: typeof a) => r.title === 'Мой исправляемый рецепт')
      expect(result.beanId).toBe(bean.id)
      expect(result.steps).toEqual(remove ? steps.filter((_,i) => i !== index) : steps.map((s,i) => i === index ? { ...s, duration: s.duration + 5 } : s))
      if (intent === 'copy') expect(records.find((r: typeof a) => r.id === a.id)).toEqual(JSON.parse(expectedRaw)[0])
    })
  }

  test('legacy invalid steps remain unchanged on open/cancel; first invalid duration gets focus for non-V60 recipe', async ({ page }) => {
    const old = { ...a, method: 'french', steps: [{ ...steps[0], duration: 0 }, { ...steps[1], duration: -1 }] }
    const raw = JSON.stringify([old], null, 2)
    await page.addInitScript(({ key, raw }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, raw)
    }, { key: recipeKey, raw })
    await page.goto('/#/recipes')
    await page.getByRole('link', { name: /^Рецепт А/ }).click()
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    await page.getByRole('button', { name: '← Назад', exact: true }).click()
    await expect(page.getByRole('button', { name: /Изменить рецепт/ })).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), recipeKey)).toBe(raw)
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    const first = page.getByRole('textbox', { name: 'Шаг 1: секунды', exact: true })
    const second = page.getByRole('textbox', { name: 'Шаг 2: секунды', exact: true })
    const save = page.getByRole('button', { name: 'Сохранить', exact: true })
    await save.click()
    await expect(first).toBeFocused()
    await expect(first).toHaveAttribute('aria-invalid', 'true')
    await expect(second).toHaveAttribute('aria-invalid', 'true')
    await first.fill('45')
    await expect(first).not.toHaveAttribute('aria-invalid', 'true')
    await save.click()
    await expect(second).toBeFocused()
    expect(await page.evaluate(key => localStorage.getItem(key), recipeKey)).toBe(raw)
    await second.fill('135')
    await save.click()
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    expect(JSON.parse((await page.evaluate(key => localStorage.getItem(key), recipeKey))!)[0].steps).toEqual(steps)
  })
})
