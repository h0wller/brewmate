import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import { readInvite } from './readInvite'

function sql(query:string) {
  const db = process.env.BM_HOST_TEST_DB
  if (!db || !/^[a-f0-9]{64}$/.test(db)) throw new Error('Run qa/room-cva/test-host.sh')
  return execFileSync('docker',['exec',db,'psql','-U','postgres','-v','ON_ERROR_STOP=1','-Atc',query],{encoding:'utf8'}).trim()
}

test.beforeEach(() => {
  sql(`TRUNCATE bm_cupping_v1.rooms, bm_cupping_v1.organizers;
    UPDATE bm_cupping_v1.hosts SET revoked_at=null, expires_at=now()+interval '1 hour';
    INSERT INTO bm_cupping_v1.organizers VALUES
      (encode(sha256(convert_to(repeat('cd',32),'UTF8')),'hex'),now()+interval '1 hour');`)
})

const button = (page:Page,name:string) => page.getByRole('button',{name,exact:true})
async function setup(page:Page, format:number, mode='Настроить комнату') {
  await page.goto('/#/cupping')
  await page.getByRole('radio',{name:new RegExp('SCA-'+format)}).check()
  await button(page,mode).click()
  await page.getByLabel('Число дегустаторов').fill('3')
  await page.getByLabel('Лот 1',{exact:true}).fill('Кения')
  await page.getByLabel('Лот 2',{exact:true}).fill('Руанда')
  await page.getByLabel('Я тоже оцениваю кофе').uncheck()
}

async function login(page:Page,name:string,password='local-qa-only') {
  await page.getByLabel('Почта ведущего').fill(name+'@example.test')
  await page.getByLabel('Пароль',{exact:true}).fill(password)
  await button(page,'Войти').click()
}

test('cancel, denial, invalid session, both formats, guest QR and revocation',async ({page,browser}) => {
  expect(process.env.BM_QA_JSQR).toBeTruthy()
  await setup(page,103)
  const preserved = async (format=103) => {
    await expect(page.getByRole('radio',{name:new RegExp('SCA-'+format)})).toBeChecked()
    await expect(page.getByLabel('Число дегустаторов')).toHaveValue('3')
    await expect(page.getByLabel('Лот 1',{exact:true})).toHaveValue('Кения')
    await expect(page.getByLabel('Лот 2',{exact:true})).toHaveValue('Руанда')
    await expect(page.getByLabel('Я тоже оцениваю кофе')).not.toBeChecked()
  }
  const open = button(page,'Войти как ведущий')
  const create = button(page,'Создать комнату')
  const denied = page.getByText(/нет действующего права/)
  await open.click()
  await button(page,'Отмена').click()
  await preserved()
  await open.click()
  await login(page,'host','wrong')
  await expect(page.getByText(/Не удалось войти/)).toBeVisible()
  await preserved()
  await login(page,'denied')
  await create.click()
  await expect(denied).toBeVisible()
  await preserved()
  await button(page,'Выйти').click()
  await open.click()
  await login(page,'host')
  await page.route('**/api/cupping-room?path=%2Frooms',route =>
    route.continue({headers:{...route.request().headers(),authorization:'Bearer expired'}}),{times:1})
  await create.click()
  await expect(page.getByText(/Сессия истекла/)).toBeVisible()
  await preserved()
  expect(sql('SELECT count(*) FROM bm_cupping_v1.rooms')).toBe('0')
  await login(page,'host')
  await create.click()
  const invitation = await readInvite(page)
  const guest = await browser.newPage()
  try {
    await guest.goto(invitation)
    await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
    await button(guest,'Войти участником').click()
    await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    await expect(page.getByText('Дегустаторы: 1 из 3')).toBeVisible()
  } finally { await guest.close() }
  await page.reload()
  await setup(page,104)
  await create.click()
  expect(await readInvite(page)).not.toBe(invitation)
  expect(sql("SELECT state#>>'{workflow,setup,method}' FROM bm_cupping_v1.rooms ORDER BY 1")).toBe('sca-103-2024\nsca-104-2024')
  await setup(page,104)
  sql("UPDATE bm_cupping_v1.hosts SET revoked_at=now() WHERE user_id=(SELECT id FROM auth.users WHERE email='host@example.test')")
  await create.click()
  await expect(denied).toBeVisible()
  await preserved(104)
  await expect(page.getByText('Вход выполнен · host@example.test')).toBeVisible()
  expect(sql('SELECT count(*) FROM bm_cupping_v1.rooms')).toBe('2')
})

