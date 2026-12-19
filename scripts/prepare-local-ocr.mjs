import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(root, 'public/local-ocr/v7')
mkdirSync(output, { recursive: true })
const assets = {
  'worker.min.js': 'tesseract.js/dist/worker.min.js',
  'worker.min.js.LICENSE.txt': 'tesseract.js/dist/worker.min.js.LICENSE.txt',
  'tesseract-LICENSE.md': 'tesseract.js/LICENSE.md',
  'core-LICENSE.txt': 'tesseract.js-core/LICENSE',
  'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
  'rus.traineddata.gz': '@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz',
}
for (const suffix of ['', '-simd', '-relaxedsimd']) {
  const name = `tesseract-core${suffix}-lstm.wasm.js`
  assets[name] = `tesseract.js-core/${name}`
}
for (const [name, path] of Object.entries(assets)) {
  copyFileSync(resolve(root, 'node_modules', path), resolve(output, name))
}
