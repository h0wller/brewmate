import { expect, test, type Page } from '@playwright/test'
import type { BrewStatusTool } from '../../src/webmcp/brewStatus'

const enabledBuild = process.env.VITE_BM_WEBMCP === '1'
const nativeRequested = process.env.BM_WEBMCP_NATIVE === '1'
const timerPath = '/#/brew/webmcp-qa'
const settingsPath = '/#/settings'
const toolName = 'brewmate_timer_status'
// Chromium 158's native executeTool serializes the tool result to a JSON string.
// Later implementations may return the object directly; always validate the decoded payload.
const nativePayload = (result: unknown) => typeof result === 'string' ? JSON.parse(result) : result
const consent = (page:Page) => page.getByRole('checkbox',{name:'Разрешить чтение таймера'})
const button = (page:Page,name:string) => page.getByRole('button',{name,exact:true})

type Mock = {
  active: BrewStatusTool[]
  last?: BrewStatusTool
  count: number
  cleaned: number
}
type Native = {
  getTools(): Promise<Array<{name:string}>>
  executeTool(tool:{name:string}, input:object): Promise<unknown>
}
type QaWindow = Window & { qaMcp: Mock; qaNativeTool?: {name:string} }

async function seed(page:Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('brewmate.recipes.v1'))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
        id:'webmcp-qa',title:'Private fixture title',method:'v60',doseG:15,waterG:250,tempC:93,createdAt:1700000000000,
        steps:[{duration:30,pourTo:45,note:'private fixture note'},{duration:60,pourTo:250}],
      }]))
  })
}

async function mockApi(page:Page, mode:'normal'|'missing'|'failure' = 'normal') {
  await page.addInitScript(mode => {
    if (mode === 'missing') { Object.defineProperty(document,'modelContext',{value:undefined}); return }
    const mock:Mock = {active:[],count:0,cleaned:0}
    ;(window as QaWindow).qaMcp = mock
    Object.defineProperty(document,'modelContext',{value:{
      registerTool(tool:BrewStatusTool,{signal}:{signal:AbortSignal}) {
        mock.count++
        mock.last = tool
        if (mode === 'failure') return Promise.reject(new Error('Synthetic registration failure'))
        mock.active.push(tool)
        signal.addEventListener('abort', () => { mock.active = mock.active.filter(item=>item!==tool); mock.cleaned++ }, {once:true})
        return Promise.resolve()
      },
    }})
  },mode)
}

const activeMock = (page:Page) => page.evaluate(() => (window as QaWindow).qaMcp.active.map(item=>item.name))
const readMock = (page:Page) => page.evaluate(() => (window as QaWindow).qaMcp.active[0].execute({}))
const stored = (page:Page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)])))
const openTimer = async (page:Page) => {
  await page.goto(timerPath)
  await expect(page.getByRole('region',{name:'Таймер заваривания'})).toBeVisible()
}
const pauseTimer = async (page:Page) => {
  await expect(button(page,'Старт')).toBeEnabled()
  await page.clock.install()
  await button(page,'Старт').click()
  await page.clock.fastForward(15000)
  await button(page,'Пауза').click()
  await expect(button(page,'Продолжить')).toBeVisible()
}

test('mock API present: build OFF has no toggle or registration', async ({page}) => {
  test.skip(enabledBuild || nativeRequested,'Only OFF mock build')
  await seed(page); await mockApi(page)
  await page.goto(settingsPath)
  await expect(consent(page)).toHaveCount(0)
  await openTimer(page); await pauseTimer(page)
  expect(await activeMock(page)).toEqual([])
  expect(await page.evaluate(() => (window as QaWindow).qaMcp.count)).toBe(0)
})

test('unsupported API: ON build leaves the ordinary timer available', async ({page}) => {
  test.skip(!enabledBuild || nativeRequested,'Only ON without API')
  await seed(page); await mockApi(page,'missing')
  await page.goto(settingsPath)
  await expect(consent(page)).toHaveCount(0)
  await openTimer(page); await pauseTimer(page)
})

