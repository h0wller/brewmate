import {chromium,webkit} from 'playwright';
import fs from 'node:fs/promises';import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const url=pathToFileURL(process.cwd()+'/BrewMate-companion-material.html').href;
const out=[];
for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
const browser=await type.launch({headless:true});
for(const width of [320,390])for(const reducedMotion of ['no-preference','reduce']){
 const c=await browser.newContext({viewport:{width,height:width===320?568:844},reducedMotion});
 const p=await c.newPage(),errors=[],network=[];
 p.on('pageerror',e=>errors.push(String(e)));p.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url())});
 await p.goto(url);await p.evaluate(()=>{window.original=document.querySelector('#companion')});
 const get=()=>p.evaluate(()=>{const el=document.querySelector('#companion'),svg=el.querySelector('svg'),r=svg.getBoundingClientRect();return {same:window.original===el,count:document.querySelectorAll('#companion').length,overflow:document.documentElement.scrollWidth>innerWidth,anim:el.getAnimations({subtree:true}).map(a=>a.animationName),value:el.querySelector('progress').value,txt:el.querySelector('.timer-number').textContent,arc:el.querySelector('.ring-progress').getAttribute('stroke-dasharray'),visible:!el.querySelector('progress').hidden,core:Number(getComputedStyle(el.querySelector('.ring-core')).opacity),geometry:[r.x,r.y,r.width,r.height]}});
 const stable=async()=>{const v=await get();assert(v.same&&v.count===1&&!v.overflow);return v};
 const start=await stable();assert.equal(start.anim.includes('core-breath'),reducedMotion==='no-preference');
 await p.waitForTimeout(1500);const mid=await stable();assert.deepEqual(start.geometry,mid.geometry);if(reducedMotion==='no-preference')assert(mid.core>start.core+.05);else assert.equal(start.core,mid.core);
 await p.locator('#breathing').click();assert.equal((await stable()).anim.length,0);
 await p.locator('#breathing').click();
 await p.locator('[data-action=confirm]').click();await p.locator('[data-action=brew]').click();
 await p.waitForFunction(()=>!document.querySelector('progress').hidden&&!document.body.classList.contains('material-shift'));
 await p.waitForFunction(()=>document.querySelector('#companion').getAnimations({subtree:true}).length===0,null,{timeout:3500});
 const ready=await stable();assert.equal(ready.value,0);assert.equal(ready.txt,'0:00');assert(await p.locator('[data-action=finish]').isDisabled());
 await p.locator('[data-action=toggle]').click();await p.waitForTimeout(600);
 const run=await stable();assert(run.value>=2);assert.equal(run.arc.split(' ')[0],String(run.value/180));assert.equal(run.anim.length,0);
 await p.locator('[data-action=toggle]').click();const pause=await stable();await p.waitForTimeout(400);assert.equal((await stable()).value,pause.value);
 await p.locator('[data-action=toggle]').click();await p.waitForTimeout(600);assert((await stable()).value>pause.value);
 await p.locator('[data-action=finish]').click();await p.waitForFunction(()=>document.querySelector('progress').hidden&&document.querySelector('[data-action=repeat]'));
 await p.waitForFunction(()=>!document.body.classList.contains('material-shift'));assert((await stable()).visible===false);
 await p.locator('[data-action=repeat]').click();await p.waitForFunction(()=>document.querySelector('[data-action=brew]')&&!document.body.classList.contains('material-shift'));
 await p.locator('#breathing').click();assert.equal((await stable()).anim.length,0);
 assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
 console.log(name,width,reducedMotion,'PASS',{start:start.core,mid:mid.core,run:run.value});out.push({name,width,reducedMotion,start,mid,ready,run,pause,network,errors});await fs.writeFile('qa.json',JSON.stringify(out,null,2));await c.close();
}
await browser.close();
}
