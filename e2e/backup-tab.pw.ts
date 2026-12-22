import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
test('backup includes a cup just committed by the deferred-update tab', async ({ context, page, request }) => {
  test.setTimeout(55_000)
  const logKey = 'brewmate.logs.v1'
  const delKey = 'brewmate.deleted.v1'
  const recipe = { id:'qa-recipe-b', title:'QA cup B', method:'v60', doseG:15, waterG:250, tempC:93, steps:[{duration:180,pourTo:250}], createdAt:2, updatedAt:2 }
  const first = { ...recipe, id:'qa-cup-a', title:'QA cup A', startedAt:1000, createdAt:2000, updatedAt:3000, durationS:120 }
  const deleted = { 'qa-unrelated-deleted':4000 }
  const track = async (p: typeof page) => {
    await p.addInitScript(() => {
      sessionStorage.setItem('qa-doc', String(1 + Number(sessionStorage.getItem('qa-doc') ?? 0)))
      navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('qa-worker-changed','yes'))
    })
  }
  await track(page)
  await page.addInitScript(({recipe,first,deleted,logKey,delKey}) => {
    if(location.hostname !== '127.0.0.1' || localStorage.getItem('qa-seeded')) return
    localStorage.setItem('qa-seeded','true')
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
    localStorage.setItem(logKey, JSON.stringify([first]))
    localStorage.setItem(delKey, JSON.stringify(deleted))
  },{recipe,first,deleted,logKey,delKey})
  const snap = (p: typeof page) => p.evaluate(([l,d])=>({logs:localStorage.getItem(l),deleted:localStorage.getItem(d),doc:sessionStorage.getItem('qa-doc')}),[logKey,delKey])
  const dismiss = async (p: typeof page) => {
    const button = p.getByRole('button',{name:'Понятно',exact:true}); if(await button.isVisible()) await button.click()
  }
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  await page.goto('/#/brew/'+recipe.id)
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true)
  await dismiss(page)
  const aBefore = await snap(page)
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.evaluate(()=>sessionStorage.removeItem('qa-worker-changed'))
  expect((await request.post('/__e2e/switch',{data:{version:'v2'}})).ok()).toBe(true)
  await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; await r.update() })
  await expect(page.getByText('Обновление ожидает завершения заваривания')).toBeVisible()
  expect(await page.evaluate(()=>sessionStorage.getItem('qa-worker-changed'))).toBe('yes')
  expect((await snap(page)).doc).toBe(aBefore.doc)
  await page.getByRole('button',{name:'Пауза',exact:true}).click()
  const b = await context.newPage()
  await track(b)
  await b.goto('/#/settings')
  await dismiss(b)
  const save = b.getByRole('button',{name:/Скачать копию$/})
  await expect(save).toBeVisible()
  const pre = await snap(b)
  expect(JSON.parse(pre.logs!)).toEqual([first])
  await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
  await expect.poll(async()=>JSON.parse((await snap(b)).logs!).length).toBe(2)
  const stored = await snap(b)
  expect(stored.doc).toBe(pre.doc)
  expect(JSON.parse(stored.deleted!)).toEqual(deleted)
  // Вкладка A сохраняет рецепт, пока настройки B открыты: копия обязана читать storage.
  const lateRecipe = { ...recipe, id:'qa-late-recipe', title:'QA late recipe', createdAt:3, updatedAt:3 }
  await page.evaluate(r => {
    const key = 'brewmate.recipes.v1'
    localStorage.setItem(key, JSON.stringify([...JSON.parse(localStorage.getItem(key) ?? '[]'), r]))
  }, lateRecipe)
  const [file] = await Promise.all([b.waitForEvent('download'),save.click()])
  const backup = JSON.parse(await readFile((await file.path())!, 'utf8'))
  await expect(b.getByText(/Резервная копия скачана/)).toBeVisible()
  expect(await snap(b)).toEqual(stored)
  expect(backup.deleted).toEqual(deleted)
  expect(backup.recipes.map((x:{id:string})=>x.id)).toContain('qa-late-recipe')
  console.log('BACKUP-SNAPSHOT',JSON.stringify({before:JSON.parse(pre.logs!).map((x:{id:string})=>x.id),stored:JSON.parse(stored.logs!).map((x:{id:string})=>x.id),downloaded:backup.logs.map((x:{id:string})=>x.id),file:file.suggestedFilename(),exportDidNotWrite:true}))
  const latest = await context.newPage()
  await latest.goto('/#/journal')
  await expect(latest.getByText(first.title,{exact:true}).first()).toBeVisible()
  await expect(latest.getByText(recipe.title,{exact:true}).first()).toBeVisible()
  expect(backup.logs.map((x:{id:string})=>x.id).sort()).toEqual(JSON.parse(stored.logs!).map((x:{id:string})=>x.id).sort())
})
