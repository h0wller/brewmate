import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const data=JSON.parse(readFileSync(process.argv[2]||'evidence.json','utf8'));
assert(!data.runnerError,data.runnerError);
assert.equal(data.outside.length,0);
const hashes=new Map();
for(const impl of ['chromium','webkit'])for(const engine of ['tess','pp']){
 const browser=data.browser.find(b=>b.impl===impl&&b.model===engine);
 assert(browser&&browser.runtime.secure&&browser.runtime.sw,'runtime not controlled');
 assert.equal(browser.pageErrors.length,0);
 assert(browser.offlineServerRequests.every(r=>r.blocked),'offline escaped gate');
 const rows=data.rows.filter(r=>r.impl===impl&&r.engine===engine);
 assert.equal(rows.length,1+6*data.warmRepeats+6);
 for(const r of rows){
  assert.equal(r.status,'ok',r.error);
  assert.match(r.jpegHash,/^[a-f0-9]{64}$/);
  const k=impl+'/'+r.id, prev=hashes.get(k);
  if(prev)assert.equal(prev,r.jpegHash,'different input image');
  else hashes.set(k,r.jpegHash);
  assert.equal(Object.keys(r.fieldScores).length,5);
  assert(Number.isFinite(r.totalMs)&&r.totalMs>=0)
 }
}
assert.equal(data.negative.length,4);
assert(data.negative.every(n=>n.pass===true));
console.log('Harness evidence verified; this does NOT mean production acceptance or OCR superiority.');
