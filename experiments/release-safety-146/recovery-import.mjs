// Compatibility evidence only: real download from recovery-only bootstrap,
// real file chooser/import in the unchanged legacy bundle. No migration.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const recipeKey='brewmate.recipes.v1'
const marker='qa146.protected.admission-v1'
const readRaw=(page,keys)=>page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),keys)
async function upload(page,name,buffer){
  const chooser=page.waitForEvent('filechooser')
  await page.getByRole('button',{name:/Загрузить из файла/}).click()
  await (await chooser).setFiles({name,mimeType:'application/json',buffer})
}
export async function runRecoveryImport(h){
  const {device,switchBuild,modules,logsKey,deletedKey,recordsKey,cup,recipe,ORIGIN}=h
  // Exact legacy DATA_KEYS plus new extraction key and experimental keys.
  // Never read configuration, active drafts or credential values.
  const legacyKeys=[recipeKey,'brewmate.cupping.v1','brewmate.beans.v1',logsKey,deletedKey,'brewmate.grindchecks.v1','brewmate.photo-grind-profiles.v1','brewmate.dial-in-profiles.v1','brewmate.grinder.v1',recordsKey]
  const recoveryKeys=[recipeKey,logsKey,deletedKey,recordsKey]
  const protectedKeys=recoveryKeys.map(key=>'qa146.protected.'+key)
  const allKeys=[...legacyKeys,...protectedKeys,marker]
  await switchBuild('v1')
  const old=await device('BM-Q146-LOCL-TEST')
  let current
  try{
    await old.page.goto(ORIGIN+'/#/settings')
    await old.page.getByRole('button',{name:/Загрузить из файла/}).waitFor()
    assert.deepEqual(await modules(old.page),old.modules)
    const legacy=await readRaw(old.page,legacyKeys)
    assert.equal(JSON.parse(legacy[logsKey])[0].id,cup.id)
    assert.equal(JSON.parse(legacy[recipeKey])[0].id,recipe.id)
    assert.equal(JSON.parse(legacy[deletedKey])['qa-146-retired-control'],4)
    // Nonempty divergent protected copy, explicitly synthetic and unadmitted.
    // Unknown observation bytes intentionally remain opaque in recovery output.
    await old.page.evaluate(({legacy,recipeKey,logsKey,deletedKey,recordsKey})=>{
      const protectedRecipe={...JSON.parse(legacy[recipeKey])[0],title:'QA protected only'}
      localStorage.setItem('qa146.protected.'+recipeKey,JSON.stringify([protectedRecipe]))
      localStorage.setItem('qa146.protected.'+logsKey,legacy[logsKey])
      localStorage.setItem('qa146.protected.'+deletedKey,legacy[deletedKey])
      localStorage.setItem('qa146.protected.'+recordsKey,'[{"id":"qa-opaque-recovery","version":999,"measurement":{"future":"retain exactly"}}]')
    },{legacy:Object.fromEntries(recoveryKeys.map(key=>[key,legacy[key]])),recipeKey,logsKey,deletedKey,recordsKey})
    const before=await readRaw(old.page,allKeys)
    await switchBuild('v2')
    current=await old.context.newPage()
    await current.goto(ORIGIN+'/#/settings')
    await current.getByRole('heading',{name:'Защищённое хранилище не готово',exact:true}).waitFor()
    const currentModules=await modules(current)
    assert.notDeepEqual(currentModules,old.modules)
    const downloadPromise=current.waitForEvent('download')
    await current.getByRole('button',{name:'Скачать исходные данные',exact:true}).click()
    const download=await downloadPromise
    const bytes=readFileSync(await download.path())
    const envelope=JSON.parse(bytes.toString('utf8'))
    assert.deepEqual(Object.keys(envelope).sort(),['admission','format','legacy','protected'])
    assert.equal(envelope.format,'qa146-raw-recovery-v1')
    assert.deepEqual(envelope.legacy,Object.fromEntries(recoveryKeys.map(key=>[key,before[key]])))
    assert.deepEqual(envelope.protected,Object.fromEntries(protectedKeys.map(key=>[key,before[key]])))
    assert.equal(envelope.admission,before[marker])
    assert.deepEqual(await readRaw(old.page,allKeys),before)
    // Upload the exact generated file into the retained old document.
    await upload(old.page,download.suggestedFilename(),bytes)
    await old.page.getByText(/Импорт: в файле нет данных BrewMate/).waitFor()
    assert.equal(await old.page.getByText(/Импортировано:/).count(),0)
    assert.deepEqual(await modules(old.page),old.modules)
    assert.deepEqual(await readRaw(old.page,allKeys),before)
    console.log(JSON.stringify({phase:'legacy recovery-file refusal',oldModules:old.modules,currentModules,legacyCollections:legacyKeys.length,protectedCollections:protectedKeys.length,unchanged:true}))
    // Positive control: normal legacy export/import really works through this
    // file chooser; use a unique new synthetic recipe to prove a write.
    const ordinaryPromise=old.page.waitForEvent('download')
    await old.page.getByRole('button',{name:/Скачать копию/}).click()
    const ordinary=JSON.parse(readFileSync(await (await ordinaryPromise).path(),'utf8'))
    assert.equal(ordinary.app,'brewmate')
    assert.equal(ordinary.version,1)
    assert.ok(ordinary.recipes.some(x=>x.id===recipe.id))
    const positive={...recipe,id:'qa-import-positive',title:'QA import positive',createdAt:100,updatedAt:101}
    await upload(old.page,'ordinary-v1.json',Buffer.from(JSON.stringify({...ordinary,recipes:[...ordinary.recipes,positive]})))
    await old.page.getByText(/Импортировано: рецептов/).waitFor()
    let recipes=JSON.parse((await readRaw(old.page,[recipeKey]))[recipeKey])
    assert.equal(recipes.filter(x=>x.id===positive.id).length,1)
    assert.deepEqual(await readRaw(old.page,protectedKeys),Object.fromEntries(protectedKeys.map(key=>[key,before[key]])))
    console.log('PASS ordinary v1 import positive control with actual persisted new recipe')
    // Deliberate future-version sample with familiar top-level data:
    // characterize old parser, not propose this as the protected format.
    const future={...recipe,id:'qa-future-version',title:'QA unknown version',createdAt:102,updatedAt:103}
    const unknown={...ordinary,version:999,recipes:[future],futureProtectedEnvelope:{version:999,opaque:'must not be treated as restored'}}
    await upload(old.page,'future-version.json',Buffer.from(JSON.stringify(unknown)))
    await old.page.getByText(/Импортировано: рецептов/).waitFor()
    recipes=JSON.parse((await readRaw(old.page,[recipeKey]))[recipeKey])
    assert.equal(recipes.filter(x=>x.id===future.id).length,1,'legacy recognizes familiar fields despite version')
    assert.equal(recipes.filter(x=>x.id===positive.id).length,1)
    assert.deepEqual(await readRaw(old.page,protectedKeys),Object.fromEntries(protectedKeys.map(key=>[key,before[key]])))
    assert.equal((await readRaw(old.page,[marker]))[marker],before[marker])
    assert.deepEqual(await modules(old.page),old.modules)
    assert.equal(old.traffic.length,0)
    console.log('OBSERVED legacy accepted unknown version 999 with familiar recipes; version alone is NOT a refusal fence')
    console.log('PASS downgrade recovery-format characterization only; NOT restore admission, positive activation, full backup or public release')
  }finally{await current?.close();await old.context.close()}
}