test('solo and single-use organizer code without login', async ({page}) => {
  await page.goto('/#/cupping')
  await page.getByRole('radio',{name:/SCA-104/}).check()
  await button(page,'Самостоятельно').click()
  await expect(page.getByRole('combobox',{name:/^Качество:/})).toHaveCount(8)
  await setup(page,104)
  await button(page,'Использовать одноразовый код').click()
  await page.getByLabel('Одноразовый код ведущего').fill('cd'.repeat(32))
  await button(page,'Создать комнату').click()
  await readInvite(page)
  expect(sql('SELECT count(*) FROM bm_cupping_v1.organizers')).toBe('0')
})

test('@code-only rollback accepts the administrator code with host login disabled',async ({page}) => {
  sql('TRUNCATE bm_cupping_v1.organizers')
  const [code] = sql(readFileSync('experiments/cupping-room/issue-organizer-code.sql','utf8')).split('|')
  await setup(page,104,'Настроить комнату')
  await expect(button(page,'Войти как ведущий')).toHaveCount(0)
  await page.getByLabel('Одноразовый код ведущего').fill(code)
  await button(page,'Создать комнату').click()
  await readInvite(page)
  expect(sql('SELECT count(*) FROM bm_cupping_v1.organizers')).toBe('0')
})

test('expired grant, forged RPC and concurrent creates respect the shared cap',async ({request,baseURL}) => {
  const session = await request.post('/auth/v1/token?grant_type=password',{
    data:{email:'host@example.test',password:'local-qa-only'},
  })
  expect(session.ok()).toBe(true)
  const {access_token,user} = await session.json()
  const forged = await request.post('http://127.0.0.1:54992/rpc/bm_cupping_v1_create',{
    data:{p_id:'1'.repeat(32),p_state:{},p_grant_digest:'host:'+user.id,p_token:'0'.repeat(64)},
  })
  expect([401,403]).toContain(forged.status())
  const create = async (code=false) => (await request.post('/api/cupping-room?path=%2Frooms',{
    headers:{origin:baseURL!,...code ? {'x-cupping-organizer':'cd'.repeat(32)} : {authorization:'Bearer '+access_token}},
    data:{method:'sca-104-2024',lots:['Кения'],target:2},
  })).status()
  sql("UPDATE bm_cupping_v1.hosts SET expires_at=now()-interval '1 minute'")
  expect(await create()).toBe(403)
  sql("UPDATE bm_cupping_v1.hosts SET expires_at=now()+interval '1 hour'")
  const statuses = await Promise.all(Array.from({length:8},() => create()))
  expect(statuses.filter(status => status === 201)).toHaveLength(6)
  expect(await create(true)).toBe(503)
  expect(sql('SELECT count(*) FROM bm_cupping_v1.organizers')).toBe('1')
  sql('DELETE FROM bm_cupping_v1.rooms WHERE id IN (SELECT id FROM bm_cupping_v1.rooms LIMIT 2)')
  expect(await create(true)).toBe(201)
  expect(await create(true)).toBe(503)
})

test('expired session with revoked refresh token keeps the open roster',async ({page}) => {
  await setup(page,104)
  await button(page,'Войти как ведущий').click()
  await login(page,'host')
  await expect(button(page,'Создать комнату')).toBeEnabled()
  sql("UPDATE auth.refresh_tokens SET revoked=true WHERE user_id=(SELECT id::text FROM auth.users WHERE email='host@example.test')")
  await page.evaluate(() => {
    const key = 'bm-room-host:' + location.origin
    const session = JSON.parse(localStorage.getItem(key)!)
    session.expires_at = Math.floor(Date.now()/1000)-60
    localStorage.setItem(key,JSON.stringify(session))
  })
  const refresh = page.waitForResponse(response => response.url().includes('grant_type=refresh_token'))
  await button(page,'Создать комнату').click()
  expect((await refresh).status()).toBe(400)
  await expect(page.getByText(/Сессия истекла/)).toBeVisible()
  await login(page,'host')
  await button(page,'Создать комнату').click()
  await readInvite(page)
  expect(sql(`SELECT state#>>'{workflow,setup,method}',state#>>'{workflow,setup,target}',
    state#>>'{workflow,setup,lots}',state->>'hostTastesAtCreation' FROM bm_cupping_v1.rooms`))
    .toBe('sca-104-2024|3|["Кения", "Руанда"]|false')
})

