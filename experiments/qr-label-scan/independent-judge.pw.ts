import {test,expect,type Page} from '@playwright/test'
import {encodePng,renderQr} from './testImages'
const file=(name:string,text:string)=>({name,mimeType:'image/png',buffer:encodePng(renderQr(text))})
async function guard(page:Page){
  const outside:string[]=[]
  const origin=new URL(test.info().project.use.baseURL!).origin
  await page.context().route('**/*',route=>{
    if(new URL(route.request().url()).origin!==origin){outside.push(route.request().url());return route.abort()}
    return route.continue()
  })
  await page.goto('/')
  await expect(page.getByRole('heading',{name:'QR с упаковки кофе'})).toBeVisible()
  return outside
}
type Gate={started:boolean;release:()=>void;completed:boolean;closed:number}
async function holdBitmap(page:Page){
  await page.evaluate(()=>{
    const original=window.createImageBitmap
    const gate:Gate={started:false,release:()=>{},completed:false,closed:0}
    Object.assign(window,{__judgeGate:gate})
    window.createImageBitmap=(async(input:ImageBitmapSource,...args:unknown[])=>{
      const bitmap=await (original as (...input:unknown[])=>Promise<ImageBitmap>)(input,...args)
      if(input instanceof File&&input.name==='old.png'&&!gate.started){
        const close=bitmap.close.bind(bitmap)
        bitmap.close=()=>{gate.closed++;close()}
        gate.started=true
        await new Promise<void>(r=>{gate.release=r})
        gate.completed=true
      }
      return bitmap
    }) as typeof window.createImageBitmap
  })
}
const gateState=(page:Page)=>page.evaluate(()=>{
  const g=(window as unknown as {__judgeGate:Gate}).__judgeGate
  return {started:g.started,completed:g.completed,closed:g.closed}
})
async function release(page:Page){
  await page.evaluate(()=>{(window as unknown as {__judgeGate:Gate}).__judgeGate.release()})
  await expect.poll(()=>gateState(page)).toMatchObject({completed:true,closed:1})
}
test('independent stale native bitmap success cannot replace new photo or revive an invalid photo',async({page})=>{
  const outside=await guard(page)
  const input=page.locator('#photo')
  await holdBitmap(page)
  await input.setInputFiles(file('old.png','https://roaster.example/old'))
  await expect.poll(()=>gateState(page)).toMatchObject({started:true})
  await input.setInputFiles(file('new.png','https://roaster.example/new'))
  await expect(page.locator('#selected')).toContainText('https://roaster.example/new')
  await release(page)
  await expect(page.locator('#selected')).toContainText('https://roaster.example/new')
  await expect(page.locator('#selected')).not.toContainText('https://roaster.example/old')
  await page.reload()
  await holdBitmap(page)
  await input.setInputFiles(file('old.png','https://roaster.example/old'))
  await expect.poll(()=>gateState(page)).toMatchObject({started:true})
  await input.setInputFiles({name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('<svg/>')})
  await expect(page.locator('#status')).toHaveAttribute('data-kind','error')
  await release(page)
  await expect(page.locator('#status')).toHaveAttribute('data-kind','error')
  await expect(page.locator('#selected')).toBeEmpty()
  await expect(page.locator('#preview')).not.toBeVisible()
  expect(outside).toEqual([])
})
test('independent clear file while native decode pending drops stale preview and releases bitmap',async({page})=>{
  await guard(page)
  const input=page.locator('#photo')
  await holdBitmap(page)
  await input.setInputFiles(file('old.png','https://roaster.example/old'))
  await expect.poll(()=>gateState(page)).toMatchObject({started:true})
  await input.setInputFiles([])
  await expect(page.locator('#status')).toHaveAttribute('data-kind','idle')
  await release(page)
  await expect(page.locator('#status')).toHaveAttribute('data-kind','idle')
  await expect(page.locator('#preview')).not.toBeVisible()
  await expect(page.locator('#selected')).toBeEmpty()
})
test('independent injected persisted pagehide/pageshow must not leave cancelled scan loading forever',async({page})=>{
  await guard(page)
  await holdBitmap(page)
  await page.locator('#photo').setInputFiles(file('old.png','https://roaster.example/old'))
  await expect.poll(()=>gateState(page)).toMatchObject({started:true})
  await expect(page.locator('#status')).toHaveAttribute('data-kind','loading')
  // Lifecycle injection; not a claim that physical Safari actually entered BFCache.
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
  await release(page)
  await expect(page.locator('#selected')).toBeEmpty()
  await expect(page.locator('#preview')).not.toBeVisible()
  // With the only in-flight scan cancelled and bitmap freed, a permanent loading state is false.
  await expect(page.locator('#status')).toHaveAttribute('data-kind','idle',{timeout:1500})
  await expect(page.locator('#status')).toContainText('Выберите фото снова')
  expect(await page.locator('#photo').evaluate((input:HTMLInputElement)=>input.files?.length)).toBe(0)
  // Selecting the exact same file must be possible without changing the name.
  await page.locator('#photo').setInputFiles(file('old.png','https://roaster.example/old'))
  await expect(page.locator('#selected')).toContainText('https://roaster.example/old')
  // An old decode released *after* a different selection on restored page
  // must not change its result.
  await page.reload()
  await holdBitmap(page)
  await page.locator('#photo').setInputFiles(file('old.png','https://roaster.example/old'))
  await expect.poll(()=>gateState(page)).toMatchObject({started:true})
  await page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  })
  await page.locator('#photo').setInputFiles(file('restored.png','https://roaster.example/restored'))
  await expect(page.locator('#selected')).toContainText('https://roaster.example/restored')
  await release(page)
  await expect(page.locator('#selected')).toContainText('https://roaster.example/restored')
  await expect(page.locator('#selected')).not.toContainText('https://roaster.example/old')
  // A completed result is not cancelled by back-navigation lifecycle.
  await page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  })
  await expect(page.locator('#status')).toHaveAttribute('data-kind','success')
  await expect(page.locator('#selected')).toContainText('https://roaster.example/restored')
})
