import {chromium,webkit} from 'playwright';
import fs from 'node:fs/promises';import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const url=pathToFileURL(process.cwd()+'/BrewMate-companion-material.html').href;await fs.mkdir('evidence',{recursive:true});
for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
const b=await type.launch();const p=await b.newPage({viewport:{width:320,height:568},reducedMotion:'reduce'});await p.clock.install();await p.goto(url);
await p.locator('[data-action=confirm]').click();await p.locator('[data-action=brew]').click();
const toggle=p.locator('[data-action=toggle]'),finish=p.locator('[data-action=finish]');assert(await finish.isDisabled());
await p.evaluate(()=>scrollTo(0,0));const bounds=await toggle.boundingBox();assert(bounds.y+bounds.height<=568);
await toggle.click();await p.clock.fastForward(18700);
const first=await p.locator('.timer-number').textContent();assert.match(first,/^3:0[6-9]$/);assert.equal(await p.locator('progress').getAttribute('value'),'180');assert.match(await p.locator('.timer-phase').textContent(),/СВЕРХ ПЛАНА/);assert(await finish.isEnabled());
await p.clock.fastForward(1000);assert.notEqual(await p.locator('.timer-number').textContent(),first);await toggle.click();const pause=await p.locator('.timer-number').textContent();await p.clock.fastForward(1000);assert.equal(await p.locator('.timer-number').textContent(),pause);await p.screenshot({path:'evidence/'+name+'-overtime.png'});
await finish.click();await p.waitForFunction(()=>document.querySelector('progress').hidden);assert(await p.getByText(pause,{exact:true}).count()>=1);
console.log(name,'overtime keeps running, progress clamped, pause and manual save PASS',pause);await b.close()
}
