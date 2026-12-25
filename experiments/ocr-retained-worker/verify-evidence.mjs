import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const data=JSON.parse(readFileSync(process.argv[2]||'evidence.json','utf8'));
assert(!data.runnerError,data.runnerError);assert.equal(data.outside.length,0);
const groups=new Map();
for(const impl of ['chromium','webkit'])for(const engine of ['fresh','retained']){
 const browser=data.browser.find(b=>b.impl===impl&&b.model===engine);
 assert(browser&&browser.runtime.secure&&browser.runtime.sw&&browser.runtime.wasm==='object');
 assert.deepEqual(browser.pageErrors,[]);
 assert(browser.offlineServerRequests.every(r=>r.blocked),'offline escaped hard gate');
 const rows=data.rows.filter(r=>r.impl===impl&&r.engine===engine);
 assert.equal(rows.length,1+6*data.warmRepeats+6);
 for(const r of rows){
  assert.equal(r.status,'ok',r.error);
  assert.match(r.jpegHash,/^[a-f0-9]{64}$/);
  if(engine==='retained'){
    assert.equal(r.rawResult.generation,1);
    assert.equal(r.rawResult.reused,r.phase!=='cold');
    assert.equal(r.readerStatus.created,1);
    assert.equal(r.readerStatus.terminateFailed,0);
    assert.equal(r.readerStatus.opaqueInitFailures,0);
    assert.deepEqual(r.readerStatus.pendingRetired,[]);
  }
  const key=impl+'/'+r.id, prev=groups.get(key);
  if(prev){
    assert.equal(r.jpegHash,prev.jpegHash,'JPEG bytes differ '+key);
    assert.equal(r.rawResult.text,prev.rawResult.text,'raw text differs '+key);
    assert.deepEqual(r.fields,prev.fields,'field output differs '+key);
    assert.deepEqual(r.fieldScores,prev.fieldScores,'field grades differ '+key);
  }else groups.set(key,r);
  assert(Number.isFinite(r.totalMs)&&r.totalMs>=0)
 }
 if(engine==='retained'){
  const d=browser.disposed;assert(d&&d.closed&&d.current===null&&d.created===1&&d.loaded===1&&d.terminateCalled===1);
  assert.equal(d.terminateFailed,0);
 }
}
assert.equal(groups.size,12);assert.equal(data.negative.length,12);
assert(data.negative.every(n=>n.pass===true),JSON.stringify(data.negative.filter(n=>!n.pass)));
assert(Object.values(data.negativePageErrors).every(a=>a.length===0));
console.log('PASS: harness, exact raw/field equality, single retained current worker and lifecycle. Not production acceptance.');