test('revoked organizer cannot create again but can finish existing room with two account-free guests', async ({page:host,browser}) => {
  // This scenario runs against the real deployment protocol: the crust rests for 180 seconds.
  test.setTimeout(300_000)
  await setup(host,104)
  await host.getByLabel('Число дегустаторов').fill('2')
  await button(host,'Войти как ведущий').click()
  await login(host,'host')
  await button(host,'Создать комнату').click()
  const invite = await readInvite(host)
  const roomUrl = host.url()
  const guestContexts = await Promise.all([browser.newContext(),browser.newContext()])
  try {
    const guests = await Promise.all(guestContexts.map(c => c.newPage()))
    for (const guest of guests) {
      await guest.goto(invite)
      await guest.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Гость тест')
      await button(guest,'Войти участником').click()
      await expect(guest.getByText('Вы в комнате. Ожидаем ведущего.')).toBeVisible()
    }
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    sql("UPDATE bm_cupping_v1.hosts SET revoked_at=now() WHERE user_id=(SELECT id FROM auth.users WHERE email='host@example.test')")
    await setup(host,104)
    await button(host,'Создать комнату').click()
    await expect(host.getByText(/нет действующего права/)).toBeVisible()
    expect(sql('SELECT count(*) FROM bm_cupping_v1.rooms')).toBe('1')
    await button(host,'Вернуться в мою комнату').click()
    await expect(host).toHaveURL(roomUrl)
    await expect(host.getByText('Дегустаторы: 2 из 2')).toBeVisible()
    await button(host,'Начать каппинг').click()
    const next = button(host,'Подтвердить следующий этап')
    await next.click() // Pouring: the server requires the full SCA-102 rest interval.
    await expect(host.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    await expect(next).toBeDisabled()
    const prompt = host.getByRole('dialog',{name:'Разрушить корку?'})
    await expect(prompt).toBeVisible({timeout:200_000})
    for (const guest of guests) {
      await expect(guest.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
      await expect(guest.getByRole('region',{name:'Ваши оценки'})).toBeVisible()
      await guest.getByRole('combobox',{name:'Качество: Аромат напитка',exact:true}).selectOption('7')
      await expect(guest.getByRole('dialog',{name:'Разрушить корку?'})).toHaveCount(0)
    }
    await button(host,'Подождать').click()
    await expect(host.getByRole('heading',{name:'Заливка и аромат настоя'})).toBeVisible()
    await next.click()
    await button(host,'Разрушить корку').click()
    await expect(guests[0].getByRole('heading',{name:'Разрушение корки и снятие остатков'})).toBeVisible()
    await expect(guests[0].getByRole('combobox',{name:'Качество: Аромат напитка',exact:true})).toHaveValue('7')
    for(let i=0;i<2;i++) await next.click()
    for (const pass of ['Дегустация · первый проход','Дегустация · второй проход']) {
      await expect(host.getByRole('heading',{name:pass})).toBeVisible()
      await expect(next).toBeDisabled()
      for (const guest of guests) {
        await expect(guest.getByRole('heading',{name:pass})).toBeVisible()
        await button(guest,'Готов к следующему проходу').click()
      }
      await expect(host.getByText('Готовы к следующему проходу: 2 из 2')).toBeVisible()
      await next.click()
    }
    await expect(host.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
    for (const [index,guest] of guests.entries()) {
      await expect(guest.getByRole('heading',{name:'Дегустация · третий проход'})).toBeVisible()
      const openCard = button(guest,'Открыть мою карточку')
      if (await openCard.isVisible()) await openCard.click()
      for (const [lotIndex,lot] of ['Кения','Руанда'].entries()) {
        await button(guest,`${lotIndex+1}. ${lot}`).click()
        const scales = guest.getByRole('combobox',{name:/^Качество:/})
        await expect(scales).toHaveCount(8)
        for (const scale of await scales.all()) await scale.selectOption(index === 0 ? '5' : '7')
        await guest.getByRole('checkbox',{name:'Я проверил все пять чашек'}).check()
      }
      await button(guest,'Отправить оценки').click()
      await expect(guest.getByText('Оценки приняты. Ждём раскрытия ведущим.')).toBeVisible()
      for (const page of [host,...guests]) await expect(page.getByRole('region',{name:'Итоги сессии'})).toHaveCount(0)
    }
    await button(host,'Открыть результаты').click()
    for (const page of [host,...guests]) {
      const results=page.getByRole('region',{name:'Итоги сессии'})
      await expect(results).toBeVisible()
      for (const lot of ['Кения','Руанда']) {
        const card = results.getByRole('article').filter({has:page.getByRole('heading',{name:lot + ':',exact:true})})
        await expect(card).toBeVisible()
        const meta = card.locator('.room-result-meta')
        await expect(meta).toBeVisible()
        await expect(meta).toHaveText('карточек 2 из 2 · разброс ' + '10,5')
      }
      await button(page,'Завершить и выйти').click()
      await expect(page.getByRole('heading',{name:'История групповых каппингов'})).toBeVisible()
      await expect(button(page,'Вернуться в мою комнату')).toHaveCount(0)
      await expect(page.getByText('CVA-104 · Кения, Руанда',{exact:false})).toBeVisible()
    }
  } finally { await Promise.all(guestContexts.map(c => c.close())) }
})
