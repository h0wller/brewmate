import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { loadPrivateCorpus, readPrivateImage } from './private-corpus.mjs'
import { fields } from './metrics.mjs'
const base=JSON.parse(await readFile(new URL('./fixtures/manifest.json',import.meta.url)))
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'ocr-private-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const labels=[];for(const f of base.slice(0,2)){
  const file=f.id+'.png';await copyFile(new URL('./fixtures/'+file,import.meta.url),join(root,file));
  labels.push({id:f.id,labelKey:f.id,file,sha256:createHash('sha256').update(await readFile(join(root,file))).digest('hex'),script:f.id.endsWith('en')?'en':'ru',conditions:['clear'],text:f.text,textComplete:true,annotation:Object.fromEntries(fields.map(k=>[k,f.expected[k]?{state:'present',value:f.expected[k]}:{state:'absent',value:null}]))});
 }
 const manifest={version:1,kind:'synthetic',labels};const path=join(root,'manifest.json');const save=()=>writeFile(path,JSON.stringify(manifest));
 await save();return {root,manifest,path,save};
}
test('valid synthetic fixture binds exact bytes, annotations and safe route',async t=>{const f=await fixture(t);const c=await loadPrivateCorpus(f.path);assert.equal(c.kind,'synthetic');assert.equal(c.fixtures.length,2);assert.equal(c.fixtures[0].expected.name,'Sample Lot A');assert.equal(c.routes.size,2);assert.deepEqual(await readPrivateImage(c.routes.get(c.fixtures[0].url)),await readFile(join(f.root,f.manifest.labels[0].file)));assert(!JSON.stringify(c.fixtures).includes(f.root))});
test('real mode cannot turn a small synthetic sample into a real 50-label corpus',async t=>{const f=await fixture(t);f.manifest.kind='real';await f.save();await assert.rejects(loadPrivateCorpus(f.path),/50–200/)});
for (const [name,mutate,pattern] of [
 ['duplicate label',m=>{m.labels[1].labelKey=m.labels[0].labelKey},/duplicate physical/],
 ['duplicate image',m=>{m.labels[1].file=m.labels[0].file;m.labels[1].sha256=m.labels[0].sha256},/duplicate image/],
 ['hash mismatch',m=>{m.labels[0].sha256='0'.repeat(64)},/hash mismatch/],
 ['implicit absence',m=>{delete m.labels[0].annotation.name},/annotate every/],
 ['ambiguous auto-fill',m=>{m.labels[0].annotation.name={state:'ambiguous',value:'Guess'}},/must be null/],
 ['path traversal',m=>{m.labels[0].file='../secret.png'},/local basename/],
 ['mislabeled syntax',m=>{m.labels[0].script='unknown'},/script/],
])test(name,async t=>{const f=await fixture(t);mutate(f.manifest);await f.save();await assert.rejects(loadPrivateCorpus(f.path),pattern)});
test('symlink cannot reference a file outside corpus',async t=>{const f=await fixture(t);const external=new URL('./fixtures/explicit-en.png',import.meta.url);await symlink(external,join(f.root,'escape.png'));f.manifest.labels[0].file='escape.png';await f.save();await assert.rejects(loadPrivateCorpus(f.path),/outside corpus/)});
test('images changed after preflight cannot be served',async t=>{const f=await fixture(t);const c=await loadPrivateCorpus(f.path);const e=c.routes.get(c.fixtures[0].url);await writeFile(e.path,'different bytes');await assert.rejects(readPrivateImage(e),/changed after intake/)});
test('explicit ambiguous state is retained but its safe expected value is blank',async t=>{const f=await fixture(t);f.manifest.labels[0].annotation.name={state:'ambiguous',value:null};await f.save();const c=await loadPrivateCorpus(f.path);assert.equal(c.fixtures[0].fieldStates.name,'ambiguous');assert.equal(c.fixtures[0].expected.name,null)});
