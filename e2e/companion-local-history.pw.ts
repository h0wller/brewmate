import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const note = 'SYNTHETIC_OLD_CUP_NOTE_67'
const cup = {
  id: 'synthetic-67', title: 'Synthetic previous cup', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 45, pourTo: 250 }],
  startedAt: 1700000000000, createdAt: 1700000001000, updatedAt: 1700000001000,
  durationS: 180, notes: note,
}
const provider = 'https://example.invalid'

for (const mode of ['Free', 'BYOK'] as const) {
  test(`#67 ${mode}: local extraction advice stays out of later remote history`, async ({ page, context, baseURL }) => {
    const origin = new URL(baseURL!).origin
    const requests: { path: string; history: unknown }[] = []
    const unexpected: string[] = []
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const free = url.origin === origin && url.pathname === '/api/vision'
      const byok = url.origin === provider && url.pathname === '/v1/chat/completions'
      if (free || byok) {
        const headers = {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'authorization,content-type',
        }
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
        if (request.method() !== 'POST') {
          unexpected.push(request.method() + ' ' + url.pathname)
          return route.abort()
        }
        const body = request.postDataJSON()
        requests.push({ path: url.pathname, history: free ? body.history : body.messages })
        const reply = 'Synthetic remote reply ' + requests.length
        return route.fulfill({
          headers,
          json: free ? { result: { reply } } : { choices: [{ message: { content: reply } }] },
        })
      }
      if (url.origin === origin) return route.continue()
      unexpected.push(url.origin)
      return route.abort()
    })
    await page.goto('/#/settings')
    await page.evaluate(({ cup, mode, provider }) => {
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
      if (mode === 'BYOK') localStorage.setItem('brewmate.ai.v1', JSON.stringify({
        provider: 'custom', apiKey: 'synthetic-not-a-credential', baseUrl: provider + '/v1', model: 'synthetic-model',
      }))
    }, { cup, mode, provider })
    await page.reload()
    await page.goto('/#/journal/' + cup.id)
    await expect(page.getByRole('heading', { name: cup.title, exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Открыть компаньона' }).click()
    await page.getByRole('button', { name: 'Совет по экстракции', exact: true }).click()
    const chat = page.getByRole('log', { name: 'Сообщения компаньона' })
    await expect(chat.locator('.companion-msg.assistant').filter({ hasText: note })).toBeVisible()
    await page.getByRole('button', { name: 'Лаборатория', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
    await expect(chat.getByText(/^Я вижу:/)).toHaveCount(0)
    expect(requests).toHaveLength(0)
    const input = page.getByRole('textbox', { name: 'Вопрос компаньону' })
    await input.fill('Synthetic first remote question')
    await input.press('Enter')
    await expect(chat.getByText('Synthetic remote reply 1', { exact: true })).toBeVisible()
    await input.fill('Synthetic follow-up question')
    await input.press('Enter')
    await expect(chat.getByText('Synthetic remote reply 2', { exact: true })).toBeVisible()
    await expect(chat.locator('.companion-msg.assistant').filter({ hasText: note })).toBeVisible()
    const path = mode === 'Free' ? '/api/vision' : '/v1/chat/completions'
    expect(requests.map(request => request.path)).toEqual([path, path])
    expect(unexpected).toEqual([])
    const followup = JSON.stringify(requests[1].history)
    expect(followup).toContain('Synthetic first remote question')
    expect(followup).toContain('Synthetic remote reply 1')
    for (const request of requests) expect(JSON.stringify(request.history)).not.toContain(note)
  })
}


test('#67 accessibility: named send button supports keyboard activation', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const requests: unknown[] = []
  const unexpected: string[] = []
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin && url.pathname === '/api/vision') {
      if (request.method() !== 'POST') {
        unexpected.push(request.method())
        return route.abort()
      }
      requests.push(request.postDataJSON())
      return route.fulfill({ json: { result: { reply: 'Synthetic accessible send reply' } } })
    }
    if (url.origin === origin) return route.continue()
    unexpected.push(url.origin)
    return route.abort()
  })
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'Открыть компаньона' }).click()
  await page.getByRole('textbox', { name: 'Вопрос компаньону' }).fill('Synthetic accessible send question')
  expect(requests).toHaveLength(0)
  const send = page.getByRole('button', { name: 'Отправить сообщение компаньону', exact: true })
  await expect(send).toBeVisible()
  await expect(send).toBeEnabled()
  await send.focus()
  await expect(send).toBeFocused()
  await send.press('Enter')
  await expect(page.getByRole('log', { name: 'Сообщения компаньона' }).getByText('Synthetic accessible send reply', { exact: true })).toBeVisible()
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests[0])).toContain('Synthetic accessible send question')
  expect(unexpected).toEqual([])
})

