// Actual application startup against incomplete, disposable local namespaces.
// No migration, automatic repair, or production data. Every test uses a new
// browser context seeded by the real legacy bundle, not a mock of the App.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const namespace=key=>'qa146.protected.'+key
const marker='qa146.protected.admission-v1'
const raw=async(page,keys)=>page.evaluate(keys=>Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)])),keys)

export async function runLocalAdmission(h){
  const {device,switchBuild,modules,logsKey,recordsKey,deletedKey,cup,recipe,ORIGIN}=h
  const keys=['brewmate.recipes.v1',logsKey,deletedKey,recordsKey]
  const protectedKeys=keys.map(namespace)
  const allKeys=[...keys,...protectedKeys,marker]
  const cases=[
    {name:'no-copy',copy:[]},
    {name:'partial-copy',copy:[keys[0]]},
    {name:'complete-copy-without-admission',copy:keys},
    {name:'marker-with-missing-collection',copy:keys.slice(0,3),mark:true},
    {name:'complete-copy-with-unverified-marker',copy:keys,mark:true},
  ]
  const results=[]
  for(const sample of cases){
    await switchBuild('v1')
    const old=await device('BM-Q146-LOCL-TEST')
    let current
    try{
      const original=await raw(old.page,keys)
      assert.equal(JSON.parse(original[logsKey])[0].id,cup.id)
      assert.equal(JSON.parse(original[keys[0]])[0].id,recipe.id)
      assert.equal(JSON.parse(original[deletedKey])['qa-146-retired-control'],4)
      assert.equal(original[recordsKey],null)
      await old.page.evaluate(({original,copy,recordsKey,mark,marker})=>{
        for(const key of copy){
          const value=original[key]??(key===recordsKey?'[]':null)
          if(value===null)throw Error('missing fixture input')
          const dest='qa146.protected.'+key
          if(localStorage.getItem(dest)!==null)throw Error('fixture already exists')
          localStorage.setItem(dest,value)
        }
        // Deliberately incomplete state even if an experimental marker exists.
        if(mark)localStorage.setItem(marker,'verified-fork-v1')
      },{original,copy:sample.copy,recordsKey,mark:!!sample.mark,marker})
      const before=await raw(old.page,allKeys)
      await switchBuild('v2')
      current=await old.context.newPage()
      // The brew route exposes the existing application's navigation even if
      // protected journal is empty. This avoids treating a 404 as refusal.
      await current.goto(ORIGIN+'/#/brew')
      const blocked=current.getByRole('heading',{name:'Защищённое хранилище не готово',exact:true})
      const app=current.getByRole('button',{name:'Настройки',exact:true})
      await blocked.or(app).first().waitFor()
      const currentModules=await modules(current)
      assert.notDeepEqual(currentModules,old.modules)
      const refused=await blocked.isVisible()
      const after=await raw(current,allKeys)
      assert.deepEqual(after,before,'startup must not rewrite either namespace')
      assert.deepEqual(await raw(old.page,keys),original)
      console.log(JSON.stringify({phase:'startup admission',case:sample.name,refused,legacyUnchanged:true,protectedUnchanged:true,oldModules:old.modules,currentModules}))
      results.push({case:sample.name,refused})
      if(!refused)continue // collect all actual RED outcomes before failing
      assert.equal(await app.count(),0,'no writable application while blocked')
      const downloadPromise=current.waitForEvent('download')
      await current.getByRole('button',{name:'Скачать исходные данные',exact:true}).click()
      const download=await downloadPromise
      const backup=JSON.parse(readFileSync(await download.path(),'utf8'))
      assert.deepEqual(Object.keys(backup).sort(),['admission','format','legacy','protected'])
      assert.equal(backup.format,'qa146-raw-recovery-v1')
      assert.deepEqual(backup.legacy,Object.fromEntries(keys.map(k=>[k,before[k]])))
      assert.deepEqual(backup.protected,Object.fromEntries(protectedKeys.map(k=>[k,before[k]])))
      assert.equal(backup.admission,before[marker])
      assert.deepEqual(await raw(current,allKeys),before,'export must be read only')
      await current.reload()
      await blocked.waitFor()
      assert.equal(await app.count(),0)
      assert.deepEqual(await raw(current,allKeys),before)
      await current.goto(ORIGIN+'/#/journal/'+cup.id)
      await blocked.waitFor()
      assert.equal(await current.getByRole('button',{name:'Сохранить измерение',exact:true}).count(),0)
      assert.deepEqual(await raw(current,allKeys),before)
      assert.equal(old.traffic.length,0)
      console.log('PASS admission refusal + exact raw recovery and reload: '+sample.name)
    }finally{await current?.close();await old.context.close()}
  }
  assert.deepEqual(results.filter(x=>!x.refused),[],'unadmitted or incomplete namespace must never mount the writable app')
  console.log('PASS startup refusal probe only; NOT positive activation, migration, restore admission or public release')
}
