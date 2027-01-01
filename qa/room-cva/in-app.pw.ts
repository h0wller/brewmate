import { readInvite } from './readInvite'
import { readFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'

// Tests use separate browser profiles; isolate the loopback room store as well.
// The production service and the per-test capacity guard are unchanged.
test.beforeEach(async({request})=>{
  const reset = await request.post('/__bm-qa-room-reset',{headers:{'x-bm-qa-room-reset':'1'}})
  expect(reset.status()).toBe(204)
})

async function downloadResults(page:Page) {
  // A disclosed snapshot should still be exportable if the connection drops.
  await page.context().setOffline(true)
  try {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button',{name:'Скачать итоги',exact:true}).click(),
    ])
    expect(download.suggestedFilename()).toBe('brewmate-cupping-results.txt')
    return await readFile(await download.path(),'utf8')
  } finally { await page.context().setOffline(false) }
}

const nextStage = (page:Page) => page.getByRole('button',{name:'Подтвердить следующий этап'})
const scoreScales = (page:Page) => page.getByRole('combobox',{name:/^Качество:/})
const timer = (page:Page) => page.getByRole('timer',{name:'Время этапа'})

async function reachFinal(host:Page, advanceFirst = () => nextStage(host).click()) {
  await advanceFirst()
  const prompt = host.getByRole('dialog',{name:'Разрушить корку?'})
  await expect(prompt).toBeVisible()
  await prompt.getByRole('button',{name:'Разрушить корку'}).click()
  for (let i=0;i<2;i++) await nextStage(host).click()
  for (const stage of ['Дегустация · первый проход','Дегустация · второй проход']) {
    await expect(host.getByRole('heading',{name:stage})).toBeVisible()
    await expect(nextStage(host)).toBeDisabled()
    host.once('dialog', dialog => dialog.accept())
    await host.getByRole('button',{name:'Продолжить без всех'}).click()
  }
  await expect(host.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
}

async function ballot(page: Page, score: string, beforeComplete?: () => Promise<void>, lots = ['Кения','Руанда'], onVisible?: () => Promise<void>) {
  await expect(page.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
  const open = page.getByRole('button',{name:'Открыть мою карточку'})
  if (await open.isVisible()) await open.click()
  for (const [index,lot] of lots.entries()) {
    const choice = page.getByRole('button',{name: (index + 1) + '. ' + lot})
    if (lots.length > 1) await choice.click()
    else await expect(choice).toHaveCount(0)
    await expect(page.getByRole('group',{name:lot,exact:true})).toBeVisible()
    await expect(scoreScales(page)).toHaveCount(8)
    await onVisible?.()
    for (const scale of await scoreScales(page).all()) await scale.selectOption(score)
    if (lot === 'Кения') await beforeComplete?.()
    await page.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
  }
  await page.getByRole('button',{name:'Отправить оценки'}).click()
  await expect(page.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
}

for (const sourceRole of ['guest','host'] as const) test(`revealed group report survives native full backup from ${sourceRole} into a clean profile without drafts or credentials`,async ({page:host,browser,baseURL},info)=>{
  const guestContext=await browser.newContext({baseURL,viewport:{width:390,height:844},hasTouch:true,acceptDownloads:true})
  const freshContext=await browser.newContext({baseURL,viewport:{width:320,height:740},hasTouch:true,acceptDownloads:true})
  try {
    await host.setViewportSize(sourceRole==='guest' ? {width:320,height:568} : {width:390,height:844})
    await host.goto('/#/cupping')
    const entry=host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite=await readInvite(host)
    const copy=host.getByRole('button',{name:'Скопировать ссылку',exact:true})
    await expect(copy).toBeInViewport()
    const qr = host.getByRole('img',{name:'QR-код для входа в комнату'})
    const qrBox = await qr.boundingBox()
    const tabs = await host.getByRole('navigation',{name:'Основная навигация'}).boundingBox()
    expect(qrBox!.y + qrBox!.height).toBeLessThanOrEqual(tabs!.y)
    await expect(host.getByText('Ведущий и дегустатор',{exact:true})).toBeVisible()
    await host.screenshot({path:info.outputPath('invite.png')})
    const guest=await guestContext.newPage()
    if (sourceRole === 'guest') {
      // Only the clipboard boundary is unavailable. Use the actual invitation in the join form.
      await host.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}))
      await copy.click()
      const link=host.getByLabel('Ссылка для копирования')
      await expect(link).toHaveValue(invite)
      await guest.goto('/#/cupping')
      await guest.locator('.cp-invite > summary').click()
      await guest.getByLabel('Ссылка на комнату',{exact:true}).fill(await link.inputValue())
      await guest.getByRole('button',{name:'Войти по приглашению'}).click()
    } else await guest.goto(invite)
    await expect(guest.getByText('Участник',{exact:true})).toBeVisible()
    await guest.screenshot({path:info.outputPath('join.png')})
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await reachFinal(host)
    const privateHostNote='HOST-PRIVATE-SYNTHETIC-NOTE'
    const privateGuestNote='GUEST-PRIVATE-SYNTHETIC-NOTE'
    await ballot(host,'6',()=>host.getByRole('textbox',{name:'Заметки к качеству'}).fill(privateHostNote),['Кения'])
    await ballot(guest,'7',()=>guest.getByRole('textbox',{name:'Заметки к качеству'}).fill(privateGuestNote),['Кения'])
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toContainText('В итогах 2 из 2 карточек.')
    const sourcePage=sourceRole==='host' ? host : guest
    await expect(sourcePage.getByRole('region',{name:'Итоги сессии'})).toContainText('В итогах 2 из 2 карточек.')
    await sourcePage.screenshot({path:info.outputPath('revealed.png')})
    const result=await downloadResults(sourcePage)
    const id=sourcePage.url().split('/').at(-1)!
    const reportKey='brewmate.room-report.v1.'+id
    const sessionKey='bm-room-session:'+id
    const draftKey='bm-room-draft:'+id
    await sourcePage.getByRole('button',{name:'Завершить и выйти'}).click()
    const history=sourcePage.getByRole('region',{name:'История групповых каппингов'})
    await expect(history.getByText('CVA-104 · Кения',{exact:false})).toBeVisible()
    const source=await sourcePage.evaluate(({reportKey,sessionKey,draftKey})=>({report:localStorage.getItem(reportKey),session:localStorage.getItem(sessionKey),draft:localStorage.getItem(draftKey)}),{reportKey,sessionKey,draftKey})
    expect(JSON.parse(source.report!).report).toBe(result)
    await sourcePage.goto(invite)
    await sourcePage.getByRole('button',{name:'Завершить и выйти'}).click()
    await expect(history.getByText('CVA-104 · Кения',{exact:false})).toHaveCount(1)
    await expect(sourcePage.getByRole('button',{name:/Вернуться в мою комнату|Открыть комнату/})).toHaveCount(0)
    expect(source.draft).toContain(sourceRole==='host' ? privateHostNote : privateGuestNote)
    expect(JSON.parse(source.session!).kind).toBe(sourceRole)
    await sourcePage.goto('/#/settings')
    const backup=sourcePage.getByRole('region',{name:'Резервная копия'})
    await expect(backup.getByRole('button',{name:'Скачать копию',exact:true})).toBeVisible()
    const [backupFile]=await Promise.all([sourcePage.waitForEvent('download'),backup.getByRole('button',{name:'Скачать копию',exact:true}).click()])
    const bytes=await readFile(await backupFile.path())
    const text=bytes.toString('utf8')
    const parsed=JSON.parse(text)
    expect(parsed.personal.roomReports).toEqual([JSON.parse(source.report!)])
    expect(text.includes(JSON.parse(source.session!).key)).toBe(false)
    expect(text).not.toContain(privateGuestNote)
    expect(text).not.toContain(privateHostNote)
    expect(text).not.toContain('bm-room-session:')
    expect(text).not.toContain('bm-room-draft:')
    const fresh=await freshContext.newPage()
    await fresh.goto('/#/settings')
    const freshBackup=fresh.getByRole('region',{name:'Резервная копия'})
    const readFresh=()=>fresh.evaluate(({reportKey,sessionKey,draftKey})=>({report:localStorage.getItem(reportKey),session:localStorage.getItem(sessionKey),draft:localStorage.getItem(draftKey),reportKeys:Object.keys(localStorage).filter(key=>key.startsWith('brewmate.room-report.v1.')),sessionKeys:Object.keys(localStorage).filter(key=>key.startsWith('bm-room-'))}),{reportKey,sessionKey,draftKey})
    expect(await readFresh()).toEqual({report:null,session:null,draft:null,reportKeys:[],sessionKeys:[]})
    const restore=async()=>{
      const [chooser]=await Promise.all([fresh.waitForEvent('filechooser'),freshBackup.getByRole('button',{name:'Загрузить из файла',exact:true}).click()])
      await chooser.setFiles({name:'group-full-backup.json',mimeType:'application/json',buffer:bytes})
      await expect(freshBackup.getByText(/Импорт завершён/)).toBeVisible()
    }
    await restore()
    const restored=await readFresh()
    expect(JSON.parse(restored.report!)).toEqual(JSON.parse(source.report!))
    expect(restored).toMatchObject({session:null,draft:null,reportKeys:[reportKey],sessionKeys:[]})
    await fresh.goto('/#/cupping')
    const imported=fresh.getByRole('region',{name:'История групповых каппингов'})
    await imported.getByText('CVA-104 · Кения',{exact:false}).click()
    await expect(imported.getByText(result,{exact:true})).toBeVisible()
    await freshContext.setOffline(true)
    try {
      const [report]=await Promise.all([fresh.waitForEvent('download'),imported.getByRole('button',{name:'Скачать итоги',exact:true}).click()])
      expect(await readFile(await report.path(),'utf8')).toBe(result)
      await fresh.screenshot({path:info.outputPath('restored-group-report.png')})
    } finally { await freshContext.setOffline(false) }
    await fresh.goto('/#/settings')
    await restore()
    expect(await readFresh()).toEqual(restored)
    await fresh.goto('/#/cupping')
    await expect(imported.getByText('CVA-104 · Кения',{exact:false})).toHaveCount(1)
    expect(await sourcePage.evaluate(({reportKey,sessionKey,draftKey})=>({report:localStorage.getItem(reportKey),session:localStorage.getItem(sessionKey),draft:localStorage.getItem(draftKey)}),{reportKey,sessionKey,draftKey})).toEqual(source)
  } finally { await Promise.all([guestContext.close(),freshContext.close()]) }
})