for (const width of [320,390]) test(`mock API: consent, readonly status, cleanup and reload at ${width}px`,async({page},info)=>{
  test.skip(!enabledBuild || nativeRequested,'Only ON mock API')
  await page.setViewportSize({width,height:width===320?568:844})
  await seed(page); await mockApi(page)
  await openTimer(page)
  expect(await activeMock(page)).toEqual([])
  await page.goto(settingsPath)
  await expect(consent(page)).not.toBeChecked()
  await consent(page).check()
  await expect(consent(page)).toBeChecked()
  await consent(page).scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('opt-in.png')})
  expect(await activeMock(page)).toEqual([])
  await openTimer(page)
  await expect.poll(()=>activeMock(page)).toEqual([toolName])
  expect(await readMock(page)).toEqual({status:'idle',elapsedSeconds:0,planRemainingSeconds:90,stepRemainingSeconds:30})
  await pauseTimer(page)
  const before = await stored(page)
  const timer = await page.getByRole('timer').innerText()
  const status = await readMock(page)
  expect(status.status).toBe('paused')
  expect(status.elapsedSeconds).toBeGreaterThan(0)
  expect(await stored(page)).toEqual(before)
  expect(await page.getByRole('timer').innerText()).toBe(timer)
  expect(await readMock(page)).toEqual(status)
  expect(await page.evaluate(() => (window as QaWindow).qaMcp.count)).toBe(1)
  await page.screenshot({path:info.outputPath('paused-readonly.png')})

  // Testing visibility and cancellation in the local mocked transport, not claiming native tab switching.
  const refused = await page.evaluate(async () => {
    const tool = (window as QaWindow).qaMcp.last!
    const cancelled = new AbortController(); cancelled.abort()
    let invalid = false, aborted = false, hidden = false
    try { await tool.execute({recipeId:'private'}) } catch(error) { invalid = error instanceof TypeError }
    try { await tool.execute({}, {signal:cancelled.signal}) } catch(error) { aborted = error instanceof DOMException && error.name==='AbortError' }
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
    try { await tool.execute({}) } catch(error) { hidden = error instanceof DOMException && error.name==='AbortError' }
    finally { Reflect.deleteProperty(document,'visibilityState') }
    return {invalid,aborted,hidden}
  })
  expect(refused).toEqual({invalid:true,aborted:true,hidden:true})
  expect(await stored(page)).toEqual(before)
  await page.goto(settingsPath)
  await expect.poll(()=>activeMock(page)).toEqual([])
  expect(await page.evaluate(async()=>{
    try { await (window as QaWindow).qaMcp.last!.execute({}); return false } catch(error) { return error instanceof DOMException && error.name==='AbortError' }
  })).toBe(true)
  await consent(page).uncheck()
  await openTimer(page)
  expect(await activeMock(page)).toEqual([])
  await page.goto(settingsPath); await consent(page).check(); await openTimer(page)
  await expect.poll(()=>activeMock(page)).toEqual([toolName])
  // Synthetic pagehide models revocation; reload separately checks fresh-document default.
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')))
  await expect.poll(()=>activeMock(page)).toEqual([])
  await page.goto(settingsPath); await expect(consent(page)).not.toBeChecked()
  await consent(page).check(); await openTimer(page)
  await expect.poll(()=>activeMock(page)).toEqual([toolName])
  await page.reload()
  await expect(button(page,'Продолжить')).toBeVisible()
  expect(await activeMock(page)).toEqual([])
  await page.goto(settingsPath)
  await expect(consent(page)).not.toBeChecked()
})

test('mock API: rejected registration revokes consent without breaking timer',async({page})=>{
  test.skip(!enabledBuild || nativeRequested,'Only ON mock API')
  await seed(page); await mockApi(page,'failure')
  await page.goto(settingsPath); await consent(page).check()
  await openTimer(page); await pauseTimer(page)
  expect(await activeMock(page)).toEqual([])
  await page.goto(settingsPath)
  await expect(consent(page)).not.toBeChecked()
  await expect(page.getByText('Не удалось подключить инструмент. Можно включить заново.')).toBeVisible()
})

