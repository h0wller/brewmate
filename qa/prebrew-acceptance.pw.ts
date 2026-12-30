// Proposed isolated QA spec. Copy to qa/prebrew-acceptance.pw.ts after ownership clearance.
// Synthetic data, real application + real PWA server; not executed in this environment.
import { expect, test, type Page, type Locator } from '@playwright/test'
import type { BeanProfile, Recipe } from '../src/types'

import { nativePwaPort, pwaOrigin } from '../scripts/e2e/pwaPort.mjs'

const origin = pwaOrigin(nativePwaPort(process.env.BM_E2E_PORT))
const recipeKey = 'brewmate.recipes.v1'
const beanKey = 'brewmate.beans.v1'
const logKey = 'brewmate.logs.v1'
const draftPrefix = 'brewmate.active-brew.v1:'
const bean: BeanProfile = { id: 'qa-prebrew-bean', name: 'QA Rwanda — synthetic', roastDate: '2026-12-03', createdAt: 1 }
const recipe: Recipe = { id: 'qa-prebrew-v60', title: 'QA V60 working plan', method: 'v60', beanId: bean.id, beanRoastDate: bean.roastDate, doseG: 15, waterG: 250, tempC: 93, grind: { setting: '22 клика' }, steps: [{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}], createdAt: 1 }
const draftKey = draftPrefix + encodeURIComponent(recipe.id)
const recipeRoute = '/#/brew/' + encodeURIComponent(recipe.id)
const shortcut = (page: Page) => page.getByRole('button', { name: process.env.VITE_BM_RECIPE_STUDY === '1' ? 'Открыть план' : 'Открыть V60', exact: true })
const manualHeading = (page: Page) => page.getByRole('heading', { name: 'Рецепты', exact: true })
const start = (page: Page) => page.getByRole('button', { name: 'Старт', exact: true })
const bytes = (page: Page) => page.evaluate(({recipeKey,beanKey,logKey,draftPrefix}) => ({
  recipe: localStorage.getItem(recipeKey), bean: localStorage.getItem(beanKey), log: localStorage.getItem(logKey),
  drafts: Object.keys(localStorage).filter(k => k.startsWith(draftPrefix)).sort().map(k => [k,localStorage.getItem(k)]),
}), { recipeKey,beanKey,logKey,draftPrefix })
async function ready(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
}
async function tabTo(page: Page, target: Locator) {
  for (let i=0; i<35; i++) {
    if (await target.evaluate(el=>el===document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

for (const viewport of [{width:320,height:568},{width:390,height:844}]) {
  test.describe(`pre-brew ${viewport.width}px`, () => {
    test.use({ viewport, storageState: { cookies: [], origins: [{ origin, localStorage: [
      {name:recipeKey,value:JSON.stringify([recipe])}, {name:beanKey,value:JSON.stringify([bean])}, {name:logKey,value:'[]'},
    ] }] } })
    test.beforeEach(async ({request})=>{
      expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
    })
    test('linked plan → offline document reload → keyboard opens idle real timer → explicit start', async ({page,context})=>{
      await page.goto('/#/'); await ready(page)
      await expect(shortcut(page)).toBeVisible()
      const before = await bytes(page)
      expect(JSON.parse(before.recipe!)).toEqual([recipe])
      expect(before.drafts).toEqual([])
      await context.setOffline(true)
      const response = await page.reload()
      expect(response?.fromServiceWorker()).toBe(true)
      expect(await page.evaluate(()=>navigator.onLine)).toBe(false)
      const notice = page.getByRole('button',{name:'Понятно',exact:true}); if(await notice.isVisible()) await notice.click()
      const card = page.getByRole('region',{name:'Сохранённый V60'})
      await expect(card).toContainText(bean.name)
      await expect(card).toContainText(recipe.title)
      for(const value of ['15 г','250 г','93 °C','3:00','22 клика','2026-12-03']) await expect(card).toContainText(value)
      await expect(shortcut(page)).toBeInViewport({ratio:1})
      const box = await shortcut(page).boundingBox(); expect(box).not.toBeNull(); expect(box!.height).toBeGreaterThanOrEqual(48)
      const nav = await page.getByRole('navigation',{name:'Основная навигация'}).boundingBox(); expect(nav).not.toBeNull(); expect(box!.y+box!.height).toBeLessThanOrEqual(nav!.y)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
      expect(await bytes(page)).toEqual(before)
      await tabTo(page,shortcut(page)); await page.keyboard.press('Enter')
      await expect(page).toHaveURL(new RegExp('#/brew/'+recipe.id+'$'))
      await expect(page.getByRole('heading',{name:recipe.title,exact:true})).toBeFocused()
      await expect(start(page)).toBeEnabled()
      expect(await bytes(page)).toEqual(before)
      await tabTo(page,start(page)); await page.keyboard.press('Space')
      await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
      await page.getByRole('button',{name:'Пауза',exact:true}).click()
      await expect(page.getByRole('button',{name:'Продолжить',exact:true})).toBeVisible()
      const after=await bytes(page)
      expect(after.recipe).toBe(before.recipe); expect(after.bean).toBe(before.bean); expect(after.log).toBe(before.log)
      expect(after.drafts).toHaveLength(1)
      expect(after.drafts[0][0]).toBe(draftKey)
      expect(JSON.parse(after.drafts[0][1]!).status).toBe('pause')
    })
    test('manual selection stays reachable and existing exact title remains unique',async({page})=>{
      await page.goto('/#/'); await ready(page)
      const choose=page.getByRole('button',{name:'Выбрать другой рецепт',exact:true})
      await tabTo(page,choose); await page.keyboard.press('Enter'); await expect(manualHeading(page)).toBeFocused()
      const oldLocator=page.getByText(recipe.title,{exact:true}); await expect(oldLocator).toHaveCount(1)
      const before=await bytes(page)
      await oldLocator.click(); await expect(start(page)).toBeEnabled(); expect(await bytes(page)).toEqual(before)
      await page.goBack(); await expect(manualHeading(page)).toBeVisible()
      await page.goBack(); await expect(shortcut(page)).toBeVisible()
      expect(await bytes(page)).toEqual(before)
    })
    test('corrupt persisted session blocks shortcut and remains byte-identical on home',async({page})=>{
      const opaque='{bad synthetic draft'
      await page.addInitScript(({key,raw})=>{if(!sessionStorage.getItem('qa-prebrew-seeded')){localStorage.setItem(key,raw);sessionStorage.setItem('qa-prebrew-seeded','1')}},{key:draftKey,raw:opaque})
      await page.goto('/#/'); await ready(page)
      await expect(shortcut(page)).toHaveCount(0)
      await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
      await expect(manualHeading(page)).toBeVisible()
      expect((await bytes(page)).drafts).toEqual([[draftKey,opaque]])
      await page.reload(); await expect(manualHeading(page)).toBeVisible(); await expect(shortcut(page)).toHaveCount(0)
    })
    test('second tab creates real paused session: no stale shortcut navigation or overwrite',async({page,context})=>{
      await page.goto('/#/'); await ready(page); await expect(shortcut(page)).toBeVisible()
      const other=await context.newPage(); await other.goto(recipeRoute)
      await expect(start(other)).toBeEnabled(); await start(other).click()
      await other.getByRole('button',{name:'Пауза',exact:true}).click()
      await expect(other.getByRole('button',{name:'Продолжить',exact:true})).toBeVisible()
      const before=await bytes(other); expect(before.drafts).toHaveLength(1)
      expect(JSON.parse(before.drafts[0][1]!).status).toBe('pause')
      // A storage-event refresh may have hidden the shortcut; otherwise exercise its click-time recheck.
      if(await shortcut(page).isVisible()) await shortcut(page).press('Enter')
      await expect(shortcut(page)).toHaveCount(0); await expect(page).toHaveURL(/#\/$/)
      await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
      await expect(manualHeading(page)).toBeVisible()
      expect(await bytes(page)).toEqual(before)
      await page.getByText(recipe.title,{exact:true}).click()
      // Actual timer's existing cross-tab ownership remains the authority, not the shortcut guard.
      await expect(page.getByRole('alert').filter({hasText:'Этот рецепт уже открыт в другой вкладке'})).toBeVisible()
      await expect(start(page)).toHaveCount(0)
      expect(await bytes(other)).toEqual(before)
      await other.close()
    })
  })
}
