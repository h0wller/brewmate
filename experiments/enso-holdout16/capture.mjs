import { chromium } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { createBrewLogProvenance } from '../../src/brewlog/provenance.ts'

const base='dc356f2ca25865ee7c6c416cc996dc498b100bea'
const freeze='871c801fd3b537098a911b40c977eb07b7682aff'
execFileSync('sha256sum',['-c','freeze.sha256'])
execFileSync('git',['diff','--exit-code',base,'--','../../src','../../public','../../vite.config.ts','../../package-lock.json'])
const {cases,wordBudget}=JSON.parse(readFileSync('cases.json'))
const hash=s=>createHash('sha256').update(s).digest('hex')
const snapshot=p=>p.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()))
const url='http://127.0.0.1:5516/#/'
const browser=await chromium.launch({executablePath:process.env.CHROMIUM??'/usr/bin/chromium'})
const evidence={base,freeze,engine:browser.version(),study:'recipe32',width:390,rows:[]}

function fixture({method,id,input:i}){
  if(method==='espresso')return {}
  const grinder={id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const current=i.swap?{...grinder,label:'Студия',profileId:'11234567-1234-4321-8123-456789abcdef'}:grinder
  const steps=i.steps.map(([duration,pourTo,valve])=>({duration,pourTo,valve}))
  const durationS=steps.reduce((sum,s)=>sum+s.duration,0)
  const lot={id:'lot',name:'Лот',roastDate:'2025-10-01',createdAt:1759500000000}
  function cup(key,createdAt,water){
    const log={id:key,recipeId:key,title:key,method,createdAt,startedAt:createdAt-durationS*1000,durationS,steps,
      doseG:i.dose,waterG:i.mass,tempC:i.temp,grind:{grinder,setting:i.setting??undefined},
      waterPlan:i.waterPlan??undefined,waterSnapshot:water??undefined,
      ...(i.old?{beanId:lot.id,beanName:lot.name,beanRoastDate:lot.roastDate}:{})}
    log.provenance=createBrewLogProvenance(log,createdAt)
    return log
  }
  const log=cup(id,1760000000000,i.water)
  const data={'brewmate.logs.v1':[log],'brewmate.grinder.v1':{grinder:current,calibration:{}}}
  if(i.old){
    const old=cup('prior',log.createdAt-86400000,i.old.water)
    data['brewmate.beans.v1']=[lot]
    data['brewmate.logs.v1'].push(old)
    data['brewmate.trial-source.v1.'+id]=[old.id,old.createdAt]
    data['brewmate.decision.v1.'+JSON.stringify([old.id,old.createdAt])]=i.old.mark
  }
  if(i.doses||i.tds)data['brewmate.extraction-records.v1']=(i.doses??i.tds).map((value,n)=>{
    const recordedAtMs=log.createdAt+1000+n
    return {version:1,id:'reading-'+n,logId:id,cupAnchor:{startedAt:log.startedAt,createdAt:log.createdAt},
      measurement:i.doses?{version:2,actualDryDose:{grams:value,source:'user_reported',recordedAtMs}}:
        {version:1,selectedReadingIndex:0,readings:[{tdsPercent:value,recordedAtMs,instrument:'other-refractometer',source:'manual'}]}}
  })
  return data
}

for(const c of cases){
  const {id,method,input:i}=c, espresso=method==='espresso'
  const ctx=await browser.newContext({viewport:{width:390,height:844},timezoneId:'UTC',locale:'ru-RU'})
  const p=await ctx.newPage()
  p.setDefaultTimeout(12000)
  const seed=fixture(c),actions=[],issues=[]
  const row={id,actions,issues}
  try{
    await p.addInitScript(data=>{
      for(const [k,v] of Object.entries(data))localStorage.setItem(k,JSON.stringify(v))
    },seed)
    row.route=espresso?'lab/espresso':'journal/'+id
    await p.goto(url+row.route,{timeout:40000})
    const root=espresso?p:p.getByRole('region',{name:'Быстрая оценка'})
    const btn=name=>root.getByRole('button',{name,exact:true})
    await (espresso?btn('Разобрать чашку'):root).waitFor({timeout:30000})
    assert.equal(await p.locator('html').getAttribute('data-recipe-study'),evidence.study)
    const consent=p.getByRole('button',{name:'Понятно',exact:true})
    if(await consent.isVisible())await consent.click()
    const before=await snapshot(p)
    for(const [k,v] of Object.entries(seed))assert.equal(JSON.parse(before).find(([key])=>key===k)?.[1],JSON.stringify(v))
    row.before=hash(before)
    await p.evaluate(()=>{
      window.writes=[]
      for(const key of ['setItem','removeItem','clear']){
        const original=Storage.prototype[key]
        Storage.prototype[key]=function(...args){
          if(this===localStorage)window.writes.push([key,args[0]])
          return original.apply(this,args)
        }
      }
    })
    const click=async name=>{await btn(name).click();actions.push(name)}
    let result
    if(espresso){
      for(const field of ['dose','beverage','seconds','tds']){
        if(i[field]!=null)await p.locator('.espresso-form input[name="'+field+'"]').fill(String(i[field]))
      }
      if(i.exclude)await click('Исключить TDS из расчёта и записи')
      await p.getByLabel('Цель',{exact:true}).selectOption(i.goal)
      if(i.timing)await p.getByLabel(/Когда заметна резкость/).selectOption(i.timing)
      if(i.conditions)await p.getByRole('checkbox',{name:'Могу повторить те же условия'}).check()
      if(i.strength)await p.getByLabel('Изменение крепости').selectOption(i.strength)
      await click('Разобрать чашку')
      result=p.locator('.espresso-result[role=status]')
    }else{
      await click('Да')
      await root.locator('.taste-liked > summary').click()
      await click(i.liked)
      await click(i.goal)
      if(i.flow){
        await p.waitForTimeout(450)
        if(await btn(i.flow).isVisible())await click(i.flow)
        else issues.push('Flow input unavailable')
      }
      result=root.locator('.taste-guided')
    }
    await result.waitFor()
    await p.waitForTimeout(650)
    row.text=await result.innerText()
    row.words=row.text.match(/\S+/gu)?.length??0
    if(!row.words)issues.push('No response')
    if(row.words>wordBudget)issues.push('Over budget')
    row.after=hash(await snapshot(p))
    row.writes=await p.evaluate(()=>window.writes)
    if(row.before!==row.after||row.writes.length)issues.push('Storage mutation requires review')
  }catch(e){issues.push(String(e).split('\n')[0])}
  finally{await ctx.close()}
  row.status=issues.length?'NOT EVALUABLE':'captured'
  evidence.rows.push(row)
  console.log(id,row.words,issues)
}
await browser.close()
writeFileSync(process.argv[2]??'evidence.json',JSON.stringify(evidence,null,2)+'\n',{flag:'wx'})
