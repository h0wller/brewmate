import {defineConfig} from 'vite'
import {fileURLToPath} from 'node:url'
export default defineConfig({
 base:'./',
 publicDir:false,
 resolve:{alias:[{find:/^onnxruntime-web$/,replacement:fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs',import.meta.url))}]},
 worker:{format:'es'},
 build:{outDir:'dist-app',rollupOptions:{preserveEntrySignatures:'strict',input:'app-runtime.js',output:{entryFileNames:'runtime.js'}},}}
)
