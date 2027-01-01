import {chromium} from 'playwright'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
assert.equal(process.env.PRODUCT_SHA,'50cd796c0206c25d345e6c3f7e7556aebba68e2d')
fs.mkdirSync(process.env.CAPTURE_DIR,{recursive:true})
const cases=JSON.parse(fs.readFileSync('cases.json')).cases
const browser=await chromium.launch()
const {createBrewLogProvenance}=await import(process.env.DRAFT+'/src/brewlog/provenance.ts')
const context=await browser.newContext({viewport:{width:390,height:844}})
for(const {id,input:i,endpoint} of cases){
 if(process.argv.length>2&&!process.argv.includes(id))continue
 fs.rmSync(process.env.CAPTURE_DIR+'/enso-'+id+'.json',{force:true})
 const p=await context.newPage()
 p.setDefaultTimeout(10000)
 const espresso=endpoint==='espresso-review',a=i.answers,actions=[],missing=[]
 if(id==='V09')a.flow=undefined
 const base=i.plan??structuredClone(cases.find(x=>x.input.plan?.method===i.method&&x.input.plan?.grind)?.input.plan)
 if(id==='M07')Object.assign(base,{doseG:55,waterG:950,steps:[{duration:360,pourTo:950}]})
 if(endpoint==='in-cup')delete base.grind
 const end=1760000000000,durationS=i.timing?.timerS??base?.steps.reduce((n,s)=>n+s.duration,0)
 const seed=espresso?{}:{'brewmate.logs.v1':[{...base,id,recipeId:id,createdAt:end,updatedAt:end,startedAt:end-durationS*1000,durationS}],...(i.grinder?{'brewmate.grinder.v1':{grinder:i.grinder,calibration:{}}}:{})}
 if(!espresso){
 const log=seed['brewmate.logs.v1'][0]
 if(i.timing)log.provenance=createBrewLogProvenance(log,end)
 }
 await p.addInitScript(seed=>{localStorage.clear();for(const [k,v] of Object.entries(seed))localStorage.setItem(k,JSON.stringify(v))},seed)
 try{
 await p.goto('http://127.0.0.1:4399/#/'+(espresso?'lab/espresso':'journal/'+id),{timeout:30000})
 const root=espresso?p:p.getByRole('region',{name:'Быстрая оценка'})
 const btn=name=>root.getByRole('button',{name,exact:true})
 await (espresso?btn('Разобрать чашку'):root).waitFor({timeout:45000})
 if(await btn('Понятно').isVisible())await btn('Понятно').click()
 const snapshot=()=>p.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()))
 if(id==='M07'){
 const disclosure=p.getByText('Измерения TDS и EY',{exact:true})
 if(await disclosure.isVisible())await disclosure.click()
 const add=p.getByRole('button',{name:'Добавить замер',exact:true})
 if(await add.isVisible())await add.click()
 await p.getByLabel('TDS напитка, %').fill('1,73')
 const masses=p.locator('details.extraction-masses')
 if(await masses.getAttribute('open')===null)await masses.locator('summary').click()
 await p.locator('input[name=dryDose]').fill('55')
 await p.locator('input[name=beverageMass]').fill('900')
 await p.locator('form button[type=submit]').click()
 await p.waitForFunction(()=>JSON.parse(localStorage.getItem('brewmate.extraction-records.v1')??'[]').length===1)
 }
 const before=await snapshot()
 let response
 if(espresso){
 for(const [field,label] of Object.entries({dose:'Фактическая доза, г',beverage:'Масса напитка, г',seconds:'Время пролива, с',tds:'TDS рефрактометра, %'}))await p.getByLabel(label).fill(i[field])
 await p.getByLabel('Цель',{exact:true}).selectOption(i.goal)
 if(i.conditions&&i.goal!=="sharp")missing.push("conditions","strength")
 if(i.conditions&&i.goal==="sharp")await p.getByRole('checkbox',{name:'Могу повторить те же условия'}).check()
 if(i.strength!=='unknown'&&i.goal==='sharp')await p.getByLabel('Изменение крепости').selectOption(i.strength)
 await btn('Разобрать чашку').click()
 response=p.locator('.espresso-result[role=status]')
 }else{
 async function choose(name){
 if(await btn(name).isVisible()){await btn(name).click();actions.push(name)}else missing.push(name)
 }
 await choose('Да')
 if(a.liked.length){
 await root.locator('.taste-liked > summary').click()
 await choose({aroma:'Аромат',strength:'Крепость',sweetness:'Сладость'}[a.liked[0]])
 }
 if(a.improve)await choose({sour:'Мягче кислотность',bitter:'Меньше горечи',astringent:'Меньше сухости','too-strong':'Меньше крепости','too-weak':'Плотнее тело','low-sweetness':'Больше сладости'}[a.improve])
 for(let j=0;j<2;j++){
 await p.waitForTimeout(150)
 for(const [value,label] of [[a.flow,{slow:'Медленнее',normal:'Равномерно',fast:'Быстрее','timer-left-running':'Таймер остался включён'}[a.flow]],[a.clarify,a.clarify==='sharp'?'Резкая':'Мягкая']]){
 if(value&&!actions.includes(label)&&await btn(label).isVisible())await choose(label)
 }}
 if(endpoint==='in-cup'){
 const summary=root.locator('summary').filter({hasText:'Проверить прямо сейчас'})
 if(await summary.isVisible())await summary.click();else missing.push('in-cup')
 }
 response=root.locator('.taste-guided')
 }
 await p.waitForTimeout(300)
 const text=await response.innerText()
 const row={id,actions,missing,text,unchanged:before===await snapshot()}
 fs.writeFileSync(process.env.CAPTURE_DIR+'/enso-'+id+'.json',JSON.stringify(row))
 console.log(id,actions.join('/'),missing,row.unchanged,text.length)
 }catch(e){process.exitCode=1;console.log(id,e.message.slice(0,150),(await p.locator('body').innerText()).slice(-230))}
 await p.close()
}
await browser.close()
