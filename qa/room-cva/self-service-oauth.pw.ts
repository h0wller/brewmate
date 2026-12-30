import { createHash } from 'node:crypto'
import { expect,test,type Page } from '@playwright/test'
import { readInvite } from './readInvite'

const sessionEmail='google-host@qa.invalid'
type Provider='google'|'custom:telegram'
const providerLabel=(provider:Provider)=>provider==='google'?'Google':'Telegram'
const userId='d0000000-0000-4000-8000-000000000001'
const tgSubject='opaque-tg-qa-subject'
const fixtureUser=(provider:Provider)=>({id:userId,aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z',app_metadata:{provider},user_metadata:{},
  ...(provider==='google'?{email:sessionEmail}:{identities:[{id:tgSubject,user_id:userId,provider,identity_data:{sub:tgSubject,iss:'https://oauth.telegram.org'}}]})})
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url')
const token=(provider:Provider)=>encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:userId,...(provider==='google'?{email:sessionEmail}:{}),exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated',role:'authenticated'})+'.fixture'
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})

// Synthetic provider traffic only. The actual Supabase browser SDK creates and
// exchanges PKCE, while the actual in-app loopback lobby handles room and guest
// contracts. Real provider / GoTrue / eligibility are separate backend checks.
async function fixture(page:Page, baseURL:string, outcome:'success'|'cancel'|'interrupted'|'disabled'|'denied', provider:Provider='google') {
  let challenge=''
  let exchangeCount=0
  let creates=0
  let accessToken=''
  let telegramEnabled=provider==='custom:telegram'
  const user=fixtureUser(provider)
  // Witness keys and fixed enums only; never copy raw storage or credentials.
  await page.addInitScript(()=>{
    const write=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value) {
      if (this===sessionStorage && (key==='bm-room-host-oauth-pending' || key.startsWith('bm-room-host-oauth-pending:'))) {
        const p=JSON.parse(value)
        const records=JSON.parse(this.getItem('qa-auth-context-witness')??'[]')
        records.push({scope:key==='bm-room-host-oauth-pending'?'returning':key.slice('bm-room-host-oauth-pending:'.length),keys:Object.keys(p).sort(),method:p.method,phase:p.phase,provider:p.provider})
        write.call(this,'qa-auth-context-witness',JSON.stringify(records))
      }
      write.call(this,key,value)
    }
  })
  await page.route('**/api/cupping-room?path=%2Fstatus',route=>route.fulfill({json:{enabled:true,organizerCode:true,
    groupMethods:['sca-103-2024','sca-104-2024'],hostAuth:{url:baseURL,publishableKey:'sb_publishable_TEST_ONLY',selfServiceGoogle:true,...(telegramEnabled?{selfServiceTelegram:true}:{})}}}))
  await page.route('**/auth/v1/authorize?**',async route=>{
    const url=new URL(route.request().url());expect(url.searchParams.get('provider')).toBe(provider)
    const redirect=url.searchParams.get('redirect_to')!
    expect(redirect).toBe(baseURL+'/?bm_room_host=1')
    expect(url.searchParams.get('code_challenge_method')).toBe('s256');challenge=url.searchParams.get('code_challenge')??''
    expect(challenge.length).toBeGreaterThan(30)
    // Real loopback HTTP redirect is needed for WebKit navigation.
    if(outcome==='disabled')telegramEnabled=false
    url.searchParams.set('qa_outcome',outcome==='cancel'?'cancel':'success')
    await route.continue({url:url.href})
  })
  await page.route('**/auth/v1/token?grant_type=pkce',async route=>{
    exchangeCount++
    const body=route.request().postDataJSON()
    expect(body.auth_code).toBe('synthetic-code')
    expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(challenge)
    if(outcome==='interrupted') {
      await new Promise(resolve=>setTimeout(resolve,1500))
      await route.abort().catch(()=>{})
      return
    }
    accessToken=token(provider)
    await route.fulfill({json:{access_token:accessToken,refresh_token:'synthetic-refresh',token_type:'bearer',expires_in:3600,user}})
  })
  await page.route('**/api/cupping-room?path=%2Frooms',async route=>{
    creates++
    expect(route.request().headers().authorization).toBe('Bearer '+accessToken)
    expect(route.request().headers()['x-cupping-organizer']).toBeUndefined()
    expect(route.request().postDataJSON()).toMatchObject({method:'sca-104-2024',lots:['Кения','Руанда'],target:3,hostTastes:false})
    expect(JSON.stringify(route.request().postDataJSON())).not.toContain(accessToken)
    if(outcome==='denied')await route.fulfill({status:403,json:{code:'host-not-allowed'}})
    else await route.continue()
  })
  return {exchanges:()=>exchangeCount,creates:()=>creates}
}
async function setup(page:Page,width:number) {
  await page.setViewportSize({width,height:width===320?568:844})
  await page.goto('/#/cupping')
  await page.getByRole('radio',{name:/SCA-104/}).check()
  await button(page,'Настроить комнату').click()
}
async function fillRoom(page:Page) {
  await page.getByLabel('Число дегустаторов').fill('3')
  await page.getByLabel('Лот 1',{exact:true}).fill('Кения')
  await page.getByLabel('Лот 2',{exact:true}).fill('Руанда')
  await page.getByLabel('Я тоже оцениваю кофе').uncheck()
}
async function authContextWitness(page:Page,provider:Provider,phases:string[]) {
  const actual=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('qa-auth-context-witness')??'[]'))
  expect(actual).toEqual(phases.map(phase=>({scope:phase==='outbound'?new URL(page.url()).origin:'returning',keys:['method','phase','provider','startedAt'],method:'sca-104-2024',phase,provider})))
}
async function usePilotCode(page:Page) {
  const pilot=page.getByText('Допуск пилота',{exact:true})
  if(!await button(page,'Использовать одноразовый код').isVisible()){
    await expect(pilot).toBeVisible()
    await pilot.click()
  }
  await button(page,'Использовать одноразовый код').click()
}
async function authFirst(page:Page) {
  await expect(page.getByRole('radio',{name:/SCA-104/})).toBeChecked()
  await expect(page.getByLabel('Число дегустаторов')).toHaveCount(0)
  await expect(page.getByLabel('Лот 1',{exact:true})).toHaveCount(0)
  await expect(page.getByLabel('Имя или псевдоним',{exact:false})).toHaveCount(0)
  await expect(button(page,'Создать комнату')).toHaveCount(0)
}
async function preserved(page:Page) {
  await expect(page.getByRole('radio',{name:/SCA-104/})).toBeChecked()
  await expect(page.getByLabel('Число дегустаторов')).toHaveValue('3')
  await expect(page.getByLabel('Лот 1',{exact:true})).toHaveValue('Кения')
  await expect(page.getByLabel('Лот 2',{exact:true})).toHaveValue('Руанда')
  await expect(page.getByLabel('Я тоже оцениваю кофе')).not.toBeChecked()
}
for(const provider of ['google','custom:telegram'] as const) for(const width of [320,390]) {
  const label=providerLabel(provider)
  const entry='Войти через '+label
  const account=provider==='google'?sessionEmail:'Telegram'
  test(`${label} PKCE returns to host room setup and guest QR without sharing account ${width}`,async({page,browser,baseURL},info)=>{
    expect(process.env.BM_QA_JSQR,'Pin the QR decoder; link-only fallback is not sufficient').toBeTruthy()
    const witness=await fixture(page,baseURL!,'success',provider)
    await setup(page,width)
    await authFirst(page)
    await button(page,entry).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-entry.png')})
    await button(page,entry).click()
    await expect(page.getByText('Вход выполнен · '+account)).toBeVisible()
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await expect(page.getByLabel('Число дегустаторов')).toHaveValue('2')
    await expect(page.getByLabel('Лот 1',{exact:true})).toHaveValue('')
    expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(0)
    await authContextWitness(page,provider,['outbound','returning'])
    // Already signed-in host opens the form after reload without another OAuth request.
    await page.reload()
    await setup(page,width)
    await expect(page.getByText('Вход выполнен · '+account)).toBeVisible()
    await expect(button(page,entry)).toHaveCount(0)
    expect(witness.exchanges()).toBe(1)
    await fillRoom(page)
    await preserved(page)
    await button(page,'Создать комнату').scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-return.png')})
    await button(page,'Создать комнату').click()
    const invite=await readInvite(page)
    expect(witness.creates()).toBe(1)
    expect(invite).toMatch(/#\/cupping-room\/[a-f0-9]{32}$/)
    const guest=await browser.newPage({viewport:{width,height:width===320?568:844}})
    try {
      await guest.goto(invite)
      await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
      await button(guest,'Войти участником').click()
      await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
      await expect(guest.getByText(account,{exact:true})).toHaveCount(0)
      await guest.screenshot({path:info.outputPath('guest-qr.png')})
    } finally {await guest.close()}
  })
  test(`${label} cancel restores method, leaves room inputs absent and allows retry ${width}`,async({page,baseURL},info)=>{
    const witness=await fixture(page,baseURL!,'cancel',provider)
    await setup(page,width)
    await button(page,entry).click()
    await expect(page.getByText(new RegExp('Вход через '+label+' не завершён'))).toBeVisible()
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await authFirst(page)
    await expect(button(page,entry)).toBeEnabled()
    expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
    await authContextWitness(page,provider,['outbound'])
    await button(page,entry).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-cancel.png')})
  })
  test(`${label} reload during exchange does not replay code ${width}`,async({page,baseURL},info)=>{
    const witness=await fixture(page,baseURL!,'interrupted',provider)
    await setup(page,width)
    await button(page,entry).click()
    await expect.poll(witness.exchanges).toBe(1)
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await page.reload()
    await expect(page.getByText(new RegExp('Вход через '+label+' не завершён'))).toBeVisible()
    await authFirst(page)
    await expect(button(page,entry)).toBeEnabled()
    expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(0)
    await authContextWitness(page,provider,['outbound','returning'])
    await button(page,entry).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-reload.png')})
  })
}


for(const width of [320,390]) test(`Telegram flag OFF mid-return preserves the method without exchanging the code ${width}`,async({page,baseURL},info)=>{
  const witness=await fixture(page,baseURL!,'disabled','custom:telegram')
  await setup(page,width)
  await button(page,'Войти через Telegram').click()
  await expect(page.getByText('Выбранный способ входа сейчас недоступен.',{exact:true})).toBeVisible()
  await expect(page).toHaveURL(baseURL+'/#/cupping')
  await authFirst(page)
  await expect(button(page,'Войти через Google')).toBeEnabled()
  await expect(button(page,'Войти через Telegram')).toHaveCount(0)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  await page.screenshot({path:info.outputPath('telegram-disabled.png')})
})

test('Google-only entitlement refusal does not offer a disabled Telegram provider',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'denied','google')
  await setup(page,320)
  await expect(button(page,'Войти через Telegram')).toHaveCount(0)
  await button(page,'Войти через Google').click()
  await expect(page.getByText('Вход выполнен · '+sessionEmail)).toBeVisible()
  await fillRoom(page)
  await button(page,'Создать комнату').click()
  await expect(page.getByText('У аккаунта нет действующего права создавать комнаты. Войдите через Google либо используйте допуск пилота.',{exact:true})).toBeVisible()
  await preserved(page)
  expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(1)
})

