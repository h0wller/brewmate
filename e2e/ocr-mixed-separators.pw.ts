import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'

test.use({ serviceWorkers: 'block' })

for (const width of [320,390]) test(`mixed OCR separators must not hide a process conflict at ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height:width===320 ? 568 : 844})
  // Controlled OCR output, including an indented contradictory row.
  await page.route(/\/(?:assets\/localLabelOcr-[^/]+\.js|src\/ai\/localLabelOcr\.ts)(?:\?.*)?$/, route=>route.fulfill({
    contentType:'application/javascript',
    body:`export async function readLabelOnDevice(){return 'Название：Солнечный\\n  Сорт: Бурбон\\nОбработка: мытая\\n  Обработка：натуральная'}`
  }))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const choose=bag.getByRole('button',{name:process.env.VITE_BM_RECIPE_STUDY==='1'?'Добавить фото пачки':'Галерея',exact:true})
  const [file]=await Promise.all([page.waitForEvent('filechooser'),choose.click()])
  await file.setFiles(fileURLToPath(new URL('../public/icons/icon-192.png',import.meta.url)))
  const photo=bag.getByRole('img',{name:'Выбранное фото пачки'})
  const url=await photo.getAttribute('src')
  await bag.getByRole('button',{name:'Прочитать на устройстве',exact:true}).click()
  await expect(bag.getByRole('status')).toContainText('Проверь заполненные поля')
  await bag.locator('details').filter({has:page.getByText(/Ещё о зерне/)}).locator('summary').click()
  const processField=bag.getByLabel('Обработка',{exact:true})
  expect(await Promise.all([processField,bag.getByLabel('Название зерна'),bag.getByLabel('Разновидность')].map(field=>field.inputValue())))
    .toEqual(['','Солнечный','Бурбон'])
  await expect(photo).toHaveAttribute('src',url!)
  const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
  expect(await stored()).toEqual([])
  await page.context().setOffline(true)
  await processField.selectOption('natural')
  await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
  await expect.poll(stored).toMatchObject([{name:'Солнечный',variety:'Бурбон',process:'natural'}])
  await page.getByLabel('Способ заваривания').selectOption('v60')
  await expect(page.getByRole('region',{name:'Стартовый рецепт'})).toContainText('15 г кофе · 240 г воды · 93 °C')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
})
