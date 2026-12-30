// Only the temporary checkout has test model pins. Never edit the project's trust anchor.
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync,cpSync,symlinkSync,readFileSync,writeFileSync,mkdirSync,existsSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'

const src=import.meta.dirname
const root=resolve(src,'../..')
const folder=mkdtempSync(join(tmpdir(),'paddle-build-'))
const pins=join(folder,'scripts/paddle-runtime')
const stage=join(folder,'stage')
const read=path=>JSON.parse(readFileSync(path,'utf8'))
const save=(path,data)=>writeFileSync(path,JSON.stringify(data))
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const inventory=read(join(src,'runtime.lock.json'))
const models=read(join(src,'models.lock.json'))
const prefix='local-ocr/paddle-rd-v1'
function build(on,dir,error){
  const run=spawnSync(process.execPath,[join(root,'node_modules/vite/bin/vite.js'),'build','--outDir',dir,'--configLoader','runner'],{
    cwd:folder,encoding:'utf8',env:{...process.env,BM_PADDLE_ASSETS:stage,VITE_BM_PADDLE_EXPERIMENT:on?'1':'0'},
  })
  const log=run.stdout+run.stderr
  if(error){
    assert.notEqual(run.status,0)
    assert(log.includes(error),log.slice(-3000))
  }else{
    assert.equal(run.status,0,log.slice(-3000))
    const output=join(folder,dir)
    assert.equal(existsSync(join(output,prefix)),on)
    assert.equal(readFileSync(join(output,'sw.js'),'utf8').includes('paddle-rd-v1'),on)
    assert.equal(readdirSync(join(output,'assets')).some(name=>name.startsWith('paddleLabelExperiment-')),on)
    if(on) for(const [name,entry] of Object.entries(inventory)){
      assert.equal(sha(readFileSync(join(output,prefix,name))),entry.sha256)
    }
    assert(!existsSync(join(folder,'dist',prefix)))
  }
  console.log('PASS',dir,error??(on?'ON controlled':'OFF'))
}
try{
  mkdirSync(pins,{recursive:true})
  for(const name of ['src','public','node_modules','bean-glossary.json','package.json']){
    symlinkSync(join(root,name),join(folder,name))
  }
  cpSync(join(root,'index.html'),join(folder,'index.html'))
  cpSync(join(root,'vite.config.ts'),join(folder,'vite.config.ts'))
  for(const name of ['assets.ts','runtime.lock.json','models.lock.json'])cpSync(join(src,name),join(pins,name))
  cpSync(join(src,'.cache/bundle'),stage,{recursive:true})
  mkdirSync(join(stage,'models'),{recursive:true})
  for(const [name,entry] of Object.entries(models)){
    const file='models/'+name+'.tar'
    const fixture=Buffer.from('CONTROLLED BUILD ONLY '+name)
    entry.tarSha256=sha(fixture)
    entry['inference.onnx']=entry['inference.yml']=entry.tarSha256
    inventory[file]={sha256:entry.tarSha256,bytes:fixture.length}
    writeFileSync(join(stage,file),fixture)
  }
  const manifest=join(stage,'manifest.json')
  save(manifest,inventory)
  build(true,'rejected','Unreviewed Paddle model pins')
  save(join(pins,'models.lock.json'),models)
  const notice=join(stage,'NOTICE.txt')
  const bytes=readFileSync(notice)
  rmSync(notice)
  build(true,'rejected','NOTICE.txt')
  writeFileSync(notice,'missing attribution')
  build(true,'rejected','checksum mismatch')
  save(manifest,{...inventory,'NOTICE.txt':{sha256:sha('missing attribution'),bytes:19}})
  build(true,'rejected','Unpinned Paddle entry')
  writeFileSync(notice,bytes)
  save(manifest,inventory)
  build(true,'native-pwa')
  build(false,'ordinary')
}finally{
  rmSync(folder,{recursive:true,force:true})
}
