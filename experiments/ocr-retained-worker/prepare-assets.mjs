import {readFileSync,copyFileSync,mkdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../..'),pub=resolve(here,'public');
for(const [name,ver] of [['tesseract.js','7.0.0'],['tesseract.js-core','7.0.0'],['@tesseract.js-data/eng','1.0.0'],['@tesseract.js-data/rus','1.0.0']]){
 const actual=JSON.parse(readFileSync(resolve(repo,'node_modules',name,'package.json'),'utf8')).version;
 if(actual!==ver)throw Error(name+' version mismatch '+actual)
}
const prep=spawnSync(process.execPath,[resolve(repo,'scripts/prepare-local-ocr.mjs')],{cwd:repo,stdio:'inherit'});
if(prep.status!==0)throw Error('PRODUCTION_ASSET_PREP_FAILED');
for(const d of ['local-ocr/v7','fixtures'])mkdirSync(resolve(pub,d),{recursive:true});
for(const name of ['worker.min.js','worker.min.js.LICENSE.txt','tesseract-LICENSE.md','core-LICENSE.txt','eng.traineddata.gz','rus.traineddata.gz','tesseract-core-lstm.wasm.js','tesseract-core-simd-lstm.wasm.js','tesseract-core-relaxedsimd-lstm.wasm.js']){
 copyFileSync(resolve(repo,'public/local-ocr/v7',name),resolve(pub,'local-ocr/v7',name));
}
for(const line of readFileSync(resolve(here,'fixtures/SHA256SUMS'),'utf8').trim().split('\n')){
 const [expected,name]=line.split(/\s+/);if(!/^(?:[a-z-]+\.png|manifest\.json)$/.test(name))throw Error('BAD MANIFEST PATH');
 const p=resolve(here,'fixtures',name),actual=createHash('sha256').update(readFileSync(p)).digest('hex');
 if(actual!==expected)throw Error('FIXTURE_HASH_MISMATCH '+name);
 copyFileSync(p,resolve(pub,'fixtures',name));
}
copyFileSync(resolve(here,'sw.js'),resolve(pub,'sw.js'));
