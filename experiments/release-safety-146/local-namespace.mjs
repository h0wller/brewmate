// Disposable same-origin test. The seed copy is an explicit test fixture,
// NOT a migration or activation protocol. The old bundle is never patched.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const namespace=key=>'qa146.protected.'+key
const recipeKey='brewmate.recipes.v1'
const raw=async(page,keys)=>page.evaluate(keys=>Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)])),keys)
export async function runLocalNamespace(h){
  const {device,switchBuild,stored,modules,until,logsKey,recordsKey,deletedKey,cup,recipe,ORIGIN}=h
  const keys=[recipeKey,logsKey,deletedKey,recordsKey],protectedKeys=keys.map(namespace)
  await switchBuild('v1')
  const old=await device('BM-Q146-LOCL-TEST')
  let current
  try{
    await old.page.goto(ORIGIN+'/#/brew')
    assert.deepEqual(await modules(old.page),old.modules)
    const oldFavorite=old.page.getByRole('button',{name:'В избранное',exact:true})
    await oldFavorite.waitFor()
    const original=await raw(old.page,keys)
    assert.equal(JSON.parse(original[logsKey])[0].id,cup.id)
    assert.equal(JSON.parse(original[recipeKey])[0].id,recipe.id)
    assert.equal(JSON.parse(original[deletedKey])['qa-146-retired-control'],4)
    assert.equal(original[recordsKey],null)
    // Seed separate keys without modifying any original byte. Nothing about
    // this fixture claims atomic capture from an active legacy profile.
    await old.page.evaluate(({original,recordsKey})=>{
      for(const [key,value] of Object.entries(original)){
        const target='qa146.protected.'+key
        if(localStorage.getItem(target)!==null)throw Error('existing protected fixture')
        if(value!==null)localStorage.setItem(target,value)
        else if(key===recordsKey)localStorage.setItem(target,'[]')
      }
    },{original,recordsKey})
    assert.deepEqual(await raw(old.page,keys),original)
    await switchBuild('v2')
    current=await old.context.newPage()
    await current.goto(ORIGIN+'/#/journal/'+cup.id)
    await current.getByRole('heading',{name:cup.title}).waitFor()
    const currentModules=await modules(current)
    assert.notDeepEqual(currentModules,old.modules)
    assert.equal(new URL(current.url()).origin,new URL(old.page.url()).origin)
    const panel=current.getByRole('region',{name:'Экстракция'})
    await panel.getByLabel('TDS 1, %',{exact:true}).fill('1,38')
    await panel.getByRole('button',{name:'Сохранить измерение',exact:true}).click()
    await panel.getByText('Измерение сохранено на устройстве.',{exact:true}).waitFor()
    const afterSave=await raw(current,protectedKeys)
    const legacyAfterSave=await raw(current,keys)
    const measurement=JSON.parse(afterSave[namespace(recordsKey)])
    const legacyMeasurement=JSON.parse(legacyAfterSave[recordsKey]??'[]')
    // Verify a real write, not a fixture-only no-op, even on RED.
    assert.equal(measurement.length+legacyMeasurement.length,1)
    const observed=measurement[0]??legacyMeasurement[0]
    assert.equal(observed.logId,cup.id)
    assert.deepEqual(observed.cupAnchor,{createdAt:cup.createdAt,startedAt:cup.startedAt})
    // Old running document still performs genuine legacy actions.
    await oldFavorite.click()
    await until('legacy favorite',async()=>(await stored(old.page,recipeKey))?.some(r=>r.id===recipe.id&&r.favorite===true))
    await old.page.goto(ORIGIN+'/#/journal/'+cup.id)
    assert.deepEqual(await modules(old.page),old.modules)
    await old.page.getByRole('button',{name:'Удалить запись'}).click()
    await until('legacy deletion',async()=>JSON.stringify(await stored(old.page,logsKey))==='[]')
    const legacyAfter=await raw(old.page,keys)
    assert.ok(JSON.parse(legacyAfter[deletedKey])[cup.id]>cup.updatedAt)
    assert.ok(JSON.parse(legacyAfter[recipeKey]).find(r=>r.id===recipe.id).favorite)
    assert.deepEqual(await raw(current,protectedKeys),afterSave)
    console.log(JSON.stringify({phase:'same-origin real old actions',oldModules:old.modules,currentModules,legacyLogs:JSON.parse(legacyAfter[logsKey]).length,legacyFavorite:true,protectedRecords:measurement.length,legacyRecords:legacyMeasurement.length}))
    assert.equal(measurement.length,1,'current measurement must live in protected namespace, not legacy keys')
    assert.deepEqual(legacyAfterSave,original,'current measurement must not write legacy data')
    assert.equal(legacyAfter[recordsKey],original[recordsKey])
    await current.reload()
    await current.getByRole('heading',{name:cup.title}).waitFor()
    assert.deepEqual(await modules(current),currentModules)
    assert.deepEqual(await raw(current,protectedKeys),afterSave)
    await current.goto(ORIGIN+'/#/settings')
    const downloaded=current.waitForEvent('download')
    await current.getByRole('button',{name:/Скачать копию/}).click()
    const download=await downloaded
    const backup=JSON.parse(readFileSync(await download.path(),'utf8'))
    assert.equal(backup.logs.find(x=>x.id===cup.id).id,cup.id)
    assert.equal(!!backup.recipes.find(x=>x.id===recipe.id).favorite,false)
    assert.deepEqual(backup.deleted,JSON.parse(afterSave[namespace(deletedKey)]))
    assert.deepEqual(backup.extractionRecords,measurement)
    assert.deepEqual(await raw(current,protectedKeys),afterSave)
    assert.deepEqual(await raw(current,keys),legacyAfter)
    assert.equal(old.traffic.length,0)
    console.log('PASS actual same-origin old favorite/delete changed legacy keys only; protected measurement/cup/marker/recipe survive reload and export')
    console.log('PASS four-collection local namespace probe only; NOT migration, full app activation, concurrent current apply, installed PWA or release acceptance')
  }finally{await current?.close();await old.context.close()}
}