test('#67 offline: confirmed bitterness suggests coarser grind even without a rating', async ({ page, context }) => {
  await page.goto('/#/settings')
  await page.evaluate(cup => {
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([{
      ...cup, taste: 'bitter',
      provenance: { version: 1, fields: { taste: { kind: 'user_reported', capturedAtMs: cup.createdAt } } },
    }]))
  }, cup)
  await page.reload()
  await page.goto('/#/journal/' + cup.id)
  await expect(page.getByRole('heading', { name: cup.title, exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Открыть компаньона' }).click()
  await page.getByRole('button', { name: 'Совет по экстракции', exact: true }).click()
  const chat = page.getByRole('log', { name: 'Сообщения компаньона' })
  await expect(chat).toContainText('шаг крупнее')
  await expect(chat).toContainText(note)
  await expect(chat).not.toContainText('мельче')
})

for (const width of [320,390]) for (const mode of ['Free','BYOK'] as const) test(`Companion ${mode}: stale request cancelled on navigation, no duplicate, draft retained at ${width}px`, async ({page,context,baseURL}) => {
  await page.setViewportSize({width,height:780})
  const origin=new URL(baseURL!).origin
  const release: Array<()=>void> = []
  const requests: string[]=[]
  const completed: number[]=[]
  await context.route('**/*',async route=>{
    const req=route.request()
    const url=new URL(req.url())
    const free=url.origin===origin&&url.pathname==='/api/vision'
    const byok=url.origin===provider&&url.pathname==='/v1/chat/completions'
    if(free||byok){
      const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST,OPTIONS','access-control-allow-headers':'authorization,content-type','content-type':'application/json'}
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers})
      const i=requests.push(req.postData()??'')-1
      await new Promise<void>(resolve=>release[i]=resolve)
      try {
        if(i===2) await route.abort('failed')
        else await route.fulfill({headers,json:free?{result:{reply:'Remote reply '+i}}:{choices:[{message:{content:'Remote reply '+i}}]}})
      } catch { /* a superseded request can be cancelled by the browser */ }
      finally{completed.push(i)}
      return
    }
    if(url.origin===origin)return route.continue()
    return route.abort()
  })
  await page.goto('/#/settings')
  if(mode==='BYOK')await page.evaluate(provider=>localStorage.setItem('brewmate.ai.v1',JSON.stringify({provider:'custom',apiKey:'synthetic-not-a-credential',baseUrl:provider+'/v1',model:'synthetic-model'})),provider)
  await page.getByRole('button',{name:'Открыть компаньона'}).click()
  const chat=page.getByRole('log',{name:'Сообщения компаньона'})
  const input=page.getByRole('textbox',{name:'Вопрос компаньону'})
  const send=page.getByRole('button',{name:'Отправить сообщение компаньону',exact:true})
  try{
    await input.fill('First question')
    await input.press('Enter')
    await expect.poll(()=>requests.length).toBe(1)
    await input.fill('New draft')
    await input.press('Enter')
    await expect(send).toBeDisabled()
    expect(requests).toHaveLength(1)
    await page.getByRole('button',{name:'Лаборатория',exact:true}).click()
    await expect(input).toHaveValue('New draft')
    await expect(send).toBeEnabled()
    await expect(chat).toContainText('First question')
    await expect(chat).toContainText('Запрос отменён')
    await send.click()
    await expect.poll(()=>requests.length).toBe(2)
    release[1]()
    await expect(chat).toContainText('Remote reply 1')
    release[0]()
    await expect.poll(()=>completed.includes(0)).toBe(true)
    await expect(chat).not.toContainText('Remote reply 0')
    // A real transport failure must not discard a draft typed while waiting.
    await input.fill('Question that fails')
    await input.press('Enter')
    await expect.poll(()=>requests.length).toBe(3)
    await input.fill('Keep this draft')
    release[2]()
    await expect(send).toBeEnabled()
    await expect(chat).toContainText('Question that fails')
    await expect(input).toHaveValue('Keep this draft')
    expect(requests).toHaveLength(3)
  } finally{release.forEach(resolve=>resolve?.())}
})
