import { test, expect, type Browser, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readInvite } from './readInvite'

// Native host and guest contexts on the existing loopback in-memory service.
// This spec never reads credential values, calls remote services, or bypasses UI.
const lots = ['Кения', 'Руанда'] as const
const methods = ['SCA-103', 'SCA-104'] as const
type Method = typeof methods[number]
const next = (page:Page) => page.getByRole('button',{name:'Подтвердить следующий этап'})
const timer = (page:Page) => page.getByRole('timer',{name:'Время этапа'})
const ballot = (page:Page) => page.getByRole('region',{name:'Ваши оценки'})
const results = (page:Page) => page.getByRole('region',{name:'Итоги сессии'})
const submit = (page:Page) => page.getByRole('button',{name:'Отправить оценки',exact:true})
const reveal = (page:Page) => page.getByRole('button',{name:'Открыть результаты',exact:true})
const scales = (page:Page,method:Method) => ballot(page).getByRole('combobox',{name:method === 'SCA-103' ? /^Интенсивность:/ : /^Качество:/})
const measuredAroma = (page:Page,method:Method) => ballot(page).getByRole('combobox',{name:method === 'SCA-103' ? 'Интенсивность: Аромат напитка' : 'Качество: Аромат напитка',exact:true})
const chooseLot = (page:Page,index:number) => ballot(page).getByRole('button',{name:new RegExp('^'+(index+1)+'\\. '+lots[index])})

async function openRoom(host:Page,browser:Browser,baseURL:string|undefined,method:Method,width:number,fromList=false,join=true) {
  const viewport={width,height:width===320 ? 740 : 844}
  await host.setViewportSize(viewport)
  const context=await browser.newContext({baseURL,viewport,hasTouch:true,acceptDownloads:true})
  try {
    await host.goto('/#/cupping')
    const entry=host.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:new RegExp(method)}).check()
    await entry.getByRole('button',{name:'Настроить комнату',exact:true}).click()
    await entry.getByRole('combobox',{name:'Число лотов'}).selectOption('2')
    for (const [i,lot] of lots.entries()) await entry.getByRole('textbox',{name:'Лот '+(i+1),exact:true}).fill(lot)
    await entry.getByRole('spinbutton',{name:'Число дегустаторов'}).fill('2')
    await expect(entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'})).toBeChecked()
    await expect(entry.getByText('После раскрытия имя увидят ведущий и участники, отправившие оценки. Оно сохранится в их истории на устройстве, но не попадёт в экспорт.',{exact:true})).toBeVisible()
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    const invite=await readInvite(host)
    const guest=await context.newPage()
    if(fromList) {
      await guest.goto('/#/cupping')
      await guest.locator('.cp-invite > summary').click()
      const field=guest.getByLabel('Ссылка на комнату',{exact:true})
      const join=guest.getByRole('button',{name:'Войти по приглашению'})
      await field.fill('a'.repeat(32))
      await join.click()
      await expect(guest.getByText('Вставьте полную ссылку на комнату BrewMate.')).toBeVisible()
      await expect(guest).toHaveURL(/#\/cupping$/)
      await field.fill(invite)
      await join.click()
      await expect(guest).toHaveURL(invite)
    } else await guest.goto(invite)
    await expect(guest.getByText('После раскрытия имя увидят ведущий и участники, отправившие оценки. Оно сохранится в их истории на устройстве, но не попадёт в экспорт.',{exact:true})).toBeVisible()
    if(!join) {
      await expect(guest.getByRole('button',{name:'Войти участником'})).toBeVisible()
      return {context,guest,invite}
    }
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await guest.getByRole('button',{name:'Войти участником'}).click()
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await host.getByRole('button',{name:'Начать каппинг'}).click()
    await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
    await expect(ballot(guest)).toBeVisible()
    await expect(scales(guest,method)).toHaveCount(1)
    return {context,guest,invite}
  } catch (error) { await context.close(); throw error }
}

async function writeDryAndLeave(host:Page,guest:Page,method:Method) {
  for (const [i,value] of ['5','8'].entries()) {
    await chooseLot(guest,i).click()
    await scales(guest,method).first().selectOption(value)
  }
  await expect(submit(guest)).toHaveCount(0)
  await host.getByRole('button',{name:'Пауза',exact:true}).click()
  await expect(guest.getByText('Таймер на паузе')).toBeVisible()
  const pausedAt=await timer(host).textContent()
  // Positive control: the existing host list action can resume its own room.
  await host.getByRole('button',{name:'← Каппинг'}).click()
  await host.getByRole('button',{name:'Вернуться в мою комнату'}).click()
  await expect(host.getByText('Таймер на паузе')).toBeVisible()
  await expect(timer(host)).toHaveText(pausedAt!)
  // Deliberate list navigation + reload, not browser Back or QR history.
  await guest.getByRole('button',{name:'← Каппинг'}).click()
  await expect(guest.getByRole('region',{name:'Начать каппинг'})).toBeVisible()
  await guest.reload()
  await expect(guest.getByRole('region',{name:'Начать каппинг'})).toBeVisible()
  return pausedAt!
}

