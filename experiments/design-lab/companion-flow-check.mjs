import {chromium,webkit} from 'playwright';
import {AxeBuilder} from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve, sep } from 'node:path';
const mode=process.argv[2]==='free'?'free':'flow';const url=new URL('BrewMate-companion-'+mode+'.html',import.meta.url).href;
const out=resolve(process.env.BM_DESIGN_EVIDENCE_DIR ?? 'test-results/design-companion-flow')+sep;mkdirSync(out,{recursive:true});
const results=[];
for(const [name,engine] of [['Chromium',chromium],['WebKit',webkit]]){
const b=await engine.launch();
for(const width of [320,390])for(const reduced of ['reduce','no-preference']){
 const c=await b.newContext({viewport:{width,height:844},reducedMotion:reduced});
 const p=await c.newPage();let requests=0;await p.route(/^https?:\/\//,r=>{requests++;return r.abort()});await p.goto(url);
 await p.evaluate(()=>{window.originalCompanion=document.getElementById('companion')});
 const perch=()=>p.locator('#companion').evaluate(e=>e.parentElement.id);
 const expectValid=async()=>{const v=await p.evaluate(()=>({w:innerWidth,doc:document.documentElement.scrollWidth,same:document.getElementById('companion')===window.originalCompanion,count:document.querySelectorAll('#companion').length,buttons:[...document.querySelectorAll('button')].map(e=>[e.offsetWidth,e.offsetHeight]),overlays:document.querySelectorAll('dialog,[popover]').length}));assert.ok(v.doc<=width,JSON.stringify(v));assert.ok(v.same&&v.count===1);assert.ok(v.buttons.every(([w,h])=>w>=44&&h>=44));assert.equal(v.overlays,0);if(mode==='free'){const intersect=await p.evaluate(()=>{const a=document.getElementById('companion').getBoundingClientRect();return [...document.querySelectorAll('button')].some(b=>{const r=b.getBoundingClientRect();return r.width&&r.height&&a.left<r.right&&a.right>r.left&&a.top<r.bottom&&a.bottom>r.top})});assert.equal(intersect,false,'entity overlaps a control')}};
 await expectValid();if(mode==='free')assert.equal(await perch(),'perch-top');assert.equal(await p.locator('[data-hint]').count(),0);
 await p.getByRole('button',{name:'Подтвердить лот'}).click();await p.locator('[data-hint]').waitFor();await p.getByRole('button',{name:'Заварить · демо'}).waitFor();await p.waitForFunction(()=>document.activeElement?.textContent==='Заварить · демо');await expectValid();if(mode==='free')assert.equal(await perch(),'perch-hint');if(name==='Chromium'&&width===390&&reduced==='reduce'){await p.locator('.app').screenshot({path:out+mode+'-recipe.png'});const axe=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.equal(axe.violations.length,0,JSON.stringify(axe.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])));results.push({name:'recipe axe',violations:[]})}
 await p.getByRole('button',{name:'Понятно',exact:true}).click();await p.waitForFunction(()=>document.activeElement?.textContent==='Заварить · демо');assert.equal(await p.locator('[data-hint]').count(),0);if(mode==='free')assert.equal(await perch(),'perch-top');
 await p.getByRole('button',{name:'Заварить · демо'}).focus();await p.keyboard.press('Enter');await p.locator('h1',{hasText:'Эфиопия · V60'}).waitFor();await p.getByRole('button',{name:'Пауза',exact:true}).waitFor();await p.waitForFunction(()=>document.activeElement?.tagName==='H1');await expectValid();
 assert.equal(await p.locator('[data-hint]').count(),0);assert.equal(await p.locator('.gesture-attend,.gesture-save').count(),0);
 if(name==='Chromium'&&width===390&&reduced==='reduce'){await p.locator('.app').screenshot({path:out+mode+'-timer.png'});const axe=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.equal(axe.violations.length,0,JSON.stringify(axe.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])));results.push({name:'timer axe',violations:[]})}
 await p.getByRole('button',{name:'Пауза',exact:true}).click();await p.getByRole('button',{name:'Продолжить',exact:true}).click();
 await p.getByRole('button',{name:'Что ты видишь?'}).click();assert.match(await p.locator('.context-panel').innerText(),/124,1 г/);await p.getByRole('button',{name:'Скрыть контекст'}).click();
 await p.getByRole('button',{name:'Завершить',exact:true}).click();await p.getByRole('button',{name:'Повторить рецепт'}).waitFor();await p.waitForFunction(()=>document.activeElement?.tagName==='H1');await expectValid();assert.match(await p.locator('.heading').innerText(),/№01/);assert.equal(await p.locator('[data-hint]').count(),0);
 if(name==='Chromium'&&width===390&&reduced==='reduce'){await p.locator('.app').screenshot({path:out+mode+'-journal.png'});const axe=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();assert.equal(axe.violations.length,0,JSON.stringify(axe.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])));results.push({name:'journal axe',violations:[]});}
 await p.getByRole('button',{name:'Повторить рецепт'}).click();await p.getByRole('button',{name:'Заварить · демо'}).waitFor();await p.waitForFunction(()=>document.activeElement?.tagName==='H1');assert.equal(await p.locator('[data-hint]').count(),0);await expectValid();
 await p.reload();await p.getByRole('button',{name:'Выключить подсказки'}).click();await p.waitForFunction(()=>document.getElementById('initiative').getAnimations().length===0);await p.waitForTimeout(500);assert.equal(await p.locator('#initiative').textContent(),'Включить подсказки');await p.getByRole('button',{name:'Подтвердить лот'}).click();await p.getByRole('button',{name:'Заварить · демо'}).waitFor();await p.waitForFunction(()=>document.activeElement?.textContent==='Заварить · демо');assert.equal(await p.locator('[data-hint]').count(),0);assert.equal(await p.locator('.gesture-attend').count(),0);assert.equal(requests,0);
 // Leaving the screen is equivalent to declining this particular suggestion.
 await p.reload();await p.getByRole('button',{name:'Подтвердить лот'}).click();await p.locator('[data-hint]').waitFor();await p.waitForFunction(()=>document.activeElement?.textContent==='Заварить · демо');await p.getByRole('button',{name:'Заварить · демо'}).click();await p.getByRole('button',{name:'Пауза',exact:true}).waitFor();await p.waitForFunction(()=>document.activeElement?.tagName==='H1');await p.getByRole('button',{name:'Завершить',exact:true}).click();await p.getByRole('button',{name:'Повторить рецепт'}).waitFor();await p.waitForFunction(()=>document.activeElement?.tagName==='H1');await p.getByRole('button',{name:'Повторить рецепт'}).click();await p.getByRole('button',{name:'Заварить · демо'}).waitFor();await p.waitForFunction(()=>document.activeElement?.tagName==='H1');assert.equal(await p.locator('[data-hint]').count(),0,'Ignored same-context hint must not return');
 results.push({name,width,reduced,result:'PASS',noNetwork:requests});console.log(name,width,reduced,'PASS');await c.close();
}
await b.close()
}
console.log(JSON.stringify(results,null,2))
