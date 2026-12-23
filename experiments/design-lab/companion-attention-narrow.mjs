import {chromium,webkit} from 'playwright';
import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const url=pathToFileURL(process.cwd()+'/BrewMate-companion-attention.html').href;
for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
 const b=await type.launch();const p=await b.newPage({viewport:{width:320,height:568},reducedMotion:'reduce'});await p.goto(url);
 for(const a of ['confirm','brew','finish','repeat']){await p.locator('[data-action='+a+']').click();await p.waitForTimeout(100);assert(await p.evaluate(()=>document.documentElement.scrollWidth===innerWidth&&document.querySelectorAll('#companion').length===1&&document.querySelector('#companion').getAnimations({subtree:true}).length===0));}
 console.log(name,'320x568 reduced-motion PASS');await b.close()
}