test('native Chromium: actual modelContext discovery and execution, no write or stale access',async({page},info)=>{
  test.skip(!nativeRequested,'Requires native testing flags; no mocks')
  await page.setViewportSize({width:390,height:844})
  await seed(page)
  const names = async()=>page.evaluate(async()=>{
    const api=(document as Document & {modelContext?:Native}).modelContext
    if(!api?.getTools) throw new Error('Native WebMCP API unavailable')
    return (await api.getTools()).map(tool=>tool.name)
  })
  await openTimer(page)
  expect(await names()).not.toContain(toolName)
  await page.goto(settingsPath)
  if(!enabledBuild){
    await expect(consent(page)).toHaveCount(0)
    await openTimer(page)
    expect(await names()).not.toContain(toolName)
    return
  }
  await expect(consent(page)).not.toBeChecked()
  await consent(page).check()
  expect(await names()).not.toContain(toolName)
  await consent(page).scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('native-consent.png')})
  await openTimer(page)
  await expect.poll(names).toContain(toolName)
  const idle = await page.evaluate(async(name)=>{
    const api=(document as Document & {modelContext:Native}).modelContext
    const tool=(await api.getTools()).find(item=>item.name===name)!
    ;(window as QaWindow).qaNativeTool = tool
    return api.executeTool(tool,{})
  },toolName)
  expect(nativePayload(idle)).toEqual({status:'idle',elapsedSeconds:0,planRemainingSeconds:90,stepRemainingSeconds:30})
  await expect(button(page,'Старт')).toBeEnabled()
  await page.clock.install()
  await button(page,'Старт').click()
  await page.clock.fastForward(15000)
  const running=await page.evaluate(async()=>{
    const api=(document as Document & {modelContext:Native}).modelContext
    return api.executeTool((window as QaWindow).qaNativeTool!,{})
  })
  expect(nativePayload(running)).toMatchObject({status:'running',elapsedSeconds:15,planRemainingSeconds:75,stepRemainingSeconds:15})
  await button(page,'Пауза').click()
  await expect(button(page,'Продолжить')).toBeVisible()
  const before=await stored(page)
  const timer=await page.getByRole('timer').innerText()
  const result=await page.evaluate(async()=>{
    const api=(document as Document & {modelContext:Native}).modelContext
    return api.executeTool((window as QaWindow).qaNativeTool!,{})
  })
  const payload = nativePayload(result)
  const [minutes,seconds]=timer.split(':').map(Number)
  const elapsed=minutes*60+seconds
  expect(payload).toEqual({status:'paused',elapsedSeconds:elapsed,planRemainingSeconds:90-elapsed,stepRemainingSeconds:30-elapsed})
  expect(Object.keys(payload as object).sort()).toEqual(['elapsedSeconds','planRemainingSeconds','status','stepRemainingSeconds'].sort())
  expect(await page.evaluate(async()=>{
    const api=(document as Document & {modelContext:Native}).modelContext
    try { await api.executeTool((window as QaWindow).qaNativeTool!,{recipeId:'private'}); return false } catch { return true }
  })).toBe(true)
  expect(await stored(page)).toEqual(before)
  expect(await page.getByRole('timer').innerText()).toBe(timer)
  await page.screenshot({path:info.outputPath('native-paused.png')})
  await page.goto(settingsPath)
  await expect.poll(names).not.toContain(toolName)
  expect(await page.evaluate(async()=>{
    const api=(document as Document & {modelContext:Native}).modelContext
    try { await api.executeTool((window as QaWindow).qaNativeTool!,{}); return false } catch { return true }
  })).toBe(true)
  await consent(page).uncheck()
  await openTimer(page)
  expect(await names()).not.toContain(toolName)
})