test('group room guides stages, synchronizes pause and closes unsubmitted guest on partial reveal', async ({page:host,browser},info) => {
  await host.setViewportSize({width:320,height:740})
  const lots = ['Кения','Руанда','Колумбия']
  const contexts = await Promise.all(lots.map(() => browser.newContext({viewport:{width:390,height:844},hasTouch:true})))
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('3')
    for (const [index,lot] of lots.entries()) await entry.getByRole('textbox',{name:'Лот ' + (index + 1),exact:true}).fill(lot)
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('3')
    await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).uncheck()
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    await host.screenshot({path:info.outputPath('room-invite.png')})
    const start = host.getByRole('button',{name:'Начать каппинг'})
    await expect(start).toBeDisabled()
    const [guestA,guestB,guestC] = await Promise.all(contexts.map(context => context.newPage()))
    for (const guest of [guestA,guestB,guestC]) {
      await guest.goto(invite)
      await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
      await guest.getByRole('button',{name:'Войти участником'}).click()
      await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    }
    // In a partially filled room Start is also enabled but requires confirmation.
    await expect(host.getByText('Дегустаторы: 3 из 3')).toBeVisible()
    await expect(start).toBeEnabled()
    await start.click()
    await expect(host.getByRole('region',{name:'Общий таймер'})).toBeVisible()
    await expect(guestA.getByRole('region',{name:'Общий таймер'})).toBeVisible()
    const reveal = host.getByRole('button',{name:'Открыть результаты'})
    await expect(reveal).toHaveCount(0)
    await expect(guestA.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
    await expect(guestA.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(scoreScales(guestA)).toHaveCount(1)
    await expect(scoreScales(guestA).first()).toHaveAccessibleName('Качество: Аромат сухого кофе')
    await expect(guestA.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    const rejected = await guestA.evaluate(async () => {
      const room = location.hash.split('/').at(-1)!
      const credential = JSON.parse(localStorage.getItem('bm-room-session:' + room)!)
      const card = {quality:Array(8).fill(7),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
      const response = await fetch('/api/cupping-room?path=' + encodeURIComponent('/rooms/' + room + '/submit'),{
        method:'POST',headers:{authorization:'Bearer ' + credential.key,'content-type':'application/json'},
        body:JSON.stringify([card,card,card]),
      })
      return response.status
    })
    expect(rejected).toBe(409)
    await expect(host.getByText('Финальные карточки: 0 из 3')).toHaveCount(0)
    await scoreScales(guestA).first().selectOption('5')
    await expect(timer(host)).not.toHaveText('00:00')
    await host.getByRole('button',{name:'Пауза',exact:true}).click()
    await expect(host.getByText('Таймер на паузе')).toBeVisible()
    await expect(guestA.getByText('Таймер на паузе')).toBeVisible()
    const pausedAt = await timer(host).textContent()
    await expect(timer(guestA)).toHaveText(pausedAt!)
    await expect(nextStage(host)).toBeDisabled()
    await guestA.reload()
    await expect(guestA.getByText('Таймер на паузе')).toBeVisible()
    await expect(timer(guestA)).toHaveText(pausedAt!)
    await expect(guestA.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(scoreScales(guestA).first()).toHaveValue('5')
    await host.context().setOffline(true)
    try {
      await host.getByRole('button',{name:'← Каппинг'}).click()
      await host.getByRole('button',{name:'Вернуться в мою комнату'}).click()
      await expect(host.getByText('Нет связи с комнатой.',{exact:false})).toBeVisible()
    } finally { await host.context().setOffline(false) }
    await expect(host.getByText('Таймер на паузе')).toBeVisible({timeout:12_000})
    await expect(timer(host)).toHaveText(pausedAt!)
    await expect(host.getByText('Финальные карточки: 0 из 3')).toHaveCount(0)
    await host.getByRole('button',{name:'Продолжить таймер'}).click()
    await expect(timer(host)).not.toHaveText(pausedAt!)
    await reachFinal(host)
    await ballot(guestA,'5',async () => {
      await guestA.reload()
      await expect(guestA.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
      await expect(guestA.getByRole('combobox',{name:/^Качество:/}).first()).toHaveValue('5')
    }, lots)
    await expect(reveal).toBeDisabled()
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await ballot(guestB,'7',undefined,lots)
    await expect(guestC.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await scoreScales(guestC).first().selectOption('9')
    await expect(reveal).toBeDisabled()
    for (const page of [host,guestA,guestB,guestC]) {
      await expect(page.getByRole('button',{name:'Скачать итоги'})).toHaveCount(0)
      await expect(page.getByRole('button',{name:'Скопировать итоги'})).toHaveCount(0)
    }
    host.once('dialog',dialog => void dialog.accept())
    await host.getByRole('button',{name:'Завершить без оставшихся оценок'}).click()
    await expect(guestC.getByText('Ваша карточка не была отправлена до завершения.')).toBeVisible()
    await expect(guestC.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await expect(scoreScales(guestC).first()).toBeDisabled()
    await expect(guestC.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    for (const page of [host,guestA,guestB]) {
      const results = page.getByRole('region',{name:'Итоги сессии'})
      await expect(results).toBeVisible()
      await expect(results).toContainText('В итогах 2 из 3 карточек.')
      await expect(results).toContainText('карточек 2 из 3 · разброс 10,5')
      await expect(results.getByRole('heading',{name:'Что обсудить'})).toBeVisible()
      await expect(results).toContainText('разница в баллах: 10,5 · ответов 2')
      for (const lot of lots) {
        const card=results.getByRole('article').filter({has:page.getByRole('heading',{name:lot + ':',exact:true})})
        await expect(card).toBeVisible()
        await expect(card).toContainText('карточек 2 из 3 · разброс 10,5')
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
    }
    await expect(host.getByText('Участник 3 · Гость тест: не вошёл в итоги',{exact:true})).toBeVisible()
    await expect(guestA.getByText('Участник 3 · Гость тест: не вошёл в итоги',{exact:true})).toBeVisible()
    const report = await downloadResults(host)
    expect(report).toContain('В итогах 2 из 3 карточек.')
    expect(report).toContain('Неотправленные карточки не учитываются.')
    for (const [index,lot] of lots.entries()) expect(report).toContain('Лот ' + (index + 1) + ': ' + lot + ' · карточек: 2 из 3')
    // Stub only the clipboard boundary; the result was produced by the real loopback room service.
    await host.evaluate(() => {
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async () => { throw new Error('denied') }}})
    })
    await host.getByRole('button',{name:'Скопировать итоги'}).click()
    await expect(host.getByRole('status').filter({hasText:'Не удалось скопировать'})).toBeVisible()
    await expect(host.getByRole('button',{name:'Скачать итоги'})).toBeEnabled()
    await guestA.evaluate(() => {
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async (text:string) => {
        document.documentElement.dataset.report = text
      }}})
    })
    await guestA.context().setOffline(true)
    try {
      await guestA.getByRole('button',{name:'Скопировать итоги'}).click()
      await expect(guestA.getByRole('status').filter({hasText:'Итоги скопированы.'})).toBeVisible()
      expect(await guestA.evaluate(() => document.documentElement.dataset.report)).toBe(report)
    } finally { await guestA.context().setOffline(false) }
    const resultsRegion = (page:Page) => page.getByRole('region',{name:'Итоги сессии'})
    await resultsRegion(host).screenshot({path:info.outputPath('room-report-host-320.png')})
    await resultsRegion(guestA).screenshot({path:info.outputPath('room-report-guest-390.png')})
    expect(report).toContain('разброс: 10,5')
    expect(report).not.toContain('Участник')
    await expect(guestC.getByRole('button',{name:'Скачать итоги'})).toHaveCount(0)
    await expect(guestC.getByRole('button',{name:'Скопировать итоги'})).toHaveCount(0)
    const ownDraft = await guestC.evaluate(() => localStorage.getItem('bm-room-draft:'+location.hash.split('/').at(-1)))
    expect(ownDraft).toBeTruthy()
    await guestC.getByRole('button',{name:'Выйти из комнаты'}).click()
    await expect(guestC.getByText('Завершённых групповых каппингов пока нет.')).toBeVisible()
    await guestC.reload()
    await expect(guestC.getByRole('heading',{name:'Каппинг',exact:true})).toBeVisible()
    await guestC.screenshot({path:info.outputPath('after-unsubmitted-exit.png')})
    await expect(guestC.getByRole('region',{name:'Недавние комнаты на этом устройстве'})).toHaveCount(0)
    await expect(guestC.getByText('Завершённых групповых каппингов пока нет.')).toBeVisible()
    const unsent = guestC.getByRole('region',{name:'Неотправленные карточки'})
    await unsent.getByText(lots.join(', '),{exact:true}).click()
    const [download] = await Promise.all([guestC.waitForEvent('download'),unsent.getByRole('button',{name:'Скачать сохранённый черновик'}).click()])
    expect(await readFile(await download.path(),'utf8')).toBe(ownDraft)
    await expect(guestB.getByRole('button',{name:'Открыть результаты'})).toHaveCount(0)
    for (const page of [host,guestB]) {
      await page.getByRole('button',{name:'К этапам'}).click()
      await expect(page.getByRole('region',{name:'Общий таймер'})).toBeVisible()
      await page.getByText('Пройденные этапы',{exact:true}).click()
      await expect(page.getByRole('listitem').filter({hasText:'Сухой аромат'})).toBeVisible()
      await expect(nextStage(page)).toHaveCount(0)
      await page.getByRole('button',{name:'Результаты',exact:true}).click()
      await expect(page.getByRole('region',{name:'Итоги сессии'})).toBeVisible()
    }
  } finally { await Promise.all(contexts.map(context => context.close())) }
})

test('host in an existing lobby can take the second seat and taste with one guest',async ({page:host,browser}) => {
  const context = await browser.newContext()
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).uncheck()
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await context.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 1 из 2')).toBeVisible()
    await expect(host.getByRole('button',{name:'Начать каппинг'})).toBeDisabled()
    await host.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await host.getByRole('button',{name:'Я тоже оцениваю кофе'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await reachFinal(host)
    await ballot(host,'5')
    await ballot(guest,'7')
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toContainText('карточек 2 из 2 · разброс 10,5')
  } finally { await context.close() }
})

test('group SCA-103 reveals descriptor counts and intensities without a quality score',async ({page:host,browser},info) => {
  await host.setViewportSize({width:320,height:740})
  const guestContext = await browser.newContext({viewport:{width:390,height:844},hasTouch:true})
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-103/}).check()
    await entry.getByRole('button',{name:'Настроить комнату',exact:true}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('3')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    await expect(host.getByText('Если участник не может войти, обновите BrewMate на его устройстве.')).toBeVisible()
    expect(await host.getByText('Дегустаторы: 1 из 3').isVisible()).toBe(true)
    const guest = await guestContext.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    const start = host.getByRole('button',{name:'Начать каппинг'})
    await expect(start).toBeEnabled()
    host.once('dialog',async dialog => {
      expect(dialog.message()).toContain('2 из 3')
      await dialog.dismiss()
    })
    await start.click()
    await expect(start).toBeVisible()
    host.once('dialog',dialog => void dialog.accept())
    await start.click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await expect(guest.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    const scales = (page:Page) => page.getByRole('combobox',{name:/^Интенсивность:/})
    for (const [page,intensity] of [[host,'0'],[guest,'8']] as const) {
      await expect(page.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
      await expect(scales(page)).toHaveCount(1)
      await scales(page).first().selectOption(intensity)
      if (page === host) await page.getByRole('checkbox',{name:'Ягоды',exact:true}).first().check()
      else await page.getByRole('checkbox',{name:'Аромат сухой и заваренной пробы',exact:true}).check()
      await expect(page.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    }
    await guest.reload()
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(guest.getByRole('checkbox',{name:'Аромат сухой и заваренной пробы',exact:true})).toBeChecked()
    // Actual staged workflow: aroma is available immediately at infusion, not
    // only after breaking the crust. QA room uses 2s instead of 180s.
    await nextStage(host).click()
    await expect(guest.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    await expect(guest.getByRole('combobox',{name:'Интенсивность: Аромат напитка',exact:true})).toBeVisible()
    await expect(guest.getByText('Этап 2 из 7')).toBeVisible()
    for (const colorScheme of ['light','dark'] as const) {
      // Production starts with explicit dark tokens; emulateMedia alone does not change them.
      await guest.emulateMedia({colorScheme})
      await guest.evaluate(theme => document.documentElement.dataset.theme = theme,colorScheme)
      expect(await guest.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(colorScheme)
      expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      await guest.screenshot({path:info.outputPath('room-infusion-' + colorScheme + '-390.png')})
    }
    await guest.getByRole('combobox',{name:'Интенсивность: Аромат напитка',exact:true}).selectOption('8')
    await expect(guest.locator('.cva-descriptor-group > summary')).toContainText('Аромат настоя')
    await expect(guest.locator('.cva-descriptor-group > summary')).not.toContainText('/5')
    const reviewed = guest.getByRole('checkbox',{name:'Аромат сухой и заваренной пробы',exact:true})
    const bounds = await reviewed.boundingBox()
    expect(bounds?.width).toBeLessThanOrEqual(24)

    const prompt = host.getByRole('dialog',{name:'Разрушить корку?'})
    await expect(prompt).toBeVisible()
    await host.screenshot({path:info.outputPath('room-crust-prompt-host-320.png')})
    await expect(guest.getByRole('dialog',{name:'Разрушить корку?'})).toHaveCount(0)
    await expect(host.getByRole('heading',{name:'Заливка и аромат настоя',includeHidden:true})).toBeVisible()
    await prompt.getByRole('button',{name:'Подождать'}).click()
    await expect(prompt).not.toBeVisible()
    await expect(host.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    await nextStage(host).click()
    await expect(prompt).toBeVisible()
    await prompt.getByRole('button',{name:'Разрушить корку'}).click()
    await expect(guest.getByRole('heading',{name:'Разрушение корки и снятие остатков'})).toBeVisible()
    await expect(guest.getByRole('combobox',{name:'Интенсивность: Аромат напитка',exact:true})).toHaveValue('8')
    await expect(guest.getByRole('checkbox',{name:'Аромат сухой и заваренной пробы',exact:true})).toBeChecked()
    for (let i=0;i<2;i++) await nextStage(host).click()
    await expect(guest.getByRole('heading',{name:'Дегустация · первый проход'})).toBeVisible()
    await expect(nextStage(host)).toBeDisabled()
    await guest.getByRole('button',{name:'Готов к следующему проходу'}).click()
    await expect(guest.getByText('Вы готовы. Ожидаем следующий проход.')).toBeVisible()
    await expect(host.getByText('Готовы к следующему проходу: 1 из 2')).toBeVisible()
    await host.getByRole('region',{name:'Готовность участников'}).scrollIntoViewIfNeeded()
    for (const colorScheme of ['light','dark'] as const) {
      // Production starts with explicit dark tokens; emulateMedia alone does not change them.
      await host.emulateMedia({colorScheme})
      await host.evaluate(theme => document.documentElement.dataset.theme = theme,colorScheme)
      expect(await host.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(colorScheme)
      expect(await host.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
      await host.screenshot({path:info.outputPath('room-ready-' + colorScheme + '-320.png')})
    }
    await expect(host.getByText('Финальные карточки:',{exact:false})).toHaveCount(0)
    await expect(host.getByRole('button',{name:'Открыть результаты'})).toHaveCount(0)
    await expect(guest.getByRole('region',{name:'Готовность участников'})).toHaveCount(0)
    await guest.reload()
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(guest.getByRole('button',{name:'Вернуться к оценке'})).toBeVisible()
    await guest.getByRole('button',{name:'Вернуться к оценке'}).click()
    await expect(host.getByText('Готовы к следующему проходу: 0 из 2')).toBeVisible()
    await guest.getByRole('button',{name:'Готов к следующему проходу'}).click()
    await host.getByRole('button',{name:'Готов к следующему проходу'}).click()
    await expect(host.getByText('Готовы к следующему проходу: 2 из 2')).toBeVisible()
    await nextStage(host).click()
    await expect(host.getByRole('heading',{name:'Дегустация · второй проход'})).toBeVisible()
    await expect(host.getByText('Готовы к следующему проходу: 0 из 2')).toBeVisible()
    await expect(nextStage(host)).toBeDisabled()
    host.once('dialog',dialog => dialog.dismiss())
    await host.getByRole('button',{name:'Продолжить без всех'}).click()
    await expect(host.getByRole('heading',{name:'Дегустация · второй проход'})).toBeVisible()
    host.once('dialog',dialog => dialog.accept())
    await host.getByRole('button',{name:'Продолжить без всех'}).click()
    await expect(host.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
    for (const [page,intensity] of [[host,'0'],[guest,'8']] as const) {
      await expect(page.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
      const earlier = page.getByRole('button',{name:'Аромат напитка',exact:true})
      await earlier.click()
      await scales(page).first().selectOption(intensity)
      await earlier.click()
      for (const summary of await page.locator('.cva-descriptor-group > summary').all()) await summary.click()
      await expect(scales(page)).toHaveCount(5)
      for (const scale of await scales(page).all()) await scale.selectOption(intensity)
      await page.getByRole('button',{name:'Отправить оценки'}).click()
      await expect(page.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
    }
    for (const page of [host,guest]) {
      await expect(page.getByRole('list',{name:'Карточки участников'})).toHaveCount(0)
      await expect(page.locator('.room-lobby')).not.toContainText(page === host ? 'Гость тест' : 'Ведущий тест')
    }
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await host.evaluate(() => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function(key:string,value:string) {
        if (key.startsWith('brewmate.room-report.v1.') && !sessionStorage.getItem('qa-report-allow')) throw new DOMException('quota','QuotaExceededError')
        set.call(this,key,value)
      }
    })
    // A held journal lock makes the actual archive write pending.
    await host.evaluate(() => new Promise<void>(started => {
      void navigator.locks.request('brewmate:journal-mutation:v1',async () => {
        started()
        await new Promise<void>(resolve => window.addEventListener('qa-release-archive',()=>resolve(),{once:true}))
      })
    }))
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    await expect(host.getByText('Сохраняем итоги…')).toBeVisible()
    const activeUrl = host.url()
    await host.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Журнал'}).click()
    await expect(host).toHaveURL(activeUrl)
    await expect(host.getByText('Дождитесь окончания операции',{exact:false})).toBeVisible()
    await host.evaluate(() => window.dispatchEvent(new Event('qa-release-archive')))
    await expect(host.getByText('Итоги не удалось сохранить.',{exact:false})).toBeVisible()
    host.once('dialog',dialog=>dialog.dismiss())
    await host.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Журнал'}).click()
    await expect(host).toHaveURL(activeUrl)
    await host.getByRole('button',{name:'Завершить и выйти'}).click()
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toBeVisible()
    await expect(host.getByText('Итоги не удалось сохранить.',{exact:false})).toBeVisible()
    await host.evaluate(() => sessionStorage.setItem('qa-report-allow','1'))
    const outcome = guest.getByRole('region',{name:'Итоги сессии'})
    await expect(outcome).toContainText('Аромат сухого кофе: 4 · ответов 2')
    await expect(outcome).toContainText('Ягоды: 1 из 2')
    await expect(outcome).toContainText('В итогах 2 из 2 карточек.')
    await expect(host.getByText('Участник 1 · Ведущий тест: в итогах',{exact:true})).toBeVisible()
    await expect(guest.getByText('Участник 1 · Ведущий тест: в итогах',{exact:true})).toBeVisible()
    for (const page of [host,guest]) {
      const roster = page.getByRole('list',{name:'Карточки участников'})
      await expect(roster.getByText('Участник 2 · Гость тест: в итогах',{exact:true})).toBeVisible()
      await expect(roster).not.toContainText('· среднее')
    }
    await expect(outcome.getByRole('heading',{name:'Что обсудить'})).toBeVisible()
    await expect(outcome).toContainText('Аромат сухого кофе: от 0 до 8 · ответов 2')
    await expect(outcome).not.toContainText('Итог SCA-104')
    const report = await downloadResults(guest)
    expect(report).toContain('Ягоды: 1 из 2')
    expect(report).toContain('от 0 до 8')
    expect(report).not.toContain('CVA-104')
    await guest.getByRole('button',{name:'К этапам'}).click()
    await expect(guest.getByText('Каппинг завершён. Оценки больше не меняются.')).toBeVisible()
    await guest.getByRole('button',{name:'Результаты',exact:true}).click()
    await expect(outcome).toBeVisible()
    for (const page of [host,guest]) {
      await page.getByRole('button',{name:'Завершить и выйти'}).click()
      await expect(page.getByRole('heading',{name:'История групповых каппингов'})).toBeVisible()
      await page.getByRole('heading',{name:'История групповых каппингов'}).scrollIntoViewIfNeeded()
      if (page === host) await page.screenshot({path:info.outputPath('room-history-host-320.png')})
      await expect(page.getByRole('button',{name:'Вернуться в мою комнату'})).toHaveCount(0)
      await page.reload()
      await expect(page.getByRole('heading',{name:'История групповых каппингов'})).toBeVisible()
      await page.context().setOffline(true)
      try {
        await page.getByText('CVA-103 · Кения',{exact:false}).click()
        await expect(page.getByText('Ягоды: 1 из 2',{exact:false})).toBeVisible()
      } finally { await page.context().setOffline(false) }
    }
  } finally { await guestContext.close() }
})

test('CVA-103 room entry recovers availability and separates the host code from the guest invitation', async ({page:host,browser}) => {
  const guestContext = await browser.newContext()
  const acceptedCode = 'b'.repeat(64)
  let roomsRespond = false
  let posts = 0
  await host.route(/\/api\/cupping-room\?/, async route => {
    const path = new URL(route.request().url()).searchParams.get('path')
    if (path === '/status') {
      if (!roomsRespond) return route.fulfill({ status:503, json:{enabled:false} })
      return route.fulfill({ json:{enabled:true,organizerCode:true,groupMethods:['sca-103-2024','sca-104-2024']} })
    }
    if (path === '/rooms') {
      posts += 1
      expect(route.request().postDataJSON()).toMatchObject({
        method:'sca-103-2024', lots:['Кения','Руанда'], target:3, hostTastes:true,
      })
      if (route.request().headers()['x-cupping-organizer'] !== acceptedCode) {
        return route.fulfill({status:403,json:{code:'host-required'}})
      }
    }
    return route.continue()
  })
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    const method = entry.getByRole('radio',{name:/SCA-103/})
    await method.check()
    await expect(entry.getByText(/^Комнаты сейчас недоступны/)).toBeVisible()
    roomsRespond = true
    await entry.getByRole('button',{name:'Проверить ещё раз'}).click()
    await expect(method).toBeChecked()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('3')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    const code = entry.getByLabel('Одноразовый код ведущего')
    await expect(code).toHaveAccessibleDescription(/QR для входа/)
    await code.fill('a'.repeat(64))
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату',exact:true}).click()
    await expect(entry.getByRole('alert')).toContainText('Сервер не принял код ведущего')
    await expect(entry.getByRole('textbox',{name:'Лот 1',exact:true})).toHaveValue('Кения')
    await code.fill(acceptedCode)
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату',exact:true}).click()
    const invite = await readInvite(host)
    expect(invite).not.toContain(acceptedCode)
    const guest = await guestContext.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 3')).toBeVisible()
    expect(posts).toBe(2)
  } finally { await guestContext.close() }
})

test('guest returns to a paused room after losing connection without losing draft or seat', async ({page:host,browser}) => {
  const guestContext = await browser.newContext()
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await guestContext.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await scoreScales(guest).first().selectOption('5')
    await expect(guest.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    const rejected = await guest.evaluate(async () => {
      const room = location.hash.split('/').at(-1)!
      const credential = JSON.parse(localStorage.getItem('bm-room-session:' + room)!)
      const card = {quality:Array(8).fill(7),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
      const response = await fetch('/api/cupping-room?path=' + encodeURIComponent('/rooms/' + room + '/submit'),{
        method:'POST',headers:{authorization:'Bearer ' + credential.key,'content-type':'application/json'},
        body:JSON.stringify([card,card]),
      })
      return response.status
    })
    expect(rejected).toBe(409)
    await host.getByRole('button',{name:'Пауза',exact:true}).click()
    const pausedAt = await timer(host).textContent()
    await expect(guest.getByText('Таймер на паузе')).toBeVisible()
    await guestContext.setOffline(true)
    try {
      await guest.getByRole('button',{name:'← Каппинг'}).click()
      await expect(guest.getByRole('region',{name:'Начать каппинг'})).toBeVisible()
      await guest.goBack()
      await expect(guest.getByText('Нет связи с комнатой. Подключитесь к интернету, комната откроется автоматически.')).toBeVisible()
      await expect(guest.getByText('Совместный режим пока недоступен.')).toHaveCount(0)
    } finally { await guestContext.setOffline(false) }
    await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible({timeout:12_000})
    await expect(guest.getByText('Таймер на паузе')).toBeVisible()
    await expect(timer(guest)).toHaveText(pausedAt!)
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(scoreScales(guest).first()).toHaveValue('5')
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Продолжить таймер'}).click()
    await expect(timer(host)).not.toHaveText(pausedAt!)
    await reachFinal(host)
    await ballot(guest,'5')
    await ballot(host,'7')
    const reveal = host.getByRole('button',{name:'Открыть результаты'})
    await expect(reveal).toBeEnabled()
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await reveal.click()
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toContainText('разброс')
  } finally { await guestContext.close() }
})

test('SCA-103 guest returns to a paused room after losing connection and keeps draft', async ({page:host,browser}) => {
  const guestContext = await browser.newContext()
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-103/}).check()
    await entry.getByRole('button',{name:'Настроить комнату',exact:true}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await guestContext.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
    const intensity = (page:Page) => page.getByRole('combobox',{name:/^Интенсивность:/})
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(intensity(guest)).toHaveCount(1)
    await intensity(guest).first().selectOption('5')
    await expect(guest.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    const rejected = await guest.evaluate(async () => {
      const room = location.hash.split('/').at(-1)!
      const credential = JSON.parse(localStorage.getItem('bm-room-session:' + room)!)
      const card = {intensity:[5,1,2,3,4,5,6],tags:[[],[],[],[]],tagGroupsReviewed:[false,false,false,false]}
      const response = await fetch('/api/cupping-room?path=' + encodeURIComponent('/rooms/' + room + '/submit'),{
        method:'POST',headers:{authorization:'Bearer ' + credential.key,'content-type':'application/json'},
        body:JSON.stringify([card]),
      })
      return response.status
    })
    expect(rejected).toBe(409)
    await host.getByRole('button',{name:'Пауза',exact:true}).click()
    const pausedAt = await timer(host).textContent()
    await expect(guest.getByText('Таймер на паузе')).toBeVisible()
    await guestContext.setOffline(true)
    try {
      await guest.getByRole('button',{name:'← Каппинг'}).click()
      await expect(guest.getByRole('region',{name:'Начать каппинг'})).toBeVisible()
      await guest.goBack()
      await expect(guest.getByText('Нет связи с комнатой. Подключитесь к интернету, комната откроется автоматически.')).toBeVisible()
      await expect(guest.getByText('Совместный режим пока недоступен.')).toHaveCount(0)
    } finally { await guestContext.setOffline(false) }
    await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible({timeout:12_000})
    await expect(guest.getByText('Таймер на паузе')).toBeVisible()
    await expect(timer(guest)).toHaveText(pausedAt!)
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await expect(intensity(guest).first()).toHaveValue('5')
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Продолжить таймер'}).click()
    await reachFinal(host)
    const complete103 = async (page:Page, score:string) => {
      await expect(page.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
      const open = page.getByRole('button',{name:'Открыть мою карточку'})
      if (await open.isVisible()) await open.click()
      for (const section of ['Сухой аромат','Аромат напитка']) {
        const earlier = page.getByRole('button',{name:section,exact:true})
        await earlier.click()
        await intensity(page).first().selectOption(score)
        await earlier.click()
      }
      for (const summary of await page.locator('.cva-descriptor-group > summary').all()) await summary.click()
      await expect(intensity(page)).toHaveCount(5)
      for (const scale of await intensity(page).all()) await scale.selectOption(score)
      await page.getByRole('button',{name:'Отправить оценки'}).click()
      await expect(page.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
    }
    await complete103(guest,'5')
    await expect(host.getByRole('button',{name:'Открыть результаты'})).toBeDisabled()
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await complete103(host,'7')
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    const results = guest.getByRole('region',{name:'Итоги сессии'})
    await expect(results).toBeVisible()
    await expect(results).toContainText('Аромат сухого кофе: 6 · ответов 2')
    await expect(results).toContainText('В итогах 2 из 2 карточек.')
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toBeVisible()
  } finally { await guestContext.close() }
})

test('guest who opened an invitation without joining is not offered entry until availability returns', async ({page:host,browser}) => {
  const guestContext = await browser.newContext()
  let available = true
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await guestContext.newPage()
    await guest.route(/\/api\/cupping-room\?/, route => {
      const path = new URL(route.request().url()).searchParams.get('path')
      if (path === '/status') return route.fulfill(available
        ? {json:{enabled:true,organizerCode:false,groupMethods:['sca-103-2024','sca-104-2024']}}
        : {status:503,json:{enabled:false}})
      return route.continue()
    })
    await guest.goto(invite)
    await expect(guest.getByRole('button',{name:'Войти участником'})).toBeVisible()
    await expect(host.getByText('Дегустаторы: 1 из 2')).toBeVisible()
    await guest.getByRole('button',{name:'← Каппинг'}).click()
    await expect(guest.getByRole('region',{name:'Начать каппинг'})).toBeVisible()
    available = false
    await guest.goto(invite)
    await expect(guest.getByText('Дегустаторы: 1 из 2')).toBeVisible()
    await expect(guest.getByText('Совместный режим пока недоступен.')).toBeVisible()
    await expect(guest.getByRole('button',{name:'Войти участником'})).toHaveCount(0)
    available = true
    await expect(guest.getByRole('button',{name:'Войти участником'})).toBeVisible({timeout:12_000})
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible({timeout:10_000})
  } finally { await guestContext.close() }
})

for (const width of [320,390]) {
  test(`SCA-104 restores the second lot and closes with one of two cards at ${width}px`,async ({page:host,browser},info) => {
    const viewport = {width,height:740}
    await host.setViewportSize(viewport)
    const contexts = await Promise.all([1,2].map(() => browser.newContext({viewport,hasTouch:true})))
    try {
      await host.goto('/#/cupping')
      const entry = host.getByRole('region',{name:'Начать каппинг'})
      await entry.getByRole('radio',{name:/SCA-104/}).check()
      await entry.getByRole('button',{name:'Настроить комнату'}).click()
      await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('2')
      await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
      await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
      await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('2')
      await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).uncheck()
      if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
      await entry.getByRole('button',{name:'Создать комнату'}).click()
      const invite = await readInvite(host)
      const [guest,pending] = await Promise.all(contexts.map(context => context.newPage()))
      for (const page of [guest,pending]) {
        await page.goto(invite)
        await page.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
        await page.getByRole('button',{name:'Войти участником'}).click()
        await expect(page.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
      }
      await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
      await host.getByRole('button',{name:'Начать каппинг'}).click()
      await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
      await guest.getByRole('button',{name:'2. Руанда',exact:true}).click()
      await scoreScales(guest).first().selectOption('7')
      await expect(guest.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
      const key = 'bm-room-draft:' + guest.url().split('/').at(-1)!
      await expect.poll(() => guest.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.[1].quality[0],key)).toBe(7)
      await guest.reload()
      await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
      await expect(guest.getByRole('button',{name:/^2\. Руанда/})).toHaveAttribute('aria-pressed','true')
      await expect(scoreScales(guest).first()).toHaveValue('7')
      await guest.screenshot({path:info.outputPath('restored-second-lot.png')})
      await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
      await expect(host.getByRole('button',{name:'Завершить без оставшихся оценок'})).toHaveCount(0)
      await reachFinal(host)
      await expect(guest.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
      await expect(guest.getByRole('group',{name:'Дозаполнить ранние оценки'})).toHaveCount(0)
      await expect(scoreScales(guest)).toHaveCount(8)
      await expect(scoreScales(guest).first()).toHaveValue('7')
      await expect(scoreScales(guest).nth(1)).toHaveValue('')
      for (const scale of (await scoreScales(guest).all()).slice(2)) await scale.selectOption('5')
      await guest.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
      await expect(guest.getByRole('button',{name:'Отправить оценки'})).toBeDisabled()
      await guest.screenshot({path:info.outputPath('final-review-missing-aroma.png')})
      await ballot(guest,'5')
      await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
      const results = host.getByRole('region',{name:'Итоги сессии'})
      const close = host.getByRole('button',{name:'Завершить без оставшихся оценок'})
      let warning = ''
      host.once('dialog',async dialog => { warning = dialog.message(); await dialog.dismiss() })
      await close.click()
      expect(warning).toContain('оценка одного дегустатора, без сравнения')
      await expect(results).toHaveCount(0)
      await expect(host.getByRole('button',{name:'Открыть результаты'})).toBeDisabled()
      host.once('dialog',dialog => void dialog.accept())
      await close.click()
      await expect(results.getByText(/В итогах 1 из 2 карточек/)).toBeVisible()
      await expect(results.getByText('Для сравнения нужно хотя бы две карточки на лот.')).toBeVisible()
      for (const name of ['Кения','Руанда'])
        await expect(results.getByRole('article').filter({has:host.getByRole('heading',{name:name + ':',exact:true})})).toContainText('карточек 1 из 2 · разброс нет данных')
      expect(await host.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await host.screenshot({path:info.outputPath('one-of-two-results.png')})
      await expect(pending.getByText('Ваша карточка не была отправлена до завершения.')).toBeVisible()
      await expect(pending.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
      await expect(pending.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
      const report = await downloadResults(host)
      expect(report).toContain('В итогах 1 из 2 карточек.')
      expect(report).toContain('Неотправленные карточки не учитываются.')
    } finally { await Promise.all(contexts.map(context => context.close())) }
  })
}

test('host can cancel a room without losing other active rooms or revealing private cards', async ({page:host,browser}) => {
  await host.setViewportSize({width:320,height:740})
  const guestContext = await browser.newContext({viewport:{width:390,height:844},hasTouch:true})
  const create = async (lot:string) => {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill(lot)
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    return readInvite(host)
  }
  try {
    const first = await create('Кения')
    const second = await create('Руанда')
    expect(second).not.toBe(first)
    await host.getByRole('button',{name:'← Каппинг'}).click()
    await expect(host.getByRole('button',{name:'Вернуться в мою комнату'})).toHaveCount(2)
    await host.goto(first)
    const guest = await guestContext.newPage()
    await guest.goto(first)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
    await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    await scoreScales(guest).first().selectOption('6')
    await host.getByText('Управление комнатой',{exact:true}).click()
    host.once('dialog',dialog => dialog.dismiss())
    await host.getByRole('button',{name:'Отменить каппинг'}).click()
    await expect(host.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
    host.once('dialog',dialog => dialog.accept())
    await host.getByRole('button',{name:'Отменить каппинг'}).click()
    for(const page of [host,guest]) {
      await expect(page.getByText('Каппинг отменён ведущим. Оценки не раскрыты.')).toBeVisible()
      await expect(page.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    }
    await expect(scoreScales(guest).first()).toHaveValue('6')
    await expect(scoreScales(guest).first()).toBeDisabled()
    await guest.getByRole('button',{name:'Выйти из комнаты'}).click()
    await expect(guest.getByText('Завершённых групповых каппингов пока нет.')).toBeVisible()
    await host.getByRole('button',{name:'Выйти из комнаты'}).click()
    await expect(host.getByRole('button',{name:'Вернуться в мою комнату'})).toHaveCount(1)
    await host.reload()
    await host.getByRole('button',{name:'Вернуться в мою комнату'}).click()
    await expect(host.getByRole('list',{name:'Лоты комнаты'})).toContainText('Руанда')
  } finally { await guestContext.close() }
})

test('confirmed expiry retires the active link but keeps local room credentials',async ({page:host}) => {
  await host.goto('/#/cupping')
  const entry = host.getByRole('region',{name:'Начать каппинг'})
  await entry.getByRole('radio',{name:/SCA-104/}).check()
  await entry.getByRole('button',{name:'Настроить комнату'}).click()
  await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
  await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
  if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
  await entry.getByRole('button',{name:'Создать комнату'}).click()
  await readInvite(host)
  const id = (await host.url()).split('/').at(-1)!
  let reads = 0
  await host.route(/\/api\/cupping-room\?/,async route => {
    const path = new URL(route.request().url()).searchParams.get('path')
    if (path === '/rooms/' + id && route.request().method() === 'GET') {
      reads++
      return route.fulfill({status:404,json:{code:'room-not-found'}})
    }
    await route.continue()
  })
  await expect(host.getByRole('heading',{name:'Комната больше недоступна'})).toBeVisible({timeout:12_000})
  await expect(host.getByRole('button',{name:'Вернуться к каппингам'})).toBeVisible()
  expect(await host.evaluate(id => Boolean(localStorage.getItem('bm-room-session:'+id)),id)).toBe(true)
  await host.getByRole('button',{name:'Вернуться к каппингам'}).click()
  await expect(host.getByRole('button',{name:'Вернуться в мою комнату'})).toHaveCount(0)
  expect(reads).toBe(1)
})

test('automatic room card opens and refuses to replace a newer draft from another tab',async ({page:host,browser}) => {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true})
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const a = await context.newPage()
    await a.goto(invite)
    await a.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await a.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(a.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    const b = await context.newPage()
    await b.goto('/#/cupping')
    await b.goto(invite)
    await expect(b.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
    const id = a.url().split('/').at(-1)!
    const key = 'bm-room-draft:'+id
    await scoreScales(a).first().selectOption('6')
    await expect.poll(() => a.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.[0].quality[0],key)).toBe(6)
    await scoreScales(b).first().selectOption('8')
    await expect(b.getByText('Черновик не сохранён:',{exact:false})).toBeVisible()
    expect(await a.evaluate(key => JSON.parse(localStorage.getItem(key)!).at(0).quality[0],key)).toBe(6)
    await expect(b.getByRole('button',{name:'Скачать мой черновик'})).toBeVisible()
    // Refusing a write must not lose the newer onscreen draft via app navigation.
    const roomUrl = b.url()
    b.once('dialog',dialog=>dialog.dismiss())
    await b.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Журнал'}).click()
    await expect(b).toHaveURL(roomUrl)
    await expect(b.getByRole('button',{name:'Скачать мой черновик'})).toBeVisible()
    await expect(scoreScales(b).first()).toHaveValue('8')
    // Browser history and direct hash navigation have the same guard.
    b.once('dialog',dialog=>dialog.dismiss())
    await b.goBack()
    await expect(b).toHaveURL(roomUrl)
    await expect(scoreScales(b).first()).toHaveValue('8')
    b.once('dialog',dialog=>dialog.dismiss())
    await b.evaluate(() => { location.hash = '#/' })
    await expect(b).toHaveURL(roomUrl)
    await expect(scoreScales(b).first()).toHaveValue('8')
    b.once('dialog',dialog=>dialog.accept())
    await b.getByRole('button',{name:'Открыть сохранённые оценки'}).click()
    await expect(scoreScales(b).first()).toHaveValue('6')
    await b.evaluate(key => localStorage.setItem(key,'[]'),key)
    await b.reload()
    await expect(b.getByText('Не удалось прочитать черновик.',{exact:false})).toBeVisible()
    await expect(b.getByRole('region',{name:'Ваши оценки'})).toHaveCount(0)
    expect(await b.evaluate(key => localStorage.getItem(key),key)).toBe('[]')
  } finally { await context.close() }
})

test('stale tab cannot send a complete older card or clobber a card being submitted',async ({page:host,browser}) => {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true})
  let releaseRequest: (()=>void)|undefined
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const a = await context.newPage()
    await a.goto(invite)
    await a.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await a.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await reachFinal(host)
    await expect(a.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
    for (const scale of await scoreScales(a).all()) await scale.selectOption('5')
    await a.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
    await expect(a.getByRole('button',{name:'Отправить оценки'})).toBeEnabled()
    const b = await context.newPage()
    await b.goto(invite)
    await expect(b.getByRole('button',{name:'Отправить оценки'})).toBeEnabled()
    const key = 'bm-room-draft:' + a.url().split('/').at(-1)!
    await scoreScales(a).first().selectOption('7')
    await expect.poll(() => a.evaluate(key => JSON.parse(localStorage.getItem(key)!).at(0).quality[0],key)).toBe(7)
    let posts = 0
    await b.route(/\/api\/cupping-room\?/,async route => {
      if (new URL(route.request().url()).searchParams.get('path')?.endsWith('/submit')) posts++
      await route.continue()
    })
    await b.getByRole('button',{name:'Отправить оценки'}).click()
    await expect(b.getByRole('button',{name:'Скачать мой черновик'})).toBeVisible()
    expect(posts).toBe(0)
    await expect(host.getByText('Финальные карточки: 0 из 2')).toBeVisible()
    b.once('dialog',dialog=>dialog.accept())
    await b.getByRole('button',{name:'Открыть сохранённые оценки'}).click()
    await expect(scoreScales(b).first()).toHaveValue('7')
    await b.unroute(/\/api\/cupping-room\?/)
    let requestStarted = false
    const delay = new Promise<void>(resolve => { releaseRequest = resolve })
    await b.route(/\/api\/cupping-room\?/,async route => {
      if (new URL(route.request().url()).searchParams.get('path')?.endsWith('/submit')) {
        requestStarted = true
        await delay
      }
      await route.continue()
    })
    await b.getByRole('button',{name:'Отправить оценки'}).click()
    await expect.poll(()=>requestStarted).toBe(true)
    await scoreScales(a).first().selectOption('9')
    await expect(a.getByRole('button',{name:'Скачать мой черновик'})).toBeVisible()
    expect(await a.evaluate(key=>JSON.parse(localStorage.getItem(key)!).at(0).quality[0],key)).toBe(7)
    releaseRequest?.()
    await expect(b.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
    await expect(a.getByText('Локальная копия карточки.',{exact:false})).toBeVisible()
    await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
    await host.getByText('Управление комнатой',{exact:true}).click()
    host.once('dialog',dialog=>dialog.accept())
    await host.getByRole('button',{name:'Отменить каппинг'}).click()
    await expect(a.getByText('Каппинг отменён ведущим. Оценки не раскрыты.')).toBeVisible()
    await expect(a.getByRole('button',{name:'Скачать мой черновик'})).toBeVisible()
  } finally { releaseRequest?.(); await context.close() }
})

test('stage clock is not physical cup rest, waiting preserves two lots and final reports', async ({page:host,browser}) => {
  await host.setViewportSize({width:320,height:740})
  const guestContext = await browser.newContext({viewport:{width:390,height:844},hasTouch:true})
  const lots = ['Кения','Руанда']
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('2')
    for (const [index,lot] of lots.entries()) await entry.getByRole('textbox',{name:'Лот ' + (index + 1),exact:true}).fill(lot)
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('2')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await guestContext.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await nextStage(host).click()
    await expect(guest.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    await expect(guest.getByText('Корка каждой чашки должна оставаться нетронутой 3–5 минут после заливки.')).toBeVisible()
    // The local loopback uses a shortened 2s stage clock. In production the
    // prompt is at 180s after entering this stage; a cup poured 45s later
    // has rested 135s, so this is not physical confirmation of every cup.
    const prompt = host.getByRole('dialog',{name:'Разрушить корку?'})
    await expect(prompt).toBeVisible()
    await expect(prompt.getByText('Прошло не менее 3 минут от начала этапа.',{exact:false})).toBeVisible()
    await expect(prompt.getByText('Проверьте выдержку каждой чашки с момента её заливки.',{exact:false})).toBeVisible()
    await expect(guest.getByRole('dialog',{name:'Разрушить корку?'})).toHaveCount(0)
    for (const [index,lot] of lots.entries()) {
      await guest.getByRole('button',{name:(index+1)+'. '+lot}).click()
      await guest.getByRole('combobox',{name:'Качество: Аромат напитка',exact:true}).selectOption(index ? '8' : '6')
    }
    await prompt.getByRole('button',{name:'Подождать'}).click()
    await expect(prompt).not.toBeVisible()
    await expect(host.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    await guest.reload()
    await expect(guest.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    for (const [index,lot] of lots.entries()) {
      await guest.getByRole('button',{name:(index+1)+'. '+lot}).click()
      await expect(guest.getByRole('combobox',{name:'Качество: Аромат напитка',exact:true})).toHaveValue(index ? '8' : '6')
    }
    await expect(prompt).not.toBeVisible()
    await nextStage(host).click()
    await expect(prompt).toBeVisible()
    await prompt.getByRole('button',{name:'Разрушить корку'}).click()
    await expect(guest.getByRole('heading',{name:'Разрушение корки и снятие остатков'})).toBeVisible()
    for (const [index,lot] of lots.entries()) {
      await guest.getByRole('button',{name:(index+1)+'. '+lot}).click()
      await expect(guest.getByRole('combobox',{name:'Качество: Аромат напитка',exact:true})).toHaveValue(index ? '8' : '6')
    }
    for (let i=0;i<2;i++) await nextStage(host).click()
    for (const pass of ['Дегустация · первый проход','Дегустация · второй проход']) {
      await expect(host.getByRole('heading',{name:pass})).toBeVisible()
      await expect(nextStage(host)).toBeDisabled()
      for (const page of [host,guest]) {
        await expect(page.getByRole('heading',{name:pass})).toBeVisible()
        await page.getByRole('button',{name:'Готов к следующему проходу'}).click()
      }
      await expect(host.getByText('Готовы к следующему проходу: 2 из 2')).toBeVisible()
      await nextStage(host).click()
    }
    await ballot(host,'6')
    await expect(guest.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
    for (const [index,lot] of lots.entries()) {
      await guest.getByRole('button',{name:(index+1)+'. '+lot}).click()
      const aroma = guest.getByRole('combobox',{name:'Качество: Аромат напитка',exact:true})
      await expect(aroma).toHaveValue(index ? '8' : '6')
      for (const scale of await guest.getByRole('combobox',{name:/^Качество: (?!Аромат напитка$)/}).all()) await scale.selectOption('6')
      await expect(aroma).toHaveValue(index ? '8' : '6')
      await guest.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
    }
    await guest.getByRole('button',{name:'Отправить оценки'}).click()
    await expect(guest.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
    for (const page of [host,guest]) await expect(page.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    for (const page of [host,guest]) {
      const results = page.getByRole('region',{name:'Итоги сессии'})
      await expect(results).toBeVisible()
      await expect(results).toContainText('В итогах 2 из 2 карточек.')
      for (const [index,lot] of lots.entries()) {
        const card = results.getByRole('article').filter({has:page.getByRole('heading',{name:lot + ':',exact:true})})
        await expect(card).toBeVisible()
        const meta = card.locator('.room-result-meta')
        await expect(meta).toBeVisible()
        await expect(meta).toHaveText('карточек 2 из 2 · разброс ' + (index ? '1,25' : '0'))
      }
      const report = await downloadResults(page)
      for (const [index,lot] of lots.entries()) expect(report).toContain('Лот '+(index+1)+': '+lot+' · карточек: 2 из 2')
      await page.getByRole('button',{name:'Завершить и выйти'}).click()
      await expect(page.getByRole('heading',{name:'История групповых каппингов'})).toBeVisible()
      await expect(page.getByRole('button',{name:'Вернуться в мою комнату'})).toHaveCount(0)
      await page.reload()
      await expect(page.getByRole('heading',{name:'История групповых каппингов'})).toBeVisible()
      await page.context().setOffline(true)
      try {
        await page.getByText('CVA-104 · Кения, Руанда',{exact:false}).click()
        await expect(page.getByText('В итогах 2 из 2 карточек.',{exact:false})).toBeVisible()
      } finally { await page.context().setOffline(false) }
    }
  } finally { await guestContext.close() }
})

test('expired SCA-104 guest can download exact saved own draft and recover from history offline',async ({page:host,browser},info) => {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true,acceptDownloads:true})
  // Deterministic stale UI: hold only the delivered session-key storage event,
  // never the underlying storage write. This models click before list refresh.
  type EventGate = {key:string;held:number}
  await context.addInitScript(() => {
    const gate:EventGate = {key:'',held:0}
    Object.defineProperty(window,'__qaRoomSessionEventGate',{value:gate})
    window.addEventListener('storage',event=>{
      if (gate.key && event.key === gate.key && event.storageArea === localStorage) {
        gate.held++
        event.stopImmediatePropagation()
      }
    },true)
  })
  try {
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    const guest = await context.newPage()
    await guest.goto(invite)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await reachFinal(host)
    await expect(guest.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
    for (const scale of await scoreScales(guest).all()) await scale.selectOption('7')
    await guest.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
    const note = 'Сладкое яблоко · мой локальный черновик'
    await guest.getByRole('textbox',{name:'Заметки к качеству'}).fill(note)
    const id = guest.url().split('/').at(-1)!
    const key = 'bm-room-draft:'+id
    const readRaw = () => guest.evaluate(key=>localStorage.getItem(key),key)
    await expect.poll(async()=>JSON.parse(await readRaw() ?? 'null')?.[0]?.affectiveNotes).toBe(note)
    await expect(guest.getByRole('button',{name:'Отправить оценки'})).toBeEnabled()
    const saved = (await readRaw())!
    expect(JSON.parse(saved)[0].quality).toEqual(Array(8).fill(7))
    expect(JSON.parse(saved)[0].reviewed).toBe(true)
    await expect(guest.getByRole('button',{name:'Скачать сохранённый черновик'})).toHaveCount(0)
    const noOwn = '1'.repeat(32)
    const another = '2'.repeat(32)
    const hostLocal = '4'.repeat(32)
    await guest.evaluate(({another,noOwn,hostLocal,raw})=>{
      localStorage.setItem('bm-room-session:'+another,JSON.stringify({kind:'guest',key:'3'.repeat(32)}))
      localStorage.setItem('bm-room-draft:'+another,raw.replace('Кения','Другой лот').replace('мой локальный черновик','ЧУЖАЯ КОМНАТА'))
      localStorage.setItem('bm-room-draft:'+noOwn,raw.replace('мой локальный черновик','БЕЗ СЕССИИ'))
      localStorage.setItem('bm-room-session:'+hostLocal,JSON.stringify({kind:'host',key:'5'.repeat(32)}))
      localStorage.setItem('bm-room-ended:'+hostLocal,'expired')
      localStorage.setItem('bm-room-draft:'+hostLocal,raw.replace('Кения','Другой аккаунт'))
    },{another,noOwn,hostLocal,raw:saved})
    let reads=0, posts=0
    await context.route(/\/api\/cupping-room\?/,async route=>{
      const path=new URL(route.request().url()).searchParams.get('path')
      if (path === '/rooms/'+id || path === '/rooms/'+noOwn) {
        if (route.request().method()==='GET') { reads++; return route.fulfill({status:404,json:{code:'room-not-found'}}) }
        posts++
      }
      await route.continue()
    })
    await expect(guest.getByRole('heading',{name:'Комната больше недоступна'})).toBeVisible({timeout:12_000})
    await guest.screenshot({path:info.outputPath('expired-before-download.png')})
    expect(await readRaw()).toBe(saved)
    const downloadOwn = async()=>{
      const btn=guest.getByRole('button',{name:'Скачать сохранённый черновик'})
      await expect(btn).toBeVisible()
      const [download]=await Promise.all([guest.waitForEvent('download'),btn.click()])
      expect(download.suggestedFilename()).toBe('brewmate-cupping-my-draft.json')
      expect(await readFile(await download.path(),'utf8')).toBe(saved)
      expect(await readRaw()).toBe(saved)
      await expect(guest.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
      await expect(guest.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    }
    await downloadOwn()
    expect(reads).toBe(1)
    const sessionKey='bm-room-session:'+id
    const originalSession=await guest.evaluate(key=>localStorage.getItem(key),sessionKey)
    expect(originalSession).not.toBeNull()
    const otherTab=await context.newPage()
    await otherTab.goto(new URL('/#/cupping',invite).href)
    await expect(otherTab.getByRole('heading',{name:'Каппинг',exact:true,level:1})).toBeVisible()
    const rejectedStaleDownload=async (replacement:string|null)=>{
      const button=guest.getByRole('button',{name:'Скачать сохранённый черновик'})
      await expect(button).toBeVisible()
      await guest.bringToFront()
      await guest.evaluate(key=>{
        const gate=(window as unknown as {__qaRoomSessionEventGate:EventGate}).__qaRoomSessionEventGate
        Object.assign(gate,{key,held:0})
      },sessionKey)
      await otherTab.evaluate(({key,replacement})=>{
        if (replacement===null) localStorage.removeItem(key)
        else localStorage.setItem(key,replacement)
      },{key:sessionKey,replacement})
      const held=()=>guest.evaluate(()=> (window as unknown as {__qaRoomSessionEventGate:EventGate}).__qaRoomSessionEventGate.held)
      await expect.poll(held).toBe(1)
      expect(await guest.evaluate(key=>localStorage.getItem(key),sessionKey)).toBe(replacement)
      await expect(button).toBeVisible() // event cannot refresh this stale DOM before click
      const noDownload=guest.waitForEvent('download',{timeout:1000}).then(()=>false,()=>true)
      await button.click()
      expect(await noDownload).toBe(true) // false means stale bytes actually downloaded
      await expect(guest.getByRole('status').filter({hasText:'Не удалось прочитать сохранённый черновик.'})).toBeVisible()
      expect(await readRaw()).toBe(saved)
      expect(await guest.evaluate(key=>localStorage.getItem(key),sessionKey)).toBe(replacement)
      await otherTab.evaluate(({key,original})=>localStorage.setItem(key,original!),{key:sessionKey,original:originalSession})
      await expect.poll(held).toBe(2)
      await guest.evaluate(()=> { (window as unknown as {__qaRoomSessionEventGate:EventGate}).__qaRoomSessionEventGate.key='' })
      await downloadOwn() // positive control: restored original session permits exact same bytes
    }
    await rejectedStaleDownload(null)
    await guest.reload()
    await expect(guest.getByRole('heading',{name:'Комната больше недоступна'})).toBeVisible()
    await downloadOwn()
    expect(reads).toBe(1) // confirmed expiry remains terminal across reload
    const strangerContext=await browser.newContext()
    try {
      const stranger=await strangerContext.newPage()
      await stranger.route(/\/api\/cupping-room\?/,route=>new URL(route.request().url()).searchParams.get('path')==='/rooms/'+id ? route.fulfill({status:404,json:{code:'room-not-found'}}) : route.continue())
      await stranger.goto(invite)
      await expect(stranger.getByRole('heading',{name:'Комната больше недоступна'})).toBeVisible()
      await expect(stranger.getByRole('button',{name:'Скачать сохранённый черновик'})).toHaveCount(0)
    } finally { await strangerContext.close() }
    await guest.getByRole('button',{name:'Вернуться к каппингам'}).click()
    const recovery=guest.getByRole('region',{name:'Черновики просроченных комнат'})
    await expect(recovery).toContainText('Кения')
    await expect(recovery).not.toContainText('Другой лот')
    await expect(recovery).not.toContainText('Другой аккаунт')
    await recovery.locator('summary').click()
    await context.setOffline(true)
    try { await downloadOwn() } finally { await context.setOffline(false) }
    await rejectedStaleDownload(JSON.stringify({kind:'host',key:'6'.repeat(32)}))
    await otherTab.close()
    await guest.goto(invite.replace(id,noOwn))
    await expect(guest.getByText('Не удалось восстановить участие в комнате.',{exact:false})).toBeVisible()
    await expect(guest.getByRole('button',{name:'Скачать сохранённый черновик'})).toHaveCount(0)
    await guest.reload()
    await expect(guest.getByText('Не удалось восстановить участие в комнате.',{exact:false})).toBeVisible()
    expect(await guest.evaluate(id=>localStorage.getItem('bm-room-session:'+id),noOwn)).toBeNull()
    expect(await guest.evaluate(id=>localStorage.getItem('bm-room-draft:'+id),noOwn)).toContain('БЕЗ СЕССИИ')
    await expect(guest.getByRole('button',{name:'Скачать сохранённый черновик'})).toHaveCount(0)
    expect(posts).toBe(0)
  } finally { await context.close() }
})

test('readiness passes wait for everyone and survive reload, offline, undo and host override (#456)', async ({page:host,browser},info) => {
  await host.setViewportSize({width:320,height:740})
  const contexts = await Promise.all([320,390].map(width => browser.newContext({viewport:{width,height:740},hasTouch:true})))
  const readyButton = (page:Page) => page.getByRole('button',{name:'Готов к следующему проходу'})
  const undo = (page:Page) => page.getByRole('button',{name:'Вернуться к оценке'})
  const count = (n:number) => host.getByText('Готовы к следующему проходу: ' + n + ' из 3')
  try {
    const [a,b] = await Promise.all(contexts.map(context => context.newPage()))
    const shot = async (name:string) => {
      for (const [who,page] of [['host',host],['a',a],['b',b]] as const) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
        await page.screenshot({path:info.outputPath(name + '-' + who + '.png'),fullPage:true})
      }
    }
    const scoresHidden = async () => {
      for (const page of [host,a,b]) await expect(page.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
      await expect(host.getByRole('region',{name:'Готовность участников'})).not.toContainText(/балл|оценк[аи]:/)
    }
    await host.goto('/#/cupping')
    const entry = host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('3')
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite = await readInvite(host)
    for (const page of [a,b]) {
      await page.goto(invite)
      await page.getByRole('textbox',{name:'Имя или псевдоним'}).fill(page === a ? 'Гость А' : 'Гость Б')
      await page.getByRole('button',{name:'Войти участником'}).click()
      await expect(page.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    }
    await expect(host.getByText('Дегустаторы: 3 из 3')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await nextStage(host).click()
    await host.getByRole('dialog',{name:'Разрушить корку?'}).getByRole('button',{name:'Разрушить корку'}).click()
    await nextStage(host).click()
    await nextStage(host).click()

    // First pass: host waits, and everyone can tell which row is theirs.
    for (const page of [a,b]) await expect(readyButton(page)).toBeVisible()
    await expect(nextStage(host)).toBeDisabled()
    await expect(host.getByText('Участник 1 (вы): ещё оценивает')).toBeVisible()
    await expect(a.getByText(/Вы — участник [23]\./)).toBeVisible()
    const numberA = Number((await a.getByText(/Вы — участник \d/).textContent())!.match(/\d/)![0])
    await shot('1-pass1')

    await readyButton(a).click()
    await expect(count(1)).toBeVisible()
    await expect(host.getByText('Участник ' + numberA + ': готов')).toBeVisible()
    await a.reload()
    await expect(undo(a)).toBeVisible()
    await expect(count(1)).toBeVisible()
    await shot('2-a-ready-after-reload')
    await undo(a).click()
    await expect(count(0)).toBeVisible()
    await readyButton(a).click()
    await expect(count(1)).toBeVisible()

    // Lost connection: Russian message next to the button, kept until the taster acts.
    await b.context().setOffline(true)
    await readyButton(b).click()
    const lost = b.getByRole('status').filter({hasText:'Нет связи с комнатой'})
    await expect(lost).toBeVisible()
    await expect(b.getByText('Failed to fetch')).toHaveCount(0)
    expect((await lost.boundingBox())!.y).toBeLessThan((await readyButton(b).boundingBox())!.y)
    await b.screenshot({path:info.outputPath('3-b-offline-viewport.png')})
    await expect(count(1)).toBeVisible()
    await b.context().setOffline(false)
    // A later successful poll must not erase the only sign that the press failed.
    await b.waitForTimeout(5_000)
    await expect(lost).toBeVisible()
    await readyButton(b).click()
    await expect(count(2)).toBeVisible()
    await expect(lost).toHaveCount(0)
    await undo(b).click()
    await expect(count(1)).toBeVisible()

    // A press that reaches the server after the host moved on must not mark the new pass.
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    await b.route(/ready/,async route => { await held; await route.continue() })
    await readyButton(b).click()
    await readyButton(host).click()
    await expect(count(2)).toBeVisible()
    await scoresHidden()
    host.once('dialog',dialog => void dialog.accept())
    await host.getByRole('button',{name:'Продолжить без всех'}).click()
    await expect(count(0)).toBeVisible()
    release()
    await expect(b.getByRole('heading',{name:'Дегустация · второй проход'})).toBeVisible({timeout:12_000})
    await expect(b.getByText('Этап уже изменился',{exact:false})).toHaveCount(0)
    await expect(count(0)).toBeVisible()
    await b.unroute(/ready/)
    await shot('4-pass2')

    // Second pass: all three ready enables the normal button, no override needed.
    for (const page of [a,b,host]) await readyButton(page).click()
    await expect(count(3)).toBeVisible()
    await expect(host.getByRole('button',{name:'Продолжить без всех'})).toHaveCount(0)
    await expect(nextStage(host)).toBeEnabled()
    await scoresHidden()
    await shot('5-pass2-all-ready')
    // An unreadable draft is not a command error: a new stage must not hide it.
    const draftKey = 'bm-room-draft:' + a.url().split('/').at(-1)
    const saved = await a.evaluate(key => { const raw = localStorage.getItem(key); localStorage.setItem(key,'broken'); return raw },draftKey)
    await a.reload()
    const unreadable = a.getByText('Не удалось прочитать черновик.',{exact:false})
    await expect(unreadable).toBeVisible()
    await nextStage(host).click()
    await expect(a.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible({timeout:12_000})
    await expect(unreadable).toBeVisible()
    await a.evaluate(([key,raw]) => raw === null ? localStorage.removeItem(key!) : localStorage.setItem(key!,raw),[draftKey,saved] as const)
    await a.getByRole('button',{name:'Открыть мою карточку'}).click()

    for (const page of [host,a,b]) await ballot(page,'7')
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    for (const page of [host,a,b])
      await expect(page.getByRole('region',{name:'Итоги сессии'})).toContainText('В итогах 3 из 3 карточек.',{timeout:12_000})
    await shot('6-results')
  } finally { await Promise.all(contexts.map(context => context.close())) }
})

// Measure before any action that might move the target. In particular, locator.click()
// could scroll a hidden button into view and mask an obstructed first screen.
async function stageTarget(control:Locator, clearance:number) {
  await expect(control).toBeEnabled()
  const box=await control.evaluate(async el=>{
    await document.fonts.ready
    const r=el.getBoundingClientRect(), nav=document.querySelector('.tabs')!.getBoundingClientRect()
    const x=r.left+r.width/2, y=r.top+r.height/2
    return {x,y,width:r.width,height:r.height,top:r.top,left:r.left,right:innerWidth-r.right,
      gap:Math.min(innerHeight,nav.top)-r.bottom,
      hit:[r.top+2,y,r.bottom-2].every(py=>el.contains(document.elementFromPoint(x,py)))}
  })
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(Math.min(box.top,box.left,box.right)).toBeGreaterThanOrEqual(0)
  expect(box.gap).toBeGreaterThanOrEqual(clearance)
  expect(box.hit).toBe(true)
  return box
}

// A native smooth-scroll gesture keeps moving after its first pixel; wait until scrollY
// stays unchanged across consecutive frames (bounded) before measuring geometry.
async function waitForScrollSettle(page:Page, maxMs=3_000) {
  await page.evaluate(async maxMs=>{
    const frame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
    const deadline=performance.now()+maxMs
    let last=window.scrollY, stable=0
    while(stable<5 && performance.now()<deadline) {
      await frame()
      const y=window.scrollY
      if(y===last) stable++; else { last=y; stable=0 }
    }
  },maxMs)
}

for (const width of [320,390]) test(`named room blind until reveal at ${width}px`,async({page:host,browser,baseURL},info)=>{
  const viewport={width,height:width===320?568:844}
  const study = process.env.VITE_BM_RECIPE_STUDY === '1'
  // Use the ordinary room route and production visual flag, not a mockup.
  const shot = async (page:Page,name:string) => {
    if(study) await page.screenshot({path:info.outputPath(name+'.png')})
  }
  const aboveNav = async (control:import('@playwright/test').Locator) => {
    if(!study)return
    await expect(control).toBeVisible()
    // Record all frames even when this visual condition fails; no scroll to hide it.
    await expect.soft.poll(()=>control.evaluate(el=>{
      const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
      return r.top>=0 && r.bottom<=(nav?.top??innerHeight) && r.left>=0 && r.right<=innerWidth &&
        el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
    }),{message:'The primary room control is visible and unobscured on arrival',timeout:1500}).toBe(true)
  }
  const longName='Мята'.repeat(20) // 80 unbroken characters; must wrap after reveal
  await host.setViewportSize(viewport)
  const contexts=await Promise.all([browser.newContext({baseURL,viewport,hasTouch:true}),browser.newContext({baseURL,viewport,hasTouch:true})])
  try {
    await host.goto('/#/cupping')
    if(study) await expect(host.locator('html')).toHaveAttribute('data-recipe-study','recipe32')
    const entry=host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await shot(host,'01-room-entry')
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('3')
    const name=entry.getByRole('textbox',{name:'Имя или псевдоним'})
    const create=entry.getByRole('button',{name:'Создать комнату'})
    await create.click(); await expect(name).toBeFocused()
    await name.fill('   ');await create.click();await expect(name).toBeFocused()
    await name.fill(' Ведущий ');await create.click()
    const invite=await readInvite(host)
    await expect(host.getByText('Вы: Ведущий',{exact:true})).toBeVisible()
    await shot(host,'02-host-invitation')
    const hostQr=host.getByRole('img',{name:'QR-код для входа в комнату'})
    await aboveNav(hostQr)
    await aboveNav(host.getByRole('button',{name:'Скопировать ссылку',exact:true}))
    if(study && width===320) {
      // A reserve prevents typical system-font differences from clipping the QR.
      await expect.poll(()=>hostQr.evaluate(el=>{
        const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
        return (nav?.top??innerHeight)-r.bottom
      }),{message:'Compact invitation keeps a 24px vertical reserve above navigation'}).toBeGreaterThanOrEqual(24)
      await expect.poll(()=>hostQr.evaluate(el=>el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(184)
    }
    const guests=await Promise.all(contexts.map(ctx=>ctx.newPage()))
    for(const [index,guest] of guests.entries()) {
      await guest.goto(invite)
      const field=guest.getByRole('textbox',{name:'Имя или псевдоним'})
      const join=guest.getByRole('button',{name:'Войти участником'})
      await expect(field).toBeVisible()
      await shot(guest,`03-guest-entry-${index}`)
      await aboveNav(field)
      await aboveNav(join)
      await join.click();await expect(field).toBeFocused()
      await field.fill('   ');await join.click()
      await expect(host.getByText(`Дегустаторы: ${index+1} из 3`)).toBeVisible()
      await field.fill(index===0?' Лис ':longName)
      await guest.screenshot({path:info.outputPath(`join-${index}.png`)})
      await join.click()
      await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
      await expect(guest.getByText('Вы: '+(index===0?'Лис':longName),{exact:true})).toBeVisible()
      await guest.reload()
      await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
      await expect(guest.getByText('Вы: '+(index===0?'Лис':longName),{exact:true})).toBeVisible()
      await expect(guest.getByRole('textbox',{name:'Имя или псевдоним'})).toHaveCount(0)
    }
    await expect(host.getByText('Дегустаторы: 3 из 3')).toBeVisible()
    for(const [index,page] of [host,...guests].entries()) {
      for(const [otherIndex,other] of ['Ведущий','Лис',longName].entries())if(otherIndex!==index)await expect(page.getByText('Вы: '+other,{exact:true})).toHaveCount(0)
      await expect(page.locator('.room-lobby')).not.toContainText(/Участник \d+ · (Ведущий|Лис|Мята)/)
      await expect(page.getByText('Карточки участников',{exact:true})).toHaveCount(0)
      await expect(page.getByRole('list',{name:'Карточки участников'})).toHaveCount(0)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
    await shot(host,'04-host-all-ready')
    await aboveNav(host.getByRole('button',{name:'Начать каппинг'}))
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    const stageTimer = (page:Page) => page.getByRole('region',{name:'Общий таймер'})
    await expect(stageTimer(host).getByText('Оцените сухой аромат. Подтвердите заливку.',{exact:true})).toBeVisible()
    for (const guest of guests) {
      await expect(stageTimer(guest).getByText('Оцените сухой аромат. Заливку подтвердит ведущий.',{exact:true})).toBeVisible()
      await expect(stageTimer(guest)).not.toContainText('Подтвердите заливку.')
    }
    if(study) {
      await expect(host.getByRole('region',{name:'Общий таймер'})).toBeVisible()
      await expect(guests[0].getByRole('region',{name:'Общий таймер'})).toBeVisible()
      await shot(host,'05-host-first-stage')
      await shot(guests[0],'05-guest-first-stage')
      await aboveNav(timer(host))
      await aboveNav(timer(guests[0]))
      const guest=guests[0]
      const first=scoreScales(guest).first()
      await expect(guest.getByRole('button',{name:'1. Кения'})).toHaveCount(0)
      await stageTarget(nextStage(host),8)
      const {x,y}=await stageTarget(first,8)
      const before=await guest.evaluate(()=>window.scrollY)
      await guest.touchscreen.tap(x,y)
      await expect(first).toBeFocused()
      await guest.keyboard.press('Escape')
      expect(await guest.evaluate(()=>window.scrollY)).toBe(before)
      await first.selectOption('5')
      await expect(first).toHaveValue('5')
      expect(await guest.evaluate(()=>window.scrollY)).toBe(before)
      await expect.poll(()=>guest.evaluate(()=>{
        const key='bm-room-draft:'+location.href.split('/').at(-1)
        return JSON.parse(localStorage.getItem(key) ?? 'null')?.[0].quality[0]
      })).toBe(5)
      await shot(guest,'05-guest-first-score')
    }
    await reachFinal(host,study ? async ()=>{
      const {x,y}=await stageTarget(nextStage(host),8)
      await host.mouse.click(x,y)
      await expect(stageTimer(host).getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    } : undefined)
    await shot(host,'06-host-final-stage')
    await ballot(host,'4',undefined,['Кения'])
    await ballot(guests[0],'5',undefined,['Кения'],study ? async ()=>{
      await expect(scoreScales(guests[0]).first()).toHaveValue('5')
      await shot(guests[0],'07-guest-ballot')
    } : undefined)
    await ballot(guests[1],'7',undefined,['Кения'],study ? async ()=>{
      await shot(guests[1],'07-unscored-guest-ballot')
      // Measure the actual selected label against the space left by the borders
      // and the native-select arrow padding; a DOM visibility check alone misses clipping.
      const widths = await scoreScales(guests[1]).evaluateAll(async elements=>{
        await document.fonts.ready
        const ctx=document.createElement('canvas').getContext('2d')!
        return elements.map(element=>{
          const select=element as HTMLSelectElement, style=getComputedStyle(select)
          ctx.font=`${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
          const available=select.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)
          const label=select.selectedOptions[0].text
          return {label,available,required:ctx.measureText(label).width}
        })
      })
      for(const field of widths) {
        expect(field.label).toBe('Не оценено')
        expect.soft(field.available, 'Full unscored label must fit beside the select arrow').toBeGreaterThanOrEqual(field.required+2)
      }
    } : undefined)
    for(const page of [host,...guests]) await expect(page.locator('.room-lobby')).not.toContainText(/Участник \d+ · (Ведущий|Лис|Мята)/)
    await shot(host,'08-host-before-reveal')
    await host.getByRole('button',{name:'Открыть результаты'}).click()
    for(const [index,page] of [host,...guests].entries()) {
      const results=page.getByRole('region',{name:'Итоги сессии'})
      await expect(results).toContainText('В итогах 3 из 3 карточек.')
      const score=results.getByRole('article').filter({has:page.getByRole('heading',{name:'Кения:',exact:true})})
      await expect(score.locator('.room-result-mean')).toHaveText('80,75')
      await expect(score.locator('.room-result-meta')).toHaveText('карточек 3 из 3 · разброс 15,75')
      await expect(results).toContainText('Разница между высшей и низшей оценками: 15,75')
      await expect(results).not.toContainText('сильнее всего')
      await aboveNav(score)
      await shot(page,`09-results-arrival-${index}`)
      for(const [i,n] of ['Ведущий','Лис',longName].entries()) await expect(page.getByText(`Участник ${i+1} · ${n}: в итогах`,{exact:false})).toBeVisible()
      const roster = results.getByRole('list',{name:'Карточки участников'})
      await expect(roster.getByRole('listitem')).toHaveCount(3)
      if(page === host) {
        for (const [i,mean] of ['73,75','79','89,5'].entries())
          await expect(roster.getByRole('listitem').nth(i)).toContainText('· среднее '+mean)
      } else await expect(results).not.toContainText('· среднее')
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
    await host.screenshot({path:info.outputPath('revealed-host.png')})
    await guests[0].screenshot({path:info.outputPath('revealed-guest.png')})
    expect(await downloadResults(host)).not.toMatch(/Ведущий|Лис|Мята/)
  } finally {await Promise.all(contexts.map(ctx=>ctx.close()))}
})

test('named room blind until reveal · long names and two lots at 320px',async({page:host,browser,baseURL},info)=>{
  const viewport={width:320,height:568}
  await host.setViewportSize(viewport)
  const context=await browser.newContext({baseURL,viewport,hasTouch:true})
  try {
    const longLot='Кофе'.repeat(20)
    await host.goto('/#/cupping')
    const entry=host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('2')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill(longLot)
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('2')
    await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const guest=await context.newPage()
    await guest.goto(await readInvite(host))
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Мята'.repeat(20))
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    const ballot=guest.getByRole('region',{name:'Ваши оценки'})
    await expect(ballot.getByRole('group',{name:longLot,exact:true})).toBeVisible()
    const noOverflow=async()=>expect(await guest.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
    await noOverflow()
    await guest.screenshot({path:info.outputPath('two-lots-arrival.png')})
    const first=scoreScales(guest).first()
    // A page-down gesture is allowed only in this long multi-lot case.
    await guest.keyboard.press('PageDown')
    await expect.poll(()=>guest.evaluate(()=>scrollY)).toBeGreaterThan(0)
    await waitForScrollSettle(guest)
    await stageTarget(first,0)
    await guest.screenshot({path:info.outputPath('two-lots-after-scroll.png')})
    await first.selectOption('6')
    await ballot.getByRole('button',{name:'2. Руанда'}).click()
    await first.selectOption('7')
    await ballot.getByRole('button',{name:'1. '+longLot}).click()
    await expect(first).toHaveValue('6')
    await noOverflow()
  } finally {await context.close()}
})

test('unsubmitted guest can recover own card directly after known partial reveal and offline room reload',async({page:host,browser},info)=>{
  const contexts=await Promise.all([1,2].map(()=>browser.newContext({viewport:{width:390,height:844},hasTouch:true,acceptDownloads:true,serviceWorkers:'block'})))
  try{
    await host.goto('/#/cupping')
    const entry=host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('2')
    await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).uncheck()
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite=await readInvite(host),[guest,pending]=await Promise.all(contexts.map(c=>c.newPage()))
    for(const [page,name] of [[guest,'Сдал оценку'],[pending,'Не успел']] as const){
      await page.goto(invite);await page.getByRole('textbox',{name:'Имя или псевдоним'}).fill(name)
      await page.getByRole('button',{name:'Войти участником'}).click()
      await expect(page.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    }
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible();await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(pending.getByRole('region',{name:'Ваши оценки'})).toBeVisible();await scoreScales(pending).first().selectOption('9')
    await reachFinal(host);await ballot(guest,'5',undefined,['Кения'])
    await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
    const id=pending.url().split('/').at(-1)!,draft='bm-room-draft:'+id,ended='bm-room-ended:'+id
    const raw=await pending.evaluate(k=>localStorage.getItem(k),draft);expect(raw).toBeTruthy();expect(JSON.parse(raw!)[0].quality[0]).toBe(9)
    host.once('dialog',dialog=>dialog.accept());await host.getByRole('button',{name:'Завершить без оставшихся оценок'}).click()
    await expect(pending.getByText('Ваша карточка не была отправлена до завершения.')).toBeVisible()
    await expect.poll(()=>pending.evaluate(k=>localStorage.getItem(k),ended)).toBe('unsubmitted')
    await expect(host.getByRole('region',{name:'Итоги сессии'})).toContainText('В итогах 1 из 2 карточек.')
    await expect(guest.getByRole('region',{name:'Итоги сессии'})).toBeVisible()
    const snapshot=()=>pending.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(k=>[k,localStorage.getItem(k)])))
    const before=await snapshot()
    // Only the room API is offline: the shell loads normally; no server or
    // storage mutation, no fabricated terminal marker.
    let requests=0
    await pending.context().route('**/api/cupping-room?*',route=>{
      if(new URL(route.request().url()).searchParams.get('path')==='/rooms/'+id){requests++;return route.abort('failed')}
      return route.continue()
    })
    await pending.reload()
    await expect.poll(()=>requests,{timeout:12_000}).toBeGreaterThan(0)
    await expect(pending.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await expect(pending.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    await pending.screenshot({path:info.outputPath('offline-direct.png'),fullPage:true})
    console.log(JSON.stringify({requests,ended:await pending.evaluate(k=>localStorage.getItem(k),ended),text:await pending.locator('.room-lobby').innerText(),rawUnchanged:(await snapshot())[draft]===raw}))
    const exportButton=pending.getByRole('button',{name:'Скачать сохранённый черновик'})
    await expect(exportButton).toBeVisible({timeout:8000})
    const [download]=await Promise.all([pending.waitForEvent('download'),exportButton.click()])
    expect(await readFile(await download.path(),'utf8')).toBe(raw)
    expect(await snapshot()).toEqual(before)
    await expect(pending.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    await expect(pending.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    // The local fallback must not replace the real online terminal snapshot.
    await pending.context().unroute('**/api/cupping-room?*')
    await expect(pending.getByText('Ваша карточка не была отправлена до завершения.')).toBeVisible({timeout:12_000})
    await expect(pending.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    const open=pending.getByRole('button',{name:'Открыть мою карточку'})
    if(await open.isVisible())await open.click()
    await expect(scoreScales(pending).first()).toHaveValue('9')
    await expect(scoreScales(pending).first()).toBeDisabled()
    await expect(pending.getByRole('button',{name:'Отправить оценки'})).toHaveCount(0)
    expect(await snapshot()).toEqual(before)
  }finally{await Promise.all(contexts.map(c=>c.close()))}
})

for(const width of [320,390]) test(`@stage-navigation host revisits a stage without losing guest draft or readiness at ${width}px`,async({page:host,browser,baseURL},info)=>{
  const viewport={width,height:width===320?568:844}
  await host.setViewportSize(viewport)
  const context=await browser.newContext({baseURL,viewport,hasTouch:true})
  const guest=await context.newPage()
  const previous=(page:Page)=>page.getByRole('button',{name:'← Предыдущий этап',exact:true})
  const heading=(page:Page,name:string)=>page.getByRole('heading',{name,exact:true})
  const state=(page:Page)=>page.evaluate(async()=>{
    const id=location.hash.split('/').at(-1)!
    const key=JSON.parse(localStorage.getItem('bm-room-session:'+id)!).key
    const r=await fetch('/api/cupping-room?path='+encodeURIComponent('/rooms/'+id),{headers:{authorization:'Bearer '+key}})
    if(!r.ok)throw Error('Room snapshot unavailable')
    return r.json()
  })
  const raw=(page:Page)=>page.evaluate(()=>localStorage.getItem('bm-room-draft:'+location.hash.split('/').at(-1)))
  const back=async()=>{host.once('dialog',dialog=>{expect(dialog.message()).toContain('фактическое время заваривания не возвращается');void dialog.accept()});await previous(host).click()}
  try{
    await host.goto('/#/cupping')
    const entry=host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату'}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('1')
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    await guest.goto(await readInvite(host))
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(heading(guest,'Сухой аромат')).toBeVisible()
    await expect(previous(host)).toHaveCount(0)
    await expect(previous(guest)).toHaveCount(0)
    await scoreScales(guest).first().selectOption('5')
    await expect.poll(()=>raw(guest)).toContain('5')
    const original=await raw(guest)
    await nextStage(host).click()
    await expect(host.getByRole('dialog',{name:'Разрушить корку?'})).toBeVisible()
    await host.getByRole('button',{name:'Разрушить корку',exact:true}).click()
    await expect(heading(host,'Разрушение корки и снятие остатков')).toBeVisible()
    const before=await state(host)
    await host.screenshot({path:info.outputPath('before-back.png')})
    // Dismissed confirmation never sends a transition.
    host.once('dialog',dialog=>dialog.dismiss());await previous(host).click()
    expect((await state(host)).clock.stageVisit).toBe(before.clock.stageVisit)
    await back()
    await expect(heading(host,'Заливка и аромат настоя')).toBeVisible()
    await expect(heading(guest,'Заливка и аромат настоя')).toBeVisible()
    expect((await state(host)).clock.stageVisit).toBe(before.clock.stageVisit+1)
    expect((await state(host)).clock.elapsedMs).toBeGreaterThanOrEqual(before.clock.elapsedMs)
    expect(await raw(guest)).toBe(original)
    await expect(host.getByRole('dialog',{name:'Разрушить корку?'})).toBeVisible()
    await host.getByRole('button',{name:'Разрушить корку',exact:true}).click()
    await nextStage(host).click();await nextStage(host).click()
    await expect(heading(guest,'Дегустация · первый проход')).toBeVisible()
    const ready=guest.getByRole('button',{name:'Готов к следующему проходу'})
    await ready.click()
    await expect(host.getByText('Готовы к следующему проходу: 1 из 2')).toBeVisible()
    host.once('dialog',dialog=>dialog.accept());await host.getByRole('button',{name:'Продолжить без всех'}).click()
    await expect(heading(host,'Дегустация · второй проход')).toBeVisible()
    await back()
    await expect(heading(guest,'Дегустация · первый проход')).toBeVisible()
    await expect(host.getByText('Готовы к следующему проходу: 0 из 2')).toBeVisible()
    await expect(ready).toBeVisible()
    await expect(previous(guest)).toHaveCount(0)
    expect(await raw(guest)).toBeTruthy()
    // Re-entered pass cannot inherit readiness; pause also hides backward action.
    await host.getByRole('button',{name:'Пауза',exact:true}).click()
    await expect(previous(host)).toHaveCount(0)
    await host.getByRole('button',{name:'Продолжить таймер',exact:true}).click()
    await expect(previous(host)).toBeVisible()
    await host.screenshot({path:info.outputPath('returned-pass.png')})
  }finally{await context.close()}
})
