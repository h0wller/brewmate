import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';
const root=resolve(process.env.BM_DESIGN_EVIDENCE_DIR || fileURLToPath(new URL('../../test-results/design-lab/',import.meta.url)))+sep;
mkdirSync(root,{recursive:true});
const base=new URL('index.html',import.meta.url).href;
const browser=await chromium.launch();
const result=[];
for(const theme of ['light','dark']){
 const c=await browser.newContext({viewport:{width:1360,height:1040},deviceScaleFactor:1}); const p=await c.newPage();
 await p.goto(base+'?theme='+theme);
 await p.locator('.board').first().waitFor();
 for(const direction of ['analog','atlas','chroma']){
  const b=p.locator('[data-concept='+direction+']');await b.screenshot({path:root+direction+'-'+theme+'.png'});
  const metrics=await b.locator('.phone').evaluateAll(nodes=>nodes.map(n=>({width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height,scrollWidth:n.scrollWidth,clientWidth:n.clientWidth})));
  result.push({theme,direction,board:metrics});
 }
 const a=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
 result.push({theme,axe:a.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary})).slice(0,20)}))});
 await p.close();
}
for(const width of [320,390])for(const theme of ['light','dark'])for(const direction of ['analog','atlas','chroma']){
 const p=await browser.newPage({viewport:{width,height:844},deviceScaleFactor:1});
 await p.goto(base+'?theme='+theme+'&direction='+direction);const b=p.locator('.board:not([hidden])');
 await b.waitFor();
 const before=await p.evaluate(()=>({document:document.documentElement.scrollWidth,view:innerWidth,buttons:[...document.querySelectorAll('button:not([disabled]), select')].filter(n=>n.getBoundingClientRect().width).map(n=>({name:n.textContent.trim(),w:n.getBoundingClientRect().width,h:n.getBoundingClientRect().height}))}));
 assert.ok(before.document<=width,'horizontal overflow '+JSON.stringify({width,theme,direction,before}));
 assert.ok(before.buttons.every(b=>b.w>=44&&b.h>=44),'target size below 44');
 await b.getByRole('button',{name:'Заварить',exact:true}).focus();await p.keyboard.press('Enter');assert.equal(await p.evaluate(()=>document.activeElement.id),direction+'-02');
 await b.getByRole('button',{name:'Пауза',exact:true}).focus();await p.keyboard.press('Space');await b.getByRole('button',{name:'Продолжить',exact:true}).waitFor();await p.keyboard.press('Space');
 await p.locator('#signal').selectOption('unknown');assert.equal(await b.locator('.sensor-has').first().isVisible(),false);assert.equal(await b.locator('.sensor-unknown').first().isVisible(),true);await p.locator('#signal').selectOption('stale');assert.equal(await b.locator('.sensor-stale').first().isVisible(),true);await p.locator('#signal').selectOption('live');
 await b.getByRole('button',{name:'Завершить',exact:true}).focus();await p.keyboard.press('Enter');assert.equal(await p.evaluate(()=>document.activeElement.id),direction+'-03');
 await b.getByRole('button',{name:'Повторить рецепт',exact:true}).focus();await p.keyboard.press('Enter');assert.equal(await p.evaluate(()=>document.activeElement.id),direction+'-01');
 await b.getByRole('button',{name:'Редактировать рецепт',exact:true}).focus();await p.keyboard.press('Enter');assert.ok(await p.locator('dialog').isVisible());await p.keyboard.press('Escape');assert.equal(await p.locator('dialog').isVisible(),false);assert.match(await p.evaluate(()=>document.activeElement.textContent),/Редактировать/);
 const mobile=await b.locator('.phone').evaluateAll(nodes=>nodes.map(n=>({width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height,scrollWidth:n.scrollWidth,clientWidth:n.clientWidth})));
 assert.ok(mobile.every(m=>m.scrollWidth<=m.clientWidth),'panel overflow');
 result.push({width,theme,direction,mobile,keyboard:'pass',targets:'pass',signal:'pass'});
 await p.close();
}
await browser.close();
writeFileSync(root+'qa-results.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));

