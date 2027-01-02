import {chromium,webkit} from 'playwright'
import assert from 'node:assert/strict'

const engine=process.argv.includes('--webkit')?webkit:chromium
const browser=await engine.launch({executablePath:engine===chromium?process.env.BM_CHROMIUM_PATH:undefined})
try{
 for(const width of [320,390]){
  const page=await browser.newPage({viewport:{width,height:740}})
  const cup={id:'cup-a',title:'Бурбон QA',beanId:'bean-a',method:'v60',doseG:15,waterG:240,tempC:93,steps:[],durationS:120,startedAt:1000,createdAt:121000}
  const key='brewmate.bag-ledger.v1'
  const open={kind:'open',bag:'one',bean:'bean-a',initialMg:200000}
  const prefix=JSON.stringify([open])
  const raw=JSON.stringify([open,{kind:'confirm',bag:'one',revision:0,actualMg:14000,cup:{id:cup.id,createdAt:cup.createdAt,startedAt:cup.startedAt,beanId:cup.beanId}}])
  await page.goto('http://127.0.0.1:5197/#/settings')
  const region=page.getByRole('region',{name:'Резервная копия'})
  await region.waitFor()
  const notice=page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  const records={
    'brewmate.logs.v1':[cup],
    'brewmate.recipes.v1':[{...cup,id:'recipe-a'}],
    'brewmate.deleted.v1':{gone:125000},
    'brewmate.extraction-records.v1':[{id:'m',logId:cup.id,version:1,cupAnchor:{createdAt:cup.createdAt,startedAt:cup.startedAt},measurement:{version:9,opaque:[4]}}],
  }
  await page.evaluate(({records,key,raw})=>{
    for(const [k,v] of Object.entries(records))localStorage.setItem(k,JSON.stringify(v))
    localStorage.setItem(key,raw)
  },{records,key,raw})
  const pending=page.waitForEvent('download',{timeout:8000})
  await region.getByRole('button',{name:'Скачать копию',exact:true}).click()
  const file=JSON.parse(await (await import('node:fs/promises')).readFile(await (await pending).path(),'utf8'))
  console.log(width,file.app,file.version)
  assert.equal(file.version,4)
  assert.equal(file.ledger,raw)
  async function check(input,before,after,expected,fail=false){
    await page.reload()
    await region.waitFor()
    await page.evaluate(({key,before,fail})=>{
      localStorage.setItem(key,before)
      const set=Storage.prototype.setItem
      window.audit=[]
      Storage.prototype.setItem=function(k,v){
        window.audit.push(k)
        set.call(this,k,v)
        if(fail&&k===key){fail=false;throw Error('post-write failure')}
      }
    },{key,before,fail})
    const snapshot=()=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()))
    const initial=await snapshot()
    await region.locator('input[type=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(input))})
    const status=region.getByRole('status')
    await status.filter({hasText:/✅|❌/}).waitFor({timeout:5000})
    const message=await status.innerText()
    assert.match(message,expected)
    const writes=await page.evaluate(()=>window.audit)
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),after)
    if(expected.source.includes('❌')&&!fail){
      assert.deepEqual(writes,[])
      assert.equal(await snapshot(),initial)
    }
    if(before===after&&!fail)assert(!writes.includes(key))
    if(fail)assert.equal(writes.filter(k=>k===key).length,2)
  }
  await page.evaluate(keys=>keys.forEach(k=>localStorage.removeItem(k)),Object.keys(records))
  await check(file,prefix,raw,/✅/)
  for(const [k,v] of Object.entries(records)){
    const actual=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),k)
    assert.deepEqual(actual,v)
  }
  await check(file,raw,raw,/✅/)
  await check(JSON.parse(file.wire),raw,raw,/✅/)
  await check({...file,ledger:prefix},raw,raw,/❌.*устаревшая/)
  await check({...file,ledger:raw.replace('14000','12000')},raw,raw,/❌/)
  await check({...file,ledger:raw.replace('14000','-1')},prefix,prefix,/❌/)
  const emptyWire=JSON.stringify({app:'brewmate',version:1,logs:[],recipes:[],deleted:{'cup-a':130000}})
  await check({...file,wire:emptyWire,ledger:raw.replace('121000','120999')},prefix,prefix,/❌/)
  await check(file,prefix,prefix,/❌.*история пачек/,true)
  console.log(width,'PASS prefix/repeat/legacy/stale/fork/invalid/rollback')
  await page.close()
 }
}finally{await browser.close()}
