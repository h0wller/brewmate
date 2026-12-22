import { test, expect } from '@playwright/test'

test('editing a recipe offline retains unrecognized grind data and leaves known settings editable', async ({page,context}) => {
  const common = {method:'french',doseG:15,waterG:250,tempC:93,steps:[{duration:120,pourTo:250}],createdAt:1}
  const nested = {id:'nested',title:'Исходный',...common,grind:{setting:'22',grinder:{id:'custom',future:{scale:2}}}}
  const extended = {id:'extended',title:'Второй',...common,grind:{setting:'26',future:[1,2]}}
  const ordinary = {id:'known',title:'Обычный',...common,grind:{setting:'18'}}
  await page.goto('/')
  await page.evaluate(async rows => {
    await navigator.serviceWorker.ready
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify(rows))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({grinder:{id:'timemore-c3'}}))
  }, [nested,extended,ordinary])
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const notice = page.getByRole('button',{name:'Понятно'})
  if (await notice.isVisible()) await notice.click()
  const setting = page.getByLabel('Настройка',{exact:true})
  const save = page.getByRole('button',{name:'Сохранить',exact:true})
  for (const recipe of [nested,extended,ordinary]) {
    await page.goto('/#/brew/'+recipe.id+'/edit')
    if (recipe === ordinary) {
      await setting.fill('19')
    } else {
      await expect(setting).toHaveValue(recipe.grind.setting)
      await expect(setting).not.toBeEditable()
      await expect(page.getByText(/Помол доступен только для чтения/)).toBeVisible()
      if (recipe === extended) await page.getByLabel('Название',{exact:true}).fill('Переименован')
    }
    await save.click()
    await expect(page).toHaveURL(/#\/recipes$/)
  }
  await page.reload()
  const rows = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
  expect(rows[0].grind).toEqual(nested.grind)
  expect(rows[1].grind).toEqual(extended.grind)
  expect(rows[1].title).toBe('Переименован')
  expect(rows[2].grind.setting).toBe('19')
})
