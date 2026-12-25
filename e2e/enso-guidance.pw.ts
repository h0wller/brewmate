import { expect, test } from '@playwright/test'

const privateNote = 'SYNTHETIC_PRIVATE_CUP_NOTE_ENSO'
const cup = { id:'enso-a', title:'Enso A', method:'v60', doseG:15, waterG:250, tempC:93,
  steps:[], startedAt:1, createdAt:2, durationS:180, notes:privateNote, waterTdsBand:'low' }
const otherCup = { ...cup, id:'enso-b', title:'Enso B', createdAt:3, notes:undefined, waterTdsBand:undefined }
const provider='https://enso-provider.invalid'
const guide = (page: import('@playwright/test').Page) => page.getByRole('complementary',{name:'Подсказка Enso'})
async function noChat(page: import('@playwright/test').Page) {
  await expect(page.getByRole('button',{name:'Открыть компаньона'})).toHaveCount(0)
  await expect(page.getByRole('textbox',{name:'Вопрос компаньону'})).toHaveCount(0)
  await expect(page.getByRole('log',{name:'Сообщения компаньона'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Отправить сообщение компаньону'})).toHaveCount(0)
  await expect(page.locator('.companion-fab,.companion-panel')).toHaveCount(0)
}

for (const width of [320,390]) {
  test(`Enso is local, contextual and has no standalone chat at ${width}px`, async ({page,context,baseURL},info) => {
    await page.setViewportSize({width,height:780})
    const origin=new URL(baseURL!).origin
    const requests:string[]=[]
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin || url.pathname==='/api/vision') { requests.push(url.pathname); return route.abort() }
      return route.continue()
    })
    await context.addInitScript(({cup,otherCup,provider})=>{
      if(sessionStorage.getItem('enso-fixture'))return
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup,otherCup]))
      localStorage.setItem('brewmate.ai.v1',JSON.stringify({provider:'custom',apiKey:'synthetic-not-a-credential',baseUrl:provider+'/v1',model:'fixture'}))
      sessionStorage.setItem('enso-fixture','1')
    },{cup,otherCup,provider})
    await page.goto('/#/journal/enso-a')
    await expect(page.getByRole('heading',{name:'Enso A',exact:true})).toBeVisible()
    await noChat(page)
    await expect(guide(page)).toBeVisible()
    await expect(guide(page)).toContainText('Низкий TDS')
    await expect(guide(page)).not.toContainText(privateNote)
    await guide(page).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('enso-journal.png')})
    const raw = await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))
    await guide(page).locator('summary').press('Enter')
    await expect(guide(page).locator('details')).toHaveAttribute('open','')
    await guide(page).getByRole('button',{name:'Скрыть подсказку Enso'}).click()
    await expect(guide(page)).toHaveCount(0)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(raw)
    await page.goto('/#/journal/enso-b')
    await expect(page.getByRole('heading',{name:'Enso B',exact:true})).toBeVisible()
    await expect(guide(page)).toBeVisible()
    await expect(guide(page)).not.toContainText('Низкий TDS')
    await context.setOffline(true)
    await noChat(page)
    expect(requests).toEqual([])
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(raw)
  })
}
