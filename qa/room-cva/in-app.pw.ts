import { test, expect, type Page } from '@playwright/test'

async function readInvite(host: Page) {
  const img = host.getByRole('img',{name:'QR-код для входа в комнату'})
  await expect(img).toBeVisible()
  const link = await host.getByRole('link',{name:'Ссылка для участника'}).getAttribute('href')
  expect(link).toMatch(/^http:\/\/127\.0\.0\.1:4189\/#\/cupping-room\/[a-f0-9]{32}$/)
  if (process.env.BM_QA_JSQR) {
    await host.addScriptTag({path:process.env.BM_QA_JSQR})
    const encoded = await img.evaluate(async svg => {
      const image = new Image()
      const xml = new XMLSerializer().serializeToString(svg)
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 440
      const renderer = canvas.getContext('2d')!
      renderer.drawImage(image,0,0,440,440)
      const pixels = renderer.getImageData(0,0,440,440)
      const decode = (window as unknown as {jsQR:(d:Uint8ClampedArray,w:number,h:number)=>{data:string}|null}).jsQR
      return decode(pixels.data,440,440)?.data ?? null
    })
    expect(encoded).toBe(link)
    return encoded!
  }
  return link!
}

async function ballot(page: Page, score: string, beforeComplete?: () => Promise<void>) {
  await page.getByRole('button',{name:'Открыть мою карточку'}).click()
  const select = page.getByRole('combobox',{name:/^Качество:/})
  for (const scale of await select.all()) await scale.selectOption(score)
  await beforeComplete?.()
  await page.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
  await page.getByRole('button',{name:/2\. Руанда/}).click()
  await expect(select.first()).toHaveValue('')
  for (const scale of await select.all()) await scale.selectOption(score)
  await page.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
  await page.getByRole('button',{name:'Отправить оценки'}).click()
  await expect(page.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
}

test('BrewMate joins two separate guests from QR and reveals only after both submit', async ({page:host,browser}) => {
  const contexts = await Promise.all([browser.newContext(),browser.newContext()])
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Вместе'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).uncheck()
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const start = host.getByRole('button',{name:'Начать каппинг'})
    await expect(start).toBeDisabled()
    const [guestA,guestB] = await Promise.all(contexts.map(context => context.newPage()))
    for (const guest of [guestA,guestB]) {
      await guest.goto(invite)
      await guest.getByRole('button',{name:'Войти участником'}).click()
      await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    }
    await expect(start).toBeEnabled()
    await start.click()
    await expect(host.getByRole('region',{name:'Общий таймер'})).toBeVisible()
    await expect(guestA.getByRole('region',{name:'Общий таймер'})).toBeVisible()
    const reveal = host.getByRole('button',{name:'Открыть результаты'})
    await expect(reveal).toBeDisabled()
    await ballot(guestA,'5',async () => {
      await guestA.reload()
      await guestA.getByRole('button',{name:'Открыть мою карточку'}).click()
      await expect(guestA.getByRole('combobox',{name:/^Качество:/}).first()).toHaveValue('5')
    })
    await expect(reveal).toBeDisabled()
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await ballot(guestB,'7')
    await expect(reveal).toBeEnabled()
    await reveal.click()
    for (const page of [host,guestA,guestB]) {
      const results = page.getByRole('region',{name:'Итоги сессии'})
      await expect(results).toBeVisible()
      await expect(results).toContainText('ответов 2 · разброс 10,5')
    }
    await expect(guestB.getByRole('button',{name:'Открыть результаты'})).toHaveCount(0)
  } finally { await Promise.all(contexts.map(context => context.close())) }
})

test('host in an existing lobby can take the second seat and taste with one guest',async ({page:host,browser}) => {
  const context = await browser.newContext()
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Вместе'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).uncheck()
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await context.newPage()
    await guest.goto(invite)
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 1 из 2')).toBeVisible()
    await expect(host.getByRole('button',{name:'Начать каппинг'})).toBeDisabled()
    await host.getByRole('button',{name:'Я тоже оцениваю кофе'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await ballot(host,'5')
    await ballot(guest,'7')
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toContainText('ответов 2 · разброс 10,5')
  } finally { await context.close() }
})
