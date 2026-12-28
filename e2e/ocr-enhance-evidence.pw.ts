import { expect, test } from '@playwright/test'

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGN8tD6fgRTARJLqUQ2jGoaUBgBQ3QIggE2fygAAAABJRU5ErkJggg==', 'base64')
test.use({serviceWorkers:'block'})

test('enhancing the same label keeps earlier literal evidence; new photo clears it', async ({page}) => {
  // Real crop transcript and its poorer enhanced pass, replayed deterministically.
  // This is a UI regression test, not a Tesseract accuracy test.
  await page.route(/\/(?:assets\/localLabelOcr-[^/]+\.js|src\/ai\/localLabelOcr\.ts)(?:\?.*)?$/, route => route.fulfill({
    contentType:'application/javascript',body:`export async function readLabelOnDevice(jpeg, signal, layout, alternate, preferRussian, onChoices) {
      const first = Boolean(alternate)
      const raw = first ? 'Variety: GESHA:\\nRegion?\\nNARINO, COLOMBIA.\\nPlace: BUESACO.' : 'SHED VERSE\\nIGE\\nUESACO'
      onChoices?.(raw.split('\\n')); return raw
    }`
  }))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  async function pick(name:string,button:RegExp){
    const [file]=await Promise.all([page.waitForEvent('filechooser'),bag.getByRole('button',{name:button}).click()])
    await file.setFiles({name,mimeType:'image/png',buffer:tinyPng})
  }
  await pick('fixture.png',/^(Добавить фото пачки|Галерея)$/)
  await bag.getByRole('button',{name:'Прочитать на устройстве',exact:true}).click()
  const origin=bag.getByLabel('Страна или регион',{exact:true})
  const choice=bag.getByRole('button',{name:/NARINO, COLOMBIA/})
  await expect(choice).toBeVisible()
  await expect(origin).toHaveValue('')
  await bag.getByRole('button',{name:'Усилить мелкий текст',exact:true}).click()
  await expect(bag.getByRole('button',{name:'Усилить мелкий текст',exact:true})).toBeVisible()
  await expect(choice).toBeVisible()
  await expect(origin).toHaveValue('')
  await bag.getByText('Исходный текст распознавания',{exact:true}).click()
  const raw=bag.getByRole('region',{name:'Текст с этикетки'})
  await expect(raw).toContainText('NARINO, COLOMBIA')
  await expect(raw).toContainText('SHED VERSE')
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toEqual([])
  await pick('other.png',/^Галерея$/)
  await expect(choice).toHaveCount(0)
  await expect(bag.getByRole('region',{name:'Текст с этикетки'})).toHaveCount(0)
  await expect(origin).toHaveValue('')
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toEqual([])
})

test('failed crop cannot carry earlier origin evidence into an enhanced read', async ({page}) => {
  await page.route(/\/(?:assets\/localLabelOcr-[^/]+\.js|src\/ai\/localLabelOcr\.ts)(?:\?.*)?$/, route=>route.fulfill({
    contentType:'application/javascript',body:`let reads=0;export async function readLabelOnDevice(jpeg,signal,layout,alternate,preferRussian,onChoices) {
      reads++; if(reads===2) throw new Error('test failed selected-area read')
      const raw=reads===1?'Region?\\nNARINO, COLOMBIA.':'SHED VERSE\\nIGE\\nUESACO'
      onChoices?.(raw.split('\\n'));return raw
    }`
  }))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const [file]=await Promise.all([page.waitForEvent('filechooser'),bag.getByRole('button',{name:/^(Добавить фото пачки|Галерея)$/}).click()])
  await file.setFiles({name:'fixture.png',mimeType:'image/png',buffer:tinyPng})
  await bag.getByRole('button',{name:'Прочитать на устройстве',exact:true}).click()
  const old=bag.getByRole('button',{name:/NARINO, COLOMBIA/})
  await expect(old).toBeVisible()
  await bag.getByRole('button',{name:'Обрезать фото',exact:true}).click()
  const area=bag.getByLabel('Область обрезки фото')
  await area.press('Shift+ArrowLeft')
  await bag.getByRole('button',{name:'Прочитать выделенное'}).click()
  await expect(bag.getByRole('status')).toContainText('Не удалось прочитать фото')
  await expect(old).toHaveCount(0)
  await expect(bag.getByRole('region',{name:'Текст с этикетки'})).toHaveCount(0)
  await bag.getByRole('button',{name:'Повторить на устройстве',exact:true}).click()
  await expect(bag.getByRole('button',{name:'Усилить мелкий текст',exact:true})).toBeVisible()
  await bag.getByRole('button',{name:'Усилить мелкий текст',exact:true}).click()
  await expect(bag.getByRole('button',{name:'Усилить мелкий текст',exact:true})).toBeVisible()
  await expect(old).toHaveCount(0)
  await expect(bag.getByLabel('Страна или регион',{exact:true})).toHaveValue('')
})
