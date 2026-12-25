import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync,rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../..');
const temp=resolve(here,'.downloads'),pub=resolve(here,'public');
mkdirSync(temp,{recursive:true});
const hash=(file,alg='sha256')=>createHash(alg).update(readFileSync(file)).digest('hex')
const verify=(p,h,alg='sha256')=>{if(hash(p,alg)!==h)throw Error('HASH_MISMATCH '+p);}
function fetchVerified(url,path,expected,alg='sha256'){
 if(!existsSync(path)){
  const partial=path+'.partial';
  const r=spawnSync(process.platform==='win32'?'curl.exe':'curl',['-fsSL','--retry','1','--max-time','180',url,'-o',partial],{stdio:'inherit'});
  if(r.status!==0)throw Error('DOWNLOAD_FAILED '+url);
  verify(partial,expected,alg);
  copyFileSync(partial,path);rmSync(partial);
 }
 verify(path,expected,alg);
}
const models=[
 ['det','PP-OCRv5_mobile_det_onnx','e6f4fa85f00e168c862bc462aebca69eef9b3d3d','a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d','98069072e1b6b37d727fd9d9f11725faa46d6ea0de012f2ed26caea011c37699'],
 ['rec','eslav_PP-OCRv5_mobile_rec_onnx','9a32171fc5718746875e1a261818884517975013','b3018ef2b09a0250b6e0c8e871c927098363e5fd4df890cc68e8358eb0aaf1bd','025039bac23eb4a308efcefa4d58eab3af440767815c6ba6938468bf6353ee5a'],
];
for(const dir of ['models','ort','runtime','fixtures','local-ocr/v7'])mkdirSync(resolve(pub,dir),{recursive:true});
for(const [id,model,rev,weightsSha,configSha] of models){
 const base='https://huggingface.co/PaddlePaddle/'+model+'/resolve/'+rev+'/';
 fetchVerified(base+'inference.onnx',resolve(temp,id+'.onnx'),weightsSha);
 fetchVerified(base+'inference.yml',resolve(temp,id+'.yml'),configSha);
 copyFileSync(resolve(temp,id+'.onnx'),resolve(pub,'models',id+'.onnx'));
}
verify(resolve(here,'dict.json'),'6a332348432451c66bd84cac06b4b474fe32742b2b9fd5891263d64f98c68c14');
copyFileSync(resolve(here,'dict.json'),resolve(pub,'models/dict.json'));
const tarball=resolve(temp,'ort.tgz');
const integrity='sha512-5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw==';
const expected=Buffer.from(integrity.slice(7),'base64').toString('hex');
fetchVerified('https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz',tarball,expected,'sha512');
const extracted=resolve(temp,'ort');mkdirSync(extracted,{recursive:true});
const result=spawnSync('tar',['xzf',tarball,'-C',extracted,'--strip-components=1'],{stdio:'inherit'});
if(result.status!==0)throw Error('TAR_FAILED');
const ortAssets={
 'ort.wasm.min.mjs':'c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234',
 'ort-wasm-simd-threaded.mjs':'30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
 'ort-wasm-simd-threaded.wasm':'4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d'
};
for(const [name,sha] of Object.entries(ortAssets)){
 const p=resolve(extracted,'dist',name);verify(p,sha);copyFileSync(p,resolve(pub,'ort',name));
}
// Same production pinned npm package assets, without editing root dependencies.
for(const [name,ver] of [['tesseract.js','7.0.0'],['tesseract.js-core','7.0.0'],['@tesseract.js-data/eng','1.0.0'],['@tesseract.js-data/rus','1.0.0']]){
 const actual=JSON.parse(readFileSync(resolve(repo,'node_modules',name,'package.json'),'utf8')).version;
 if(actual!==ver)throw Error(name+' version mismatch '+actual);
}
const prep=spawnSync(process.execPath,[resolve(repo,'scripts/prepare-local-ocr.mjs')],{cwd:repo,stdio:'inherit'});
if(prep.status!==0)throw Error('PRODUCTION_ASSET_PREP_FAILED')
for(const name of ['worker.min.js','worker.min.js.LICENSE.txt','tesseract-LICENSE.md','core-LICENSE.txt','eng.traineddata.gz','rus.traineddata.gz','tesseract-core-lstm.wasm.js','tesseract-core-simd-lstm.wasm.js','tesseract-core-relaxedsimd-lstm.wasm.js']){
 copyFileSync(resolve(repo,'public/local-ocr/v7',name),resolve(pub,'local-ocr/v7',name));
}
for(const name of ['core.mjs','worker.mjs'])copyFileSync(resolve(here,name),resolve(pub,'runtime',name));
for(const name of ['manifest.json','explicit-en.png','explicit-ru.png','mixed.png','unknown.png','conflict.png','glare-small.png'])copyFileSync(resolve(here,'fixtures',name),resolve(pub,'fixtures',name));
copyFileSync(resolve(here,'sw.js'),resolve(pub,'sw.js'));
console.log('Pinned assets verified; runtime must be local.');