for(const width of [320,390]) test(`ordinary Google entry keeps legacy pilot access separate at ${width}px`,async({page,baseURL},info)=>{
  const witness=await fixture(page,baseURL!,'cancel')
  await setup(page,width)
  await authFirst(page)
  await expect(button(page,'Войти через Google')).toBeVisible()
  await expect(page.getByLabel('Почта ведущего')).toHaveCount(0)
  await expect(button(page,'Войти как ведущий')).toHaveCount(0)
  await expect(button(page,'Использовать одноразовый код')).toBeHidden()
  const pilot=page.getByText('Допуск пилота',{exact:true})
  await expect(pilot).toBeVisible({timeout:5000})
  await pilot.click()
  await expect(button(page,'Войти с почтой и паролем пилота')).toBeVisible()
  await expect(button(page,'Использовать одноразовый код')).toBeVisible()
  await button(page,'Войти с почтой и паролем пилота').click()
  await expect(page.getByText('Только для ранее допущенных ведущих пилота. Это не регистрация.',{exact:true})).toBeVisible()
  await expect(page.getByLabel('Почта ведущего')).toBeVisible()
  await expect(page.getByLabel('Пароль',{exact:true})).toBeVisible()
  await page.screenshot({path:info.outputPath('pilot-entry.png')})
  await button(page,'Отмена').click()
  await expect(button(page,'Войти через Google')).toBeVisible()
  await expect(page.getByLabel('Пароль',{exact:true})).toHaveCount(0)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
})

