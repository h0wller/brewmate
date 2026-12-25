import {chromium,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const url=pathToFileURL(process.cwd()+'/BrewMate-companion-living-timer.html').href;
const res=[];
for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
const browser=await type.launch({headless:true});
for(const width of [320,390])for(const reducedMotion of ['no-preference','reduce']){
 const c=await browser.newContext({viewport:{width,height:width===320?568:844},reducedMotion});
 const p=await c.newPage(),errors=[],network=[];
 p.on('pageerror',e=>errors.push(String(e)));p.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url())});
 await p.goto(url);await p.evaluate(()=>{window.original=document.querySelector('#companion')});
 const get=()=>p.evaluate(()=>({same:window.original===document.querySelector('#companion'),count:document.querySelectorAll('#companion').length,overflow:document.documentElement.scrollWidth>innerWidth,anim:document.querySelector('#companion').getAnimations({subtree:true}).map(a=>a.animationName),value:document.querySelector('progress').value,txt:document.querySelector('.timer-number').textContent,arc:document.querySelector('.ring-progress').getAttribute('stroke-dasharray'),visible:!document.querySelector('progress').hidden}));
 const check=async()=>{const v=await get();assert(v.same&&v.count===1&&!v.overflow);return v};
 const start=await check();assert.equal(start.anim.includes('breath'),reducedMotion==='no-preference');
 await p.locator('#breathing').click();assert.equal((await check()).anim.length,0);
 await p.locator('#breathing').click();
 await p.locator('[data-action=confirm]').click();
 await p.locator('[data-action=brew]').click();
 await p.waitForFunction(()=>!document.querySelector('progress').hidden&&!document.querySelector('.timer-mode').getAnimations({subtree:true}).length);
 await p.waitForTimeout(1000);
 const ready=await check();assert.equal(ready.value,0);assert.equal(ready.txt,'0:00');assert.equal(ready.anim.length,0);
 await p.locator('[data-action=toggle]').click();await p.waitForTimeout(600);
 const run=await check();assert(run.value>=2);assert.equal(run.arc.split(' ')[0],String(run.value/180));
 assert.equal(run.anim.length,0);await p.locator('[data-action=toggle]').click();const pause=await check();await p.waitForTimeout(400);assert.equal((await check()).value,pause.value);
 await p.locator('[data-action=toggle]').click();await p.waitForTimeout(600);assert((await check()).value>pause.value);
 await p.locator('[data-action=finish]').click();await p.waitForFunction(()=>document.querySelector('progress').hidden&&document.querySelector('[data-action=repeat]'));
 await p.waitForTimeout(1000);assert((await check()).visible===false);
 await p.locator('[data-action=repeat]').click();await p.waitForFunction(()=>document.querySelector('[data-action=brew]')&&!document.querySelector('.timer-mode'));await p.waitForTimeout(1000);
 await p.locator('#breathing').click();assert.equal((await check()).anim.length,0);
 assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
 console.log(name,width,reducedMotion,'PASS',{run:run.value,pause:pause.value});res.push({name,width,reducedMotion,start,ready,run,pause,network,errors});await fs.writeFile('qa-final.json',JSON.stringify(res,null,2));await c.close();
}
await browser.close();
}
