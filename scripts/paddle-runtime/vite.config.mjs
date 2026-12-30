import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const inventory = scope => ({
  name:'paddle-inputs-'+scope,
  generateBundle(_, bundle) {
    const inputs = new Set()
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') continue
      for (const [id, mod] of Object.entries(chunk.modules)) {
        if (mod.renderedLength > 0) inputs.add(id.replaceAll(process.cwd(), '.'))
      }
    }
    this.emitFile({type:'asset', fileName:'assets/'+scope+'-inputs.json', source:JSON.stringify([...inputs].sort(),null,2)})
  },
})
export default defineConfig({
  base:'./',
  resolve:{alias:[{find:/^onnxruntime-web$/,replacement:resolve('node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')}]},
  worker:{format:'es', plugins:()=>[inventory('worker')]},
  plugins:[inventory('client')],
  build:{
    outDir:'.cache/bundle', copyPublicDir:false, target:'es2022',
    rolldownOptions:{input:'runtime.js', preserveEntrySignatures:'strict',output:{entryFileNames:'runtime.js'}},
  },
})