test('self-service pilot code opens setup without OAuth and preserves local draft when switching back',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'cancel')
  await setup(page,320)
  await authFirst(page)
  await usePilotCode(page)
  await fillRoom(page)
  await expect(page.getByLabel('Одноразовый код ведущего')).toBeVisible()
  await button(page,'Использовать аккаунт').click()
  await authFirst(page)
  await button(page,'Войти через Google').click()
  await expect(button(page,'Продолжить вход и заполнить заново')).toBeVisible()
  await button(page,'Оставить черновик').click()
  await usePilotCode(page)
  await preserved(page)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key==='bm-room-host-oauth-pending'||key.startsWith('bm-room-host-oauth-pending:')))).toEqual([])
})

test('expired OAuth context cannot exchange; room creation still requires sign-in', async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'success')
  await page.goto('/#/cupping')
  await page.evaluate(project=>sessionStorage.setItem('bm-room-host-oauth-pending:'+project,JSON.stringify({provider:'google',method:'sca-104-2024',startedAt:Date.now()-16*60_000,phase:'outbound'})),baseURL!)
  await page.goto('/?bm_room_host=1&code=synthetic-code')
  await expect(page.getByText(/Вход не завершён/)).toBeVisible()
  await expect(page).toHaveURL(baseURL+'/#/cupping')
  await expect(page.getByLabel('Лот 1',{exact:true})).toHaveCount(0)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key==='bm-room-host-oauth-pending'||key.startsWith('bm-room-host-oauth-pending:')))).toEqual([])
})

