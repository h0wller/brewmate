import { createHash } from 'node:crypto'
import { expect,test,type Page } from '@playwright/test'
import { readInvite } from './readInvite'

const sessionEmail='google-host@qa.invalid'
const user={id:'d0000000-0000-4000-8000-000000000001',email:sessionEmail,aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z',app_metadata:{provider:'google'},user_metadata:{}}
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url')
const token=()=>encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:user.id,email:sessionEmail,exp:Math.floor(Date.now()/1000)+3600,aud:'authenticated',role:'authenticated'})+'.fixture'
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true})

// Synthetic provider traffic only. The actual Supabase browser SDK creates and
// exchanges PKCE, while the actual in-app loopback lobby handles room and guest
// contracts. Real provider / GoTrue / eligibility are separate backend checks.
async function fixture(page:Page, baseURL:string, outcome:'success'|'cancel'|'interrupted') {
  let challenge=''
  let exchangeCount=0
  let creates=0
  let accessToken=''
  await page.route('**/api/cupping-room?path=%2Fstatus',route=>route.fulfill({json:{enabled:true,organizerCode:true,
    groupMethods:['sca-103-2024','sca-104-2024'],hostAuth:{url:baseURL,publishableKey:'sb_publishable_TEST_ONLY',selfServiceGoogle:true}}}))
  await page.route('**/auth/v1/authorize?**',async route=>{
    const url=new URL(route.request().url());expect(url.searchParams.get('provider')).toBe('google')
    const redirect=url.searchParams.get('redirect_to')!
    expect(redirect).toBe(baseURL+'/?bm_room_host=1')
    expect(url.searchParams.get('code_challenge_method')).toBe('s256');challenge=url.searchParams.get('code_challenge')??''
    expect(challenge.length).toBeGreaterThan(30)
    // WebKit cannot synthesize 302 via route.fulfill; send the original
    // SDK-generated authorize request to the actual local HTTP fixture.
    url.searchParams.set('qa_outcome', outcome==='cancel'?'cancel':'success')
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
    accessToken=token()
    await route.fulfill({json:{access_token:accessToken,refresh_token:'synthetic-refresh',token_type:'bearer',expires_in:3600,user}})
  })
  await page.route('**/api/cupping-room?path=%2Frooms',async route=>{
    creates++
    expect(route.request().headers().authorization).toBe('Bearer '+accessToken)
    expect(route.request().headers()['x-cupping-organizer']).toBeUndefined()
    expect(route.request().postDataJSON()).toMatchObject({method:'sca-104-2024',lots:['Кения','Руанда'],target:3,hostTastes:false})
    expect(JSON.stringify(route.request().postDataJSON())).not.toContain(accessToken)
    await route.continue()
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
for(const width of [320,390]) {
  test(`Google PKCE returns to host room setup and guest QR without sharing account ${width}`,async({page,browser,baseURL},info)=>{
    expect(process.env.BM_QA_JSQR,'Pin the QR decoder; link-only fallback is not sufficient').toBeTruthy()
    const witness=await fixture(page,baseURL!,'success')
    await setup(page,width)
    await button(page,'Войти через Google').scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-entry.png')})
    await button(page,'Войти через Google').click()
    await expect(page.getByText('Вход выполнен · '+sessionEmail)).toBeVisible()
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
      await expect(guest.getByText(sessionEmail)).toHaveCount(0)
      await guest.screenshot({path:info.outputPath('guest-qr.png')})
    } finally {await guest.close()}
  })
  test(`Google cancel restores room draft and allows retry ${width}`,async({page,baseURL},info)=>{
    const witness=await fixture(page,baseURL!,'cancel')
    await setup(page,width)
    await button(page,'Войти через Google').click()
    await expect(page.getByText(/Вход через Google не завершён/)).toBeVisible()
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await preserved(page)
    await expect(button(page,'Войти через Google')).toBeEnabled()
    await expect(button(page,'Создать комнату')).toBeDisabled()
    expect(witness.exchanges()).toBe(0);expect(witness.creates()).toBe(0)
    await button(page,'Войти через Google').scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-cancel.png')})
  })
  test(`Google reload during exchange does not replay code ${width}`,async({page,baseURL},info)=>{
    const witness=await fixture(page,baseURL!,'interrupted')
    await setup(page,width)
    await button(page,'Войти через Google').click()
    await expect.poll(witness.exchanges).toBe(1)
    await expect(page).toHaveURL(baseURL+'/#/cupping')
    await page.reload()
    await expect(page.getByText(/Вход через Google не завершён/)).toBeVisible()
    await preserved(page)
    await expect(button(page,'Войти через Google')).toBeEnabled()
    expect(witness.exchanges()).toBe(1);expect(witness.creates()).toBe(0)
    await button(page,'Войти через Google').scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('google-reload.png')})
  })
}
