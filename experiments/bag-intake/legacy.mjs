import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const browser=await chromium.launch({executablePath:process.env.BM_CHROMIUM_PATH})
const ledger='brewmate.bag-ledger.v1', logs='brewmate.logs.v1'
const cup={id:'cup-a',title:'Проверка пачки',beanId:'lot',method:'v60',doseG:15,waterG:240,tempC:93,steps:[],durationS:120,startedAt:1000,createdAt:121000,updatedAt:121000}
const open={kind:'open',bag:'bag',bean:'lot',initialMg:250000}
const raw=JSON.stringify([open,{kind:'confirm',bag:'bag',revision:0,actualMg:14000,cup:{id:cup.id,beanId:'lot',createdAt:121000,startedAt:1000}}])
const prefix=JSON.stringify([open])
const app='brewmate-measurements-backup'
const base={app:'brewmate',version:1,logs:[],recipes:[],deleted:{}}
const versions=[{app,version:1,data:base},...JSON.parse(readFileSync(process.argv[2],'utf8'))]
const failures=[]
async function run(original,kind,width=320){
  const page=await browser.newPage({viewport:{width,height:740}})
  try{
    const partial=kind==='partial'
    const before=partial?prefix:raw
    const local=kind==='broken'?{...cup,beanId:'wrong'}:cup
    const incoming={...cup,updatedAt:150000,...(kind==='bean'?{beanId:'other'}:kind==='time'?{createdAt:122000}:{} )}
    const input=structuredClone(original)
    if(kind==='delete'){input.data.deleted[cup.id]=160000;input.data.logs.push({...cup,id:'kept'})}
    else input.data.logs.push(incoming)
    const file=partial?{app,version:4,wire:JSON.stringify(input),ledger:raw}:input
    await page.addInitScript(({ledger,logs,before,local,partial})=>{
      localStorage.setItem(ledger,before)
      localStorage.setItem(logs,JSON.stringify(partial?[]:[local]))
    },{ledger,logs,before,local,partial})
    await page.goto('http://127.0.0.1:5197/#/settings')
    const region=page.getByRole('region',{name:'Резервная копия'})
    await region.waitFor()
    await page.evaluate(({ledger,partial})=>{
      window.audit=[]
      for(const method of ['setItem','removeItem','clear']){
        const fn=Storage.prototype[method]
        Storage.prototype[method]=function(...args){
          if(this===localStorage){
            window.audit.push(args[0])
            if(partial&&args[0]===ledger)throw Error('quota')
          }
          return fn.apply(this,args)
        }
      }
    },{ledger,partial})
    const snapshot=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
    const prior=await snapshot()
    await region.locator('input[type=file]').setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file))})
    const status=region.getByRole('status').filter({hasText:/✅|❌/})
    await status.waitFor()
    const message=await status.innerText(),after=await snapshot(),audit=await page.evaluate(()=>window.audit)
    const saved=JSON.parse(after[logs]).find(c=>c.id===cup.id)
    let visible=false
    if(partial){
      await page.evaluate(()=>{location.hash='/journal/cup-a'})
      visible=await page.getByText(cup.title,{exact:false}).first().waitFor({timeout:2500}).then(()=>true,()=>false)
    }
    console.log(width,input.version,kind,message.slice(0,68),audit.length,saved?.beanId,visible)
    assert.equal(after[ledger],before)
    if(partial){
      assert(saved&&visible&&audit.includes(ledger))
      assert.match(message,/❌.*журнал.*пачек/i)
    }else if(kind==='ok'||kind==='delete'){
      assert.match(message,/✅/)
      assert.equal(saved?.updatedAt,kind==='delete'?undefined:150000)
    }else{
      assert.match(message,/❌/)
      assert.deepEqual(audit,[])
      assert.deepEqual(after,prior)
    }
  }catch(e){failures.push([original.version,kind,e.message.slice(0,100)])}
  finally{await page.close()}
}
try{
  for(const version of versions)for(const kind of ['bean','broken','ok','time'])await run(version,kind)
  await run(versions[0],'delete')
  await run(versions[0],'partial',390)
  assert.deepEqual(failures,[])
}finally{await browser.close()}