test('existing valid legacy pending draft recovered in memory with explicit retry warning',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'cancel')
  await page.goto('/#/cupping')
  await page.evaluate(project=>sessionStorage.setItem('bm-room-host-oauth-pending',JSON.stringify({
    project,provider:'google',startedAt:Date.now(),phase:'outbound',
    draft:{method:'sca-104-2024',lots:['Кения','Руанда'],target:'3',hostTastes:false,participantName:''},
  })),baseURL!)
  await page.goto('/?bm_room_host=1&error=access_denied')
  await authFirst(page)
  await expect(page.getByText(/Прежний черновик восстановлен в памяти/)).toBeVisible()
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key==='bm-room-host-oauth-pending'||key.startsWith('bm-room-host-oauth-pending:')))).toEqual([])
  await page.getByText('Текущий черновик комнаты',{exact:true}).click()
  await expect(page.getByText('Лот 1: Кения',{exact:true})).toBeVisible()
  await expect(page.getByText('Лот 2: Руанда',{exact:true})).toBeVisible()
  await button(page,'Войти через Google').click()
  await button(page,'Оставить черновик').click()
  await usePilotCode(page)
  await preserved(page)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  await page.evaluate(()=>location.hash='#/journal')
  await expect(page.getByRole('radio',{name:/SCA-104/})).toHaveCount(0)
  await page.evaluate(()=>location.hash='#/cupping')
  await expect(page.getByRole('radio',{name:/SCA-104/})).not.toBeChecked()
  await expect(page.getByText('Текущий черновик комнаты',{exact:true})).toHaveCount(0)
})