async function assertReturned(host:Page,guest:Page,method:Method,pausedAt:string) {
  await expect(guest.getByRole('heading',{name:'Сухой аромат',exact:true})).toBeVisible()
  await expect(guest.getByText('Таймер на паузе')).toBeVisible()
  await expect(timer(guest)).toHaveText(pausedAt)
  await expect(guest.getByRole('button',{name:'Войти участником'})).toHaveCount(0)
  await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
  for (const [i,value] of ['5','8'].entries()) {
    await chooseLot(guest,i).click()
    await expect(scales(guest,method).first()).toHaveValue(value)
  }
}

async function assertHidden(host:Page,guest:Page) {
  for (const page of [host,guest]) {
    await expect(results(page)).toHaveCount(0)
    await expect(page.getByText('Ведущий тест',{exact:true})).toHaveCount(0)
    await expect(page.getByText('Гость тест',{exact:true})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Скачать итоги',exact:true})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Скопировать итоги',exact:true})).toHaveCount(0)
  }
}

async function reachFinal(host:Page,guest:Page) {
  await next(host).click()
  const crust=host.getByRole('dialog',{name:'Разрушить корку?'})
  await expect(crust).toBeVisible()
  await crust.getByRole('button',{name:'Разрушить корку'}).click()
  for (let i=0;i<2;i++) await next(host).click()
  for (const pass of ['Дегустация · первый проход','Дегустация · второй проход']) {
    await expect(host.getByRole('heading',{name:pass})).toBeVisible()
    await expect(guest.getByRole('heading',{name:pass})).toBeVisible()
    await expect(next(host)).toBeDisabled()
    await expect(host.getByText('Готовы к следующему проходу: 0 из 2')).toBeVisible()
    await expect(guest.getByRole('region',{name:'Готовность участников'})).toHaveCount(0)
    await guest.getByRole('button',{name:'Готов к следующему проходу'}).click()
    await expect(host.getByText('Готовы к следующему проходу: 1 из 2')).toBeVisible()
    await expect(next(host)).toBeDisabled()
    await assertHidden(host,guest)
    await host.getByRole('button',{name:'Готов к следующему проходу'}).click()
    await expect(host.getByText('Готовы к следующему проходу: 2 из 2')).toBeVisible()
    await next(host).click()
  }
  for (const page of [host,guest]) await expect(page.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
  await expect(host.getByText('Финальные карточки: 0 из 2')).toBeVisible()
  await expect(reveal(host)).toBeDisabled()
  await assertHidden(host,guest)
}

async function fillCard(page:Page,method:Method,score:string,omitSecondAroma=false) {
  const open=page.getByRole('button',{name:'Открыть мою карточку'})
  if (await open.isVisible()) await open.click()
  for (const [i,lot] of lots.entries()) {
    await chooseLot(page,i).click()
    await expect(ballot(page).getByRole('group',{name:lot,exact:true})).toBeVisible()
    if(method==='SCA-103'){
      for(const field of ['Сухой аромат','Аромат напитка']) {
        const toggle=page.getByRole('button',{name:field,exact:true})
        await toggle.click()
        await expect(scales(page,method)).toHaveCount(1)
        if (!(omitSecondAroma && i===1 && field==='Аромат напитка')) await scales(page,method).first().selectOption(score)
        else await expect(scales(page,method).first()).toHaveValue('')
        await toggle.click()
      }
      for (const summary of await ballot(page).locator('.cva-descriptor-group > summary').all()) {
        if (!(await summary.evaluate(element => (element.parentElement as HTMLDetailsElement).open))) await summary.click()
      }
      await expect(scales(page,method)).toHaveCount(5)
      for (const scale of await scales(page,method).all()) await scale.selectOption(score)
    } else {
      await expect(scales(page,method)).toHaveCount(8)
      for (const scale of await scales(page,method).all()) {
        if(omitSecondAroma && i===1 && (await scale.getAttribute('aria-label'))==='Качество: Аромат напитка') continue
        await scale.selectOption(score)
      }
      // Do not assume label implementation: force only the intended test blank.
      if(omitSecondAroma && i===1) await measuredAroma(page,method).selectOption('')
      await ballot(page).getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
    }
  }
  await chooseLot(page,0).click()
}

async function sendCard(page:Page) {
  await expect(submit(page)).toBeEnabled()
  await submit(page).click()
  await expect(page.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
}

async function resultHistory(page:Page,method:Method,count:number) {
  await expect(results(page)).toContainText('В итогах '+count+' из 2 карточек.')
  for (const name of ['Ведущий тест','Гость тест']) await expect(results(page).getByText(name,{exact:true})).toBeVisible()
  const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Скачать итоги',exact:true}).click()])
  const report=await readFile(await file.path(),'utf8')
  expect(report).toContain('В итогах '+count+' из 2 карточек.')
  expect(report).not.toMatch(/Ведущий тест|Гость тест/)
  for(const [i,lot] of lots.entries()) expect(report).toContain('Лот '+(i+1)+': '+lot+' · карточек: '+count+' из 2')
  await page.getByRole('button',{name:'Завершить и выйти'}).click()
  const history=page.getByRole('region',{name:'История групповых каппингов'})
  await expect(history.getByText(method.replace('SCA','CVA')+' · Кения, Руанда',{exact:false})).toBeVisible()
  await page.reload()
  await page.context().setOffline(true)
  try {
    await history.getByText(method.replace('SCA','CVA')+' · Кения, Руанда',{exact:false}).click()
    await expect(history).toContainText('В итогах '+count+' из 2 карточек.')
    for (const name of ['Ведущий тест','Гость тест']) await expect(history.getByText(name,{exact:true})).toBeVisible()
    const [download]=await Promise.all([page.waitForEvent('download'),history.getByRole('button',{name:'Скачать итоги',exact:true}).click()])
    expect(await readFile(await download.path(),'utf8')).toBe(report)
    await expect(page.getByRole('region',{name:'Незавершённые комнаты'})).toHaveCount(0)
  } finally { await page.context().setOffline(false) }
  return report
}

for(const method of methods) for(const width of [320,390]){
  test(`@gap guest can resume an active ${method} room from the cupping list at ${width}px`,async({page:host,browser,baseURL})=>{
    const {context,guest}=await openRoom(host,browser,baseURL,method,width,true)
    try {
      const stopped=await writeDryAndLeave(host,guest,method)
      const active=guest.getByRole('region',{name:'Недавние комнаты на этом устройстве'})
      // No new route required: a discoverable native action in the existing
      // active-room list is enough. Never fall back to invitation/browser Back.
      const action=active.getByRole('button',{name:/Вернуться|Продолжить|Открыть/i}).or(active.getByRole('link',{name:/Вернуться|Продолжить|Открыть/i}))
      await expect(action).toBeVisible({timeout:5000})
      await action.click()
      await assertReturned(host,guest,method,stopped)
      await assertHidden(host,guest)
    } finally { await context.close() }
  })
  test(`@control original invitation restores the seat, both lots and complete ${method} history at ${width}px`,async({page:host,browser,baseURL})=>{
    const {context,guest,invite}=await openRoom(host,browser,baseURL,method,width)
    try {
      const stopped=await writeDryAndLeave(host,guest,method)
      await guest.goto(invite)
      await assertReturned(host,guest,method,stopped)
      await host.getByRole('button',{name:'Продолжить таймер'}).click()
      await reachFinal(host,guest)
      await fillCard(guest,method,'5')
      await sendCard(guest)
      await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
      await expect(reveal(host)).toBeDisabled()
      await assertHidden(host,guest)
      await fillCard(host,method,'7')
      await sendCard(host)
      await expect(host.getByText('Финальные карточки: 2 из 2')).toBeVisible()
      await expect(reveal(host)).toBeEnabled()
      await assertHidden(host,guest)
      await reveal(host).click()
      const hostReport=await resultHistory(host,method,2)
      expect(await resultHistory(guest,method,2)).toBe(hostReport)
    } finally { await context.close() }
  })
  test(`@gap incomplete ${method} final card identifies the exact missing second-lot field at ${width}px`,async({page:host,browser,baseURL})=>{
    const {context,guest}=await openRoom(host,browser,baseURL,method,width)
    try {
      await reachFinal(host,guest)
      await fillCard(guest,method,'5',true)
      await expect(ballot(guest).getByText('Заполнено лотов: 1 из 2')).toBeVisible()
      await expect(submit(guest)).toBeDisabled()
      await expect(host.getByText('Финальные карточки: 0 из 2')).toBeVisible()
      await assertHidden(host,guest)
      // Accessible name can vary; it must identify both lot and missing field,
      // then reveal the actual editor, not just announce that Send is disabled.
      const name=/Руанда.*Аромат напитка|Аромат напитка.*Руанда/i
      const action=guest.getByRole('button',{name}).or(guest.getByRole('link',{name}))
      await expect(action).toBeVisible({timeout:5000})
      await action.click()
      await expect(chooseLot(guest,1)).toHaveAttribute('aria-pressed','true')
      await expect(measuredAroma(guest,method)).toBeVisible()
      await expect(measuredAroma(guest,method)).toBeFocused()
      await expect(measuredAroma(guest,method)).toHaveValue('')
      await measuredAroma(guest,method).selectOption('5')
      if(method==='SCA-103') {
        const correction=guest.getByRole('button',{name:'Аромат напитка',exact:true})
        if(await correction.getAttribute('aria-pressed')==='true') await guest.getByRole('button',{name:'Вернуться к итоговым оценкам',exact:true}).click()
      }
      await expect(ballot(guest).getByText('Заполнено лотов: 2 из 2')).toBeVisible()
      await sendCard(guest)
      await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
      await assertHidden(host,guest)
    } finally { await context.close() }
  })
}

// A real-device report: the third pass can show a completed early section
// while zero final ballots are submitted. Returning must be a named action.
for (const width of [320,390]) test(`@final-correction SCA-103 assigns two complete cards after early correction at ${width}px`, async({page:host,browser,baseURL})=>{
  const {context,guest}=await openRoom(host,browser,baseURL,'SCA-103',width)
  try {
    await reachFinal(host,guest)
    await fillCard(host,'SCA-103','7')
    await fillCard(guest,'SCA-103','5',true)
    const dry=host.getByRole('button',{name:'Сухой аромат',exact:true})
    await dry.click()
    await expect(dry).toHaveAttribute('aria-pressed','true')
    await expect(ballot(host).getByText('Лоты с заполненными полями: 2 из 2')).toBeVisible()
    await expect(host.getByText('Финальные карточки: 0 из 2')).toBeVisible()
    await expect(reveal(host)).toBeDisabled()
    await expect(submit(host)).toHaveCount(0)
    await assertHidden(host,guest)
    const returnToFinal=(page:Page)=>page.getByRole('button',{name:'Вернуться к итоговым оценкам',exact:true})
    await expect(returnToFinal(host)).toBeVisible({timeout:5000})
    await expect(host.getByText('Итоговая карточка: заполнено 2 из 2 лотов.',{exact:false})).toBeVisible()
    await returnToFinal(host).click()
    await expect(dry).toHaveAttribute('aria-pressed','false')
    await expect(host.getByRole('heading',{name:'Отправка итоговой карточки'})).toBeFocused()
    await expect(ballot(host).getByText('Заполнено лотов: 2 из 2')).toBeVisible()
    await sendCard(host)
    await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
    await expect(reveal(host)).toBeDisabled()
    await expect(submit(guest)).toBeDisabled()
    await guest.getByRole('button',{name:/Руанда.*Аромат напитка/}).click()
    await expect(measuredAroma(guest,'SCA-103')).toHaveValue('')
    await measuredAroma(guest,'SCA-103').selectOption('5')
    await returnToFinal(guest).click()
    await expect(ballot(guest).getByText('Заполнено лотов: 2 из 2')).toBeVisible()
    await sendCard(guest)
    await expect(host.getByText('Финальные карточки: 2 из 2')).toBeVisible()
    await assertHidden(host,guest)
    await reveal(host).click()
    const report=await resultHistory(host,'SCA-103',2)
    expect(await resultHistory(guest,'SCA-103',2)).toBe(report)
  } finally { await context.close() }
})

// SCA-103 needs at least two submitted cards for partial reveal; two tasting
// contexts only allow partial SCA-104. The existing suite retains SCA-103
// full-card and larger-cohort coverage.
for(const width of [320,390]) test(`@control partial SCA-104 with two distinct lots and offline saved history at ${width}px`,async({page:host,browser,baseURL})=>{
  const {context,guest}=await openRoom(host,browser,baseURL,'SCA-104',width)
  try {
    await reachFinal(host,guest)
    await fillCard(guest,'SCA-104','6')
    await sendCard(guest)
    await expect(host.getByText('Финальные карточки: 1 из 2')).toBeVisible()
    await expect(reveal(host)).toBeDisabled()
    await assertHidden(host,guest)
    const partial=host.getByRole('button',{name:'Завершить без оставшихся оценок'})
    host.once('dialog',dialog=>dialog.dismiss())
    await partial.click()
    await assertHidden(host,guest)
    host.once('dialog',dialog=>dialog.accept())
    await partial.click()
    const report=await resultHistory(host,'SCA-104',1)
    expect(report).toContain('Неотправленные карточки не учитываются.')
    expect(await resultHistory(guest,'SCA-104',1)).toBe(report)
  } finally { await context.close() }
})

test('@review-gap quality final navigation focuses the missing cup confirmation or defect type',async({page:host,browser,baseURL})=>{
  const {context,guest}=await openRoom(host,browser,baseURL,'SCA-104',320)
  try {
    await reachFinal(host,guest)
    await fillCard(guest,'SCA-104','5')
    await chooseLot(guest,1).click()
    const confirm=ballot(guest).getByRole('checkbox',{name:'Я проверил все пять чашек'})
    await confirm.uncheck()
    await chooseLot(guest,0).click()
    await guest.getByRole('button',{name:/Руанда.*Проверка пяти чашек/}).click()
    await expect(confirm).toBeFocused()
    await confirm.check()
    await ballot(guest).getByRole('checkbox',{name:'Неоднородная',exact:true}).check()
    await ballot(guest).getByRole('checkbox',{name:'С дефектом',exact:true}).check()
    await chooseLot(guest,0).click()
    await guest.getByRole('button',{name:/Руанда.*Тип дефекта/}).click()
    const defect=ballot(guest).getByRole('combobox',{name:'Тип дефекта для пробы'})
    await expect(defect).toBeFocused()
    await defect.selectOption('potato')
    await confirm.check()
    await expect(submit(guest)).toBeEnabled()
    await sendCard(guest)
    await expect(reveal(host)).toBeDisabled()
    await assertHidden(host,guest)
  } finally { await context.close() }
})

test('@invite-pending invitation cannot leave while room creation is in flight',async({page})=>{
  await page.setViewportSize({width:320,height:740})
  let started!:()=>void, release!:()=>void
  const pending=new Promise<void>(resolve=>{started=resolve})
  const gate=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/cupping-room?**',async route=>{
    const url=new URL(route.request().url())
    if(route.request().method()==='POST'&&url.searchParams.get('path')==='/rooms'){
      started()
      await gate
    }
    return route.continue()
  })
  try {
    await page.goto('/#/cupping')
    const entry=page.getByRole('region',{name:'Начать каппинг'})
    await entry.getByRole('radio',{name:/SCA-104/}).check()
    await entry.getByRole('button',{name:'Настроить комнату',exact:true}).click()
    await entry.getByRole('textbox',{name:'Лот 1',exact:true}).fill('Кения')
    await entry.getByRole('textbox',{name:'Лот 2',exact:true}).fill('Руанда')
    await entry.locator('.cp-invite > summary').click()
    const invitation=entry.getByLabel('Ссылка на комнату',{exact:true})
    await invitation.fill(new URL('/#/cupping-room/'+'a'.repeat(32),page.url()).href)
    if (await entry.getByRole('checkbox',{name:'Я тоже оцениваю кофе'}).isChecked()) await entry.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Ведущий тест')
    await entry.getByRole('button',{name:'Создать комнату'}).click()
    await pending
    await expect(invitation).toBeDisabled()
    await expect(entry.getByRole('button',{name:'Войти по приглашению'})).toBeDisabled()
    await expect(page).toHaveURL(/#\/cupping$/)
  } finally { release() }
  await expect(page).toHaveURL(/#\/cupping-room\/[a-f0-9]{32}$/)
})


test('@recent-invite an unjoined invite remains a recent room, not a claimed unfinished seat',async({page:host,browser,baseURL})=>{
  const {context,guest}=await openRoom(host,browser,baseURL,'SCA-103',320,false,false)
  try {
    await guest.getByRole('button',{name:'← Каппинг'}).click()
    const recent=guest.getByRole('region',{name:'Недавние комнаты на этом устройстве'})
    await expect(recent).toBeVisible()
    await expect(guest.getByRole('region',{name:'Незавершённые комнаты'})).toHaveCount(0)
    await recent.getByRole('button',{name:'Открыть комнату'}).click()
    await expect(guest.getByRole('button',{name:'Войти участником'})).toBeVisible()
    await expect(host.getByText('Дегустаторы: 1 из 2')).toBeVisible()
  } finally { await context.close() }
})
