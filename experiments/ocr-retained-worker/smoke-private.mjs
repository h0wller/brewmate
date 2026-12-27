import { mkdtemp, readFile, writeFile, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fields } from './metrics.mjs'
import { summarizePrivate } from './summarize-private.mjs'
const root=await mkdtemp(join(tmpdir(),'ocr-private-synthetic-'))
try {
 const source=JSON.parse(await readFile(new URL('./fixtures/manifest.json',import.meta.url)))
 const labels=[]
 for(const [index,f] of source.slice(0,3).entries()){
  const file=f.id+'.png',src=new URL('./fixtures/'+file,import.meta.url)
  await copyFile(src,join(root,file))
  labels.push({id:f.id,labelKey:f.id,file,sha256:createHash('sha256').update(await readFile(src)).digest('hex'),script:['en','ru','mixed'][index],conditions:['clear'],text:f.text,textComplete:true,annotation:Object.fromEntries(fields.map(k=>[k,f.expected[k]?{state:'present',value:f.expected[k]}:{state:'absent',value:null}]))})
 }
 const manifest=join(root,'manifest.json'); await writeFile(manifest,JSON.stringify({version:1,kind:'synthetic',labels}))
 const result=spawnSync(process.execPath,['run-browser.cjs'],{cwd:new URL('.',import.meta.url),env:{...process.env,PILOT_MANIFEST:manifest,WARM_REPEATS:'1'},stdio:'inherit'})
 if(result.status!==0)throw Error('Synthetic pilot browser run failed')
 const summary=summarizePrivate(JSON.parse(await readFile(new URL('./private-pilot/evidence.json',import.meta.url))))
 console.log(JSON.stringify(summary,null,2))
 if(summary.runnerFailed||summary.missing||summary.unpaired||summary.mismatched||summary.offlineRequests||summary.externalRequestCount||summary.pageErrors||summary.groups.some(g=>g.failed))throw Error('Synthetic pilot smoke failed')
} finally { await rm(root,{recursive:true,force:true}) }