test('legacy draft recovered on same-document host visit after unrelated route boot',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'cancel')
  await page.goto('/#/journal')
  await page.evaluate(project=>sessionStorage.setItem('bm-room-host-oauth-pending',JSON.stringify({
    project,provider:'google',startedAt:Date.now(),phase:'outbound',
    draft:{method:'sca-104-2024',lots:['Кения','Руанда'],target:'3',hostTastes:false,participantName:''},
  })),baseURL!)
  await page.reload()
  const marker=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('bm-room-host-oauth-pending')!))
  expect(marker).toMatchObject({method:'sca-104-2024',phase:'returning',previousDraft:true})
  expect(marker).not.toHaveProperty('draft')
  expect(marker).not.toHaveProperty('project')
  await page.evaluate(()=>location.hash='#/cupping')
  await authFirst(page)
  await expect(page.getByText(/Прежний черновик восстановлен в памяти/)).toBeVisible()
  await page.getByText('Текущий черновик комнаты',{exact:true}).click()
  await expect(page.getByText('Лот 1: Кения',{exact:true})).toBeVisible()
  await expect(page.getByText('Лот 2: Руанда',{exact:true})).toBeVisible()
  await usePilotCode(page)
  await preserved(page)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  await page.evaluate(()=>location.hash='#/journal')
  await expect(page.getByRole('radio',{name:/SCA-104/})).toHaveCount(0)
  await page.evaluate(()=>location.hash='#/cupping')
  await expect(page.getByRole('radio',{name:/SCA-104/})).not.toBeChecked()
})

test('changed blank lot count still requires explicit confirmation before OAuth',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'cancel')
  await setup(page,320)
  await usePilotCode(page)
  await page.getByLabel('Число лотов').selectOption('3')
  await expect(page.getByLabel('Лот 3',{exact:true})).toHaveValue('')
  await button(page,'Использовать аккаунт').click()
  await authFirst(page)
  await button(page,'Войти через Google').click()
  await expect(button(page,'Продолжить вход и заполнить заново')).toBeVisible()
  await button(page,'Оставить черновик').click()
  await usePilotCode(page)
  await expect(page.getByLabel('Число лотов')).toHaveValue('3')
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key==='bm-room-host-oauth-pending'||key.startsWith('bm-room-host-oauth-pending:')))).toEqual([])
})

test('scoped callback refuses a changed configured project before exchanging',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'success')
  await page.goto('/#/cupping')
  await page.evaluate(()=>sessionStorage.setItem('bm-room-host-oauth-pending:https://aaaaaaaaaaaaaaaaaaaa.supabase.co',JSON.stringify({provider:'google',method:'sca-104-2024',startedAt:Date.now(),phase:'outbound'})))
  await page.goto('/?bm_room_host=1&code=synthetic-code')
  await expect(page.getByText(/Вход через Google не завершён/)).toBeVisible()
  await authFirst(page)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key==='bm-room-host-oauth-pending'||key.startsWith('bm-room-host-oauth-pending:')))).toEqual([])
})

test('conflicting scoped callback states refuse exchange and leave no pending markers',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'success')
  await page.goto('/#/cupping')
  await page.evaluate(project=>{
    const value=JSON.stringify({provider:'google',method:'sca-104-2024',startedAt:Date.now(),phase:'outbound'})
    sessionStorage.setItem('bm-room-host-oauth-pending:'+project,value)
    sessionStorage.setItem('bm-room-host-oauth-pending:https://aaaaaaaaaaaaaaaaaaaa.supabase.co',value)
  },baseURL!)
  await page.goto('/?bm_room_host=1&code=synthetic-code')
  await expect(page.getByText(/Вход не завершён/)).toBeVisible()
  await expect(page.getByLabel('Лот 1',{exact:true})).toHaveCount(0)
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key==='bm-room-host-oauth-pending'||key.startsWith('bm-room-host-oauth-pending:')))).toEqual([])
})
