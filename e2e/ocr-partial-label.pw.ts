import { expect, test } from '@playwright/test'

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGN8tD6fgRTARJLqUQ2jGoaUBgBQ3QIggE2fygAAAABJRU5ErkJggg==', 'base64')
const fragment = 'ть.\n\nНО\n\nИЖЕ!\n\nal\n\nSon\n\n0\n\nbe\n\n5\n\nT\n\nC\n\nКОЛУМБ\n\nГЕЙ\n\nМОНТЕВЕРДЕ\n\n= НАТУРАЛЬНЫЙ\n\nОБЖАРЕН ПОД ФИЛЬТР\n\n= МАНГО, ЧЕРНИКА, МАЛИНА, ГИБИСКУС, БЕЛЫЕ =.\n\nЦВЕТЫ\n\nКОФЕ НАТУРАЛЬН\n\n,ГОСТ 32775-2014, ДАТА ИЗГОТО\n\nМИЯ/ОБЖАРКИ: 27.10.2026.'
test.use({ serviceWorkers: 'block' })

for (const width of [320,390]) {
  test(`partial OCR recovers with an editable compact form at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:width===320 ? 568 : 844})
    let localReads=0, cloudReads=0
    // Reproduce the actual OCR transcript deterministically, not a claim that
    // the engine can read this photo. Real Tesseract remains covered separately.
    await page.route(/\/(?:assets\/localLabelOcr-[^/]+\.js|src\/ai\/localLabelOcr\.ts)(?:\?.*)?$/, route=>{
      localReads++
      return route.fulfill({ contentType:'application/javascript',body:`export const readLabelOnDevice = async () => ${JSON.stringify(fragment)};` })
    })
    await page.route('**/api/vision',route=>{cloudReads++;return route.abort()})
    await page.goto('/#/')
    const bag=page.getByRole('region',{name:'Новая пачка кофе'})
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),bag.getByRole('button',{name:'Сфотографировать пачку'}).click()])
    await chooser.setFiles({name:'synthetic.png',mimeType:'image/png',buffer:tinyPng})
    await bag.getByRole('button',{name:'Распознать этикетку',exact:true}).click()
    await expect(bag.getByRole('status')).toContainText('Нет связи')
    const photo=bag.getByRole('img',{name:'Выбранное фото пачки'})
    const url=await photo.getAttribute('src')
    await bag.getByText('Прочитать без отправки фото',{exact:true}).click()
    await bag.getByRole('button',{name:'Прочитать на устройстве',exact:true}).click()
    const name=bag.getByLabel('Название зерна',{exact:true})
    await expect(name).toHaveValue('')
    await expect(name).toBeFocused()
    await expect(photo).toHaveAttribute('src',url!)
    await expect(bag.getByLabel('Дата обжарки',{exact:true})).toHaveValue('2026-10-27')
    await expect(bag.getByRole('combobox',{name:'Обработка',exact:true})).toHaveValue('natural')
    await expect(bag.getByLabel('Дата обжарки',{exact:true})).toHaveAccessibleDescription('Из текста этикетки: «МИЯ/ОБЖАРКИ: 27.10.2026.»')
    const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
    expect(await stored()).toEqual([])
    await name.scrollIntoViewIfNeeded()
    await page.screenshot({path:test.info().outputPath('partial-form.png')})
    await bag.getByText('Текст с этикетки',{exact:true}).click()
    const lines=bag.locator('.first-bag-label-lines')
    await expect(lines.getByRole('button',{name:/^МОНТЕВЕРДЕ/})).toBeVisible()
    await expect(lines.getByRole('button',{name:/^ть\./})).toHaveCount(0)
    await expect(lines.getByRole('button',{name:/^Son/})).toHaveCount(0)
    expect(await lines.evaluate(el=>el.clientHeight)).toBeLessThanOrEqual(200)
    expect(await lines.evaluate(el=>el.scrollHeight)).toBeGreaterThan(await lines.evaluate(el=>el.clientHeight))
    await lines.scrollIntoViewIfNeeded()
    await page.screenshot({path:test.info().outputPath('compact-lines.png')})
    await bag.getByRole('button',{name:'Все строки',exact:true}).click()
    await expect(lines.getByRole('button',{name:/^ть\./})).toBeVisible()
    await bag.getByLabel('Куда вставить строку').selectOption('notes')
    await lines.getByRole('button',{name:/^= МАНГО/}).click()
    await expect(bag.getByRole('textbox',{name:'Заметки с пачки',exact:true})).toHaveValue(/МАНГО.*ГИБИСКУС/)
    await bag.getByText('Текст с этикетки',{exact:true}).click()
    await name.fill('Колумбия Гейша Монтеверде')
    if (!await bag.getByLabel('Страна или регион',{exact:true}).isVisible()) await bag.getByText('Дополнить данные о зерне',{exact:true}).click()
    await bag.getByLabel('Страна или регион',{exact:true}).fill('Колумбия')
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
    await expect.poll(stored).toMatchObject([{name:'Колумбия Гейша Монтеверде',origin:'Колумбия',process:'natural',roastDate:'2026-10-27'}])
    expect((await stored()).length).toBe(1)
    expect(localReads).toBe(1)
    expect(cloudReads).toBe(1)
  })
}
