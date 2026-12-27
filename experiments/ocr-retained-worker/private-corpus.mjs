import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, basename } from 'node:path'
import { fields } from './metrics.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fail = message => { throw new Error(`PRIVATE_CORPUS: ${message}`) }
const imageType = (name, data) => {
  if (/\.png$/i.test(name) && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (/\.jpe?g$/i.test(name) && data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg'
  return fail('image must be a PNG or JPEG with matching signature')
}
const scripts = ['ru', 'en', 'mixed']
const conditions = ['clear', 'glare', 'small-print', 'curved', 'low-contrast', 'rotation']

// A manifest is a private local input, not a dataset to publish. Real rights
// and field annotations are operator attestations, not independently verified.
export async function loadPrivateCorpus(manifestPath) {
  const path = await realpath(manifestPath)
  const root = dirname(path)
  if ((await stat(path)).size > 2_000_000) fail('manifest too large')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  if (manifest.version !== 1 || !['real', 'synthetic'].includes(manifest.kind) || !Array.isArray(manifest.labels)) fail('invalid manifest')
  const real = manifest.kind === 'real'
  if (manifest.labels.length < (real ? 50 : 2) || manifest.labels.length > 200) fail('real pilot needs 50–200 distinct labels; synthetic smoke needs 2–200')
  const ids = new Set(), hashes = new Set(), labelKeys = new Set(), routes = new Map(), fixtures = []
  let total = 0
  for (const label of manifest.labels) {
    if (!label || typeof label.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(label.id) || ids.has(label.id)) fail('invalid or duplicate id')
    if (typeof label.labelKey !== 'string' || !label.labelKey.trim() || labelKeys.has(label.labelKey.trim())) fail('duplicate physical label')
    if (real && !['owner-photo', 'permission-granted'].includes(label.permission)) fail('missing explicit photo permission')
    if (!scripts.includes(label.script) || !Array.isArray(label.conditions) || !label.conditions.length || label.conditions.some(c => !conditions.includes(c))) fail('missing script or optical conditions')
    if (typeof label.file !== 'string' || basename(label.file) !== label.file || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:png|jpe?g)$/i.test(label.file)) fail('image must be a local basename')
    const imagePath = await realpath(join(root, label.file))
    if (dirname(imagePath) !== root) fail('image outside corpus directory')
    const info = await stat(imagePath)
    if (!info.isFile() || info.size === 0 || info.size > 20_000_000 || (total += info.size) > 250_000_000) fail('image size budget exceeded')
    const bytes = await readFile(imagePath), sha256 = digest(bytes), mime = imageType(label.file, bytes)
    if (sha256 !== label.sha256 || hashes.has(sha256)) fail('hash mismatch or duplicate image')
    if (typeof label.text !== 'string' || typeof label.textComplete !== 'boolean' || (label.textComplete && !label.text.trim())) fail('explicit transcription completeness required')
    const expected = {}, fieldStates = {}
    if (!label.annotation || Object.keys(label.annotation).length !== fields.length) fail('annotate every field explicitly')
    for (const field of fields) {
      const entry = label.annotation[field]
      if (!entry || !['present', 'absent', 'ambiguous'].includes(entry.state)) fail('invalid field annotation')
      if (entry.state === 'present') {
        if (typeof entry.value !== 'string' || !entry.value.trim()) fail('present field requires exact value')
        expected[field] = entry.value
      } else {
        if (entry.value !== null) fail('absent/ambiguous field must be null')
        expected[field] = null
      }
      fieldStates[field] = entry.state
    }
    if (real && !Object.values(fieldStates).includes('present')) fail('label has no readable key fields')
    ids.add(label.id); hashes.add(sha256); labelKeys.add(label.labelKey.trim())
    const url = `/fixtures/private-${label.id}.${mime === 'image/png' ? 'png' : 'jpg'}`
    routes.set(url, { path: imagePath, sha256, mime })
    fixtures.push({ id: label.id, kind: manifest.kind, url, mime, text: label.text, textComplete: label.textComplete, expected, fieldStates, script: label.script, conditions: [...new Set(label.conditions)] })
  }
  if (real && (!scripts.every(s => fixtures.some(f => f.script === s)) || !['glare','small-print'].every(c => fixtures.some(f => f.conditions.includes(c))))) fail('real corpus must cover ru/en/mixed, glare and small print')
  return { kind: manifest.kind, fixtures, routes, manifestSha256: digest(await readFile(path)) }
}

// Recheck on each GET: never silently benchmark a changed file after intake.
export async function readPrivateImage(entry) {
  const bytes = await readFile(entry.path)
  if (digest(bytes) !== entry.sha256) fail('image changed after intake')
  return bytes
}
