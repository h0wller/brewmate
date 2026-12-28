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
  await page.getByLabel('Число дегустаторов').fill('3')
  await page.getByLabel('Лот 1',{exact:true}).fill('Кения')
  await page.getByLabel('Лот 2',{exact:true}).fill('Руанда')
  await page.getByLabel('Я тоже оцениваю кофе').uncheck()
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
    await button(page,entry).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-entry.png')})
    await button(page,entry).click()
    await expect(page.getByText('Вход выполнен · '+account)).toBeVisible()
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await preserved(page)
    expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(0)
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
  test(`${label} cancel restores room draft and allows retry ${width}`,async({page,baseURL},info)=>{
    const witness=await fixture(page,baseURL!,'cancel',provider)
    await setup(page,width)
    await button(page,entry).click()
    await expect(page.getByText(new RegExp('Вход через '+label+' не завершён'))).toBeVisible()
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await preserved(page)
    await expect(button(page,entry)).toBeEnabled()
    await expect(button(page,'Создать комнату')).toBeDisabled()
    expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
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
    await preserved(page)
    await expect(button(page,entry)).toBeEnabled()
    expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(0)
    await button(page,entry).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-reload.png')})
  })
}


for(const width of [320,390]) test(`Telegram flag OFF mid-return preserves the draft without exchanging the code ${width}`,async({page,baseURL},info)=>{
  const witness=await fixture(page,baseURL!,'disabled','custom:telegram')
  await setup(page,width)
  await button(page,'Войти через Telegram').click()
  await expect(page.getByText('Выбранный способ входа сейчас недоступен. Настройки комнаты сохранены.',{exact:true})).toBeVisible()
  await expect(page).toHaveURL(baseURL+'/#/cupping')
  await preserved(page)
  await expect(button(page,'Войти через Google')).toBeEnabled()
  await expect(button(page,'Войти через Telegram')).toHaveCount(0)
  await expect(button(page,'Создать комнату')).toBeDisabled()
  expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
  await page.screenshot({path:info.outputPath('telegram-disabled.png')})
})

test('Google-only entitlement refusal does not offer a disabled Telegram provider',async({page,baseURL})=>{
  const witness=await fixture(page,baseURL!,'denied','google')
  await setup(page,320)
  await expect(button(page,'Войти через Telegram')).toHaveCount(0)
  await button(page,'Войти через Google').click()
  await expect(page.getByText('Вход выполнен · '+sessionEmail)).toBeVisible()
  await button(page,'Создать комнату').click()
  await expect(page.getByText('У аккаунта нет действующего права создавать комнаты. Войдите через Google либо используйте допуск пилота.',{exact:true})).toBeVisible()
  await preserved(page)
  expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(1)
})
