import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(root, 'public/local-ocr/v7')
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
// The two byte-identical distributed weights were matched to naptha/tessdata
// commit 806cd9adc8c6e8abc11c782db1818c990576bebc. Do not silently change
// the weights underneath this provenance or the existing v7 cache URL.
const weightHashes = {
  'eng.traineddata.gz': '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91',
  'rus.traineddata.gz': 'f51f5edc992249ff9b70a227b22f242dfa47b2b1bbc7ae0ea74908640c101f6a',
}
for (const [name, expected] of Object.entries(weightHashes)) {
  const actual = createHash('sha256').update(readFileSync(resolve(root, 'node_modules', assets[name]))).digest('hex')
  if (actual !== expected) throw new Error(`OCR ${name} does not match recorded tessdata provenance; verify new asset set before distribution`)
}
mkdirSync(output, { recursive: true })
copyFileSync(resolve(root, 'docs/licenses/tessdata/LICENSE.txt'), resolve(output, 'tessdata-LICENSE.txt'))
for (const [name, path] of Object.entries(assets)) {
  copyFileSync(resolve(root, 'node_modules', path), resolve(output, name))
}
