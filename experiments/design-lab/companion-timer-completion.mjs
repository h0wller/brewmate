import {chromium,webkit} from 'playwright';
import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const url=pathToFileURL(process.cwd()+'/BrewMate-companion-living-timer.html').href;
import fs from 'node:fs/promises';await fs.mkdir('evidence',{recursive:true});
for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
const b=await type.launch();const p=await b.newPage({viewport:{width:320,height:568},reducedMotion:'reduce'});await p.clock.install();await p.goto(url);
await p.locator('[data-action=confirm]').click();await p.locator('[data-action=brew]').click();
await p.waitForFunction(()=>!document.querySelector('progress').hidden);
const button=p.locator('[data-action=toggle]');const finish=p.locator('[data-action=finish]');assert(await finish.isDisabled());
await p.evaluate(()=>scrollTo(0,0));const bounds=await button.boundingBox();console.log(name,bounds);assert(bounds.y+bounds.height<=568);
await p.screenshot({path:'evidence/'+name+'-320-ready.png'});
await button.click();await p.clock.fastForward(18100);
assert.equal(await p.locator('progress').getAttribute('value'),'180');assert.equal(await p.locator('.timer-number').textContent(),'3:00');assert(await button.isDisabled());assert(await finish.isEnabled());
const frozen=await p.locator('progress').getAttribute('value');await p.clock.fastForward(10000);assert.equal(await p.locator('progress').getAttribute('value'),frozen);
await finish.click();await p.waitForFunction(()=>document.querySelector('progress').hidden);assert(await p.getByText('3:00',{exact:true}).count()>=1);
console.log(name,'320×568 Start visible, completion clamps 3:00, manual save PASS');await b.close()
}
