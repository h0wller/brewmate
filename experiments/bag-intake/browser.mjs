import {chromium,webkit} from 'playwright'
import assert from 'node:assert/strict'

const engine=process.argv.includes('--webkit')?webkit:chromium
const browser=await engine.launch({executablePath:engine===chromium?process.env.BM_CHROMIUM_PATH:undefined})
try{
 for(const width of [320,390]){
  const page=await browser.newPage({viewport:{width,height:740}})
  const cup={id:'cup-a',title:'Бурбон QA',beanId:'bean-a',method:'v60',doseG:15,waterG:240,tempC:93,steps:[],durationS:120,startedAt:1000,createdAt:121000}
  await page.addInitScript(c=>localStorage.setItem('brewmate.logs.v1',JSON.stringify([c])),cup)
  await page.goto('http://127.0.0.1:5197/#/journal/cup-a')
  await page.getByText(cup.title,{exact:false}).first().waitFor()
  console.log(width,'saved journal, consumption buttons',await page.getByRole('button',{name:'Учесть расход'}).count())
  const result=await page.evaluate(async()=>{
    const {commit,replay,recover}=await import('/experiments/bag-intake/ledger.ts')
    const open=()=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('isolated-bag-intake-test',1)
      r.onupgradeneeded=()=>r.result.createObjectStore('history')
      r.onsuccess=()=>resolve(r.result)
      r.onerror=()=>reject(r.error)
    })
    const journal=localStorage.getItem('brewmate.logs.v1')
    const [cup]=JSON.parse(journal)
    const a=await open(),b=await open()
    const raw=db=>new Promise((resolve,reject)=>{
      const r=db.transaction('history').objectStore('history').get('all')
      r.onsuccess=()=>resolve(r.result)
      r.onerror=()=>reject(r.error)
    })
    for(const bag of ['A','B'])await commit(a,{kind:'open',bag,bean:cup.beanId,initialMg:100000})
    const before=await raw(a)
    await commit(b,null)
    const skip=JSON.stringify(before)===JSON.stringify(await raw(a))
    const use={kind:'confirm',bag:'A',revision:0,cup,actualMg:13000}
    await Promise.all([commit(a,use),commit(b,use)])
    const first=await raw(a)
    const rejected=async op=>commit(b,op).then(()=>false,()=>true)
    const conflict=await rejected({...use,bag:'B'})
    const weigh={kind:'weigh',bag:'A',revision:1,measuredMg:87000}
    await commit(b,weigh)
    const stale=await rejected({...use,cup:{...cup,id:'second'},revision:1})
    await commit(a,{...use,cup:{...cup,id:'second'},revision:2,actualMg:12000})
    const history=await raw(a)
    a.close()
    b.close()
    const reopened=await open()
    await commit(reopened,use)
    const final=await raw(reopened)
    reopened.close()
    const restored=recover([],JSON.parse(JSON.stringify(final)))
    const {bags}=replay(restored)
    return {skip,conflict,stale,unchanged:journal===localStorage.getItem('brewmate.logs.v1'),
      first:first.length,events:final.length,same:JSON.stringify(history)===JSON.stringify(final),
      balances:[...bags.values()].map(x=>x.remainingMg)}
  })
  assert.deepEqual(result,{skip:true,conflict:true,stale:true,unchanged:true,first:3,events:5,same:true,balances:[75000,100000]})
  console.log(width,result)
  await page.close()
 }
}finally{await browser.close()}
