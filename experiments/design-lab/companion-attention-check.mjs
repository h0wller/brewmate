import {chromium,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const url=pathToFileURL(process.cwd()+'/BrewMate-companion-attention.html').href;
const results=[];
for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
const browser=await type.launch({headless:true});
for(const width of [320,390])for(const reducedMotion of ['no-preference','reduce']){
 const c=await browser.newContext({viewport:{width,height:844},reducedMotion});
 const p=await c.newPage();const errors=[];const network=[];p.on('pageerror',e=>errors.push(String(e)));p.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url())});
 await p.goto(url);await p.evaluate(()=>{window.original=document.querySelector('#companion')});
 const current=()=>p.evaluate(()=>({mode:document.querySelector('#companion').dataset.motion, animations:document.querySelector('#companion').getAnimations({subtree:true}).length, same:window.original===document.querySelector('#companion'),angle:document.querySelector('#companion').style.getPropertyValue('--attention-angle'), overflow:document.documentElement.scrollWidth>innerWidth}));
 const stable=async()=>{await p.waitForFunction(()=>document.querySelector('#companion').getAnimations({subtree:true}).length===0&&document.querySelector('#companion').dataset.motion==='rest',null,{timeout:3500});await p.waitForTimeout(100);const s=await current();assert.equal(s.animations,0);assert(s.same);assert(!s.overflow);assert(Number.isFinite(parseFloat(s.angle)));return s};
 const steps=[];
 await p.evaluate(()=>{window.collisions=[]; window.frames=0; const sel='button,input,textarea,select,summary,h1,h2,.metrics,.equip,.steps,.chart-head,.plot,.compare-table,.next,.timer-display,.card-copy,.free-callout p'; const sample=()=>{const el=document.querySelector('#companion'); if(el&&el.dataset.motion==='travel'){window.frames++;const r=el.querySelector('.glow').getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,rad=.32*Math.min(r.height,r.width); for(const e of document.querySelectorAll(sel)){if(e.contains(el)||el.contains(e))continue;const q=e.getBoundingClientRect();if(x+rad>q.left&&x-rad<q.right&&y+rad>q.top&&y-rad<q.bottom){window.collisions.push(e.className||e.tagName)}}}requestAnimationFrame(sample)};requestAnimationFrame(sample)});
 for(const a of ['confirm','brew','pause','pause','finish','repeat']){
   await p.locator('[data-action="'+a+'"]').click();await p.waitForTimeout(50);
   const moving=await current();if(reducedMotion==='reduce')assert.equal(moving.animations,0);
   const settled=await stable();steps.push({action:a,moving,settled});
 }
 assert.equal(await p.locator('[data-hint]').count(),0);
 await p.locator('#initiative').click();await p.locator('[data-action=brew]').click();await p.waitForTimeout(50);assert.equal((await current()).animations,0);
 await stable();
 assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
 const trace=await p.evaluate(()=>({collisions:[...new Set(window.collisions)],frames:window.frames}));assert.deepEqual(trace.collisions,[]);if(reducedMotion==='reduce')assert.equal(trace.frames,0);else assert(trace.frames>0);console.log('trace',trace);results.push({name,width,reducedMotion,steps,network,errors,trace});console.log(name,width,reducedMotion,steps.map(s=>s.action+':'+s.moving.mode+'/'+s.moving.animations).join(' '));
 await fs.writeFile('qa-v07.json',JSON.stringify(results,null,2));await c.close();
}
await browser.close();
}
await fs.writeFile('qa-v07.json',JSON.stringify(results,null,2));
