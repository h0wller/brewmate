import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

type Entry = { bytes:number; sha256:string }
type Model = { 'inference.onnx':string|null; 'inference.yml':string|null; tarSha256:string|null }

export function paddleAssets(): Plugin {
  return {
    name:'paddle-local-experiment',
    apply:'build',
    buildStart() {
      const root = process.env.BM_PADDLE_ASSETS
      if (!root) throw new Error('BM_PADDLE_ASSETS required for experimental OCR')
      const read = (dir:string, file:string) => JSON.parse(readFileSync(join(dir,file),'utf8'))
      // The trust anchor lives in source control, never in the supplied directory.
      const pins = import.meta.dirname
      const runtime:Record<string, Entry> = read(pins,'runtime.lock.json')
      const models:Record<string, Model> = read(pins,'models.lock.json')
      const manifest:Record<string, Entry> = read(root,'manifest.json')
      const files = new Map(Object.entries(runtime).map(([name,entry])=>[name,entry.sha256]))
      for (const key of ['PP-OCRv5_mobile_det_onnx','cyrillic_PP-OCRv5_mobile_rec_onnx']) {
        const model = models[key]
        if (!model?.tarSha256 || !model['inference.onnx'] || !model['inference.yml']) {
          throw new Error('Unreviewed Paddle model pins: '+key)
        }
        files.set('models/'+key+'.tar',model.tarSha256)
      }
      if (files.size!==Object.keys(manifest).length) throw new Error('Unexpected Paddle manifest entries')
      for (const [name,pin] of files) {
        const entry = manifest[name]
        if (!entry || entry.sha256!==pin) throw new Error('Unpinned Paddle entry: '+name)
        const source = readFileSync(join(root,name))
        if (source.length!==entry.bytes || createHash('sha256').update(source).digest('hex')!==pin) {
          throw new Error('Paddle checksum mismatch: '+name)
        }
        // Vite writes the verified bytes to its resolved output, including --outDir.
        this.emitFile({type:'asset',fileName:'local-ocr/paddle-rd-v1/'+name,source})
      }
    },
  }
}
