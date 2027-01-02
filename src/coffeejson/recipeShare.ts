import type { Recipe } from '../types'
import { moccamasterModeForPlan, moccamasterNotes } from '../moccamasterPlan'
import { COFFEEJSON_VERSION, METHOD_OUT } from './coffeejson'
import { MAX_BYTES } from './sharePreview'

export type SharedRecipe = Pick<Recipe, 'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'steps'>

const grams = (value: number) => ({ value, unit: 'gram' })
const positive = (n: number) => Number.isFinite(n) && n > 0
function invalid(): never { throw new Error('Проверьте название, метод, дозу, воду, температуру и шаги рецепта.') }

// Historical starters can carry a generated personal score even after a repeat.
export function publicTitle(title: string) {
  if (typeof title !== 'string') return ''
  return title.replace(/ · проверенный ориентир · [0-9.,]+\/5/g, '')
}

// This is the entire link allowlist. File export also emits id, grinder and
// note → instruction, and can infer actions from notes. Never spread a Recipe here.
export function publicDocument(plan: SharedRecipe) {
  const { title, method, doseG, waterG, tempC, steps } = plan
  if (!publicTitle(title).trim() || typeof method !== 'string' ||
      !Object.hasOwn(METHOD_OUT, method) || !positive(doseG) || !positive(waterG) ||
      !positive(tempC) || tempC > 100 || !Array.isArray(steps) || !steps.length) invalid()
  const mapped = METHOD_OUT[method]
  let seconds = 0
  let previous = 0
  const timeline = steps.map(({ duration, pourTo, valve }) => {
    if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isFinite(pourTo) ||
        pourTo < previous || pourTo > waterG || (valve !== undefined &&
        (method !== 'hario-switch' || (valve !== 'open' && valve !== 'closed')))) invalid()
    const kind = pourTo === previous ? 'wait' : 'pour'
    const step = { kind, at_s: seconds, to_water: grams(pourTo) }
    previous = pourTo
    seconds += duration
    return step
  })
  if (previous !== waterG || !Number.isSafeInteger(seconds)) invalid()
  const machineMode = method === 'moccamaster' ? moccamasterModeForPlan(steps, waterG) : undefined
  return { coffeejson: COFFEEJSON_VERSION, recipes: [{
    title: publicTitle(title), method: mapped.method, ...(mapped.brewer && { brewer: { id: mapped.brewer } }),
    coffee: grams(doseG), water: grams(waterG), water_temp: { value: tempC, unit: 'celsius' },
    steps: timeline, finish_s: seconds,
    ...(method === 'hario-switch' && { ext: { 'org.brewmate': { switch_valves: steps.map(s => s.valve ?? null) } } }),
    ...(machineMode && { ext: { 'org.brewmate': { moccamaster_mode: machineMode } } }),
  }] }
}

// Only accept our canonical single-recipe fragment. General CoffeeJSON query
// links remain read-only. Re-encoding checks units, time origin and extra fields.
export function readSharedRecipe(original: string): SharedRecipe {
  const doc: ReturnType<typeof publicDocument> = JSON.parse(original)
  const [r] = doc.recipes
  const method = Object.keys(METHOD_OUT).find(key => {
    const m = METHOD_OUT[key]
    return m.method === r.method && m.brewer === r.brewer?.id
  })
  if (!method) invalid()
  const ext = r.ext?.['org.brewmate']
  const mode = ext && 'moccamaster_mode' in ext ? ext.moccamaster_mode : undefined
  if (mode !== undefined && (method !== 'moccamaster' || (mode !== 'standard' && mode !== 'manual-prewet'))) invalid()
  const notes = mode ? moccamasterNotes(mode) : []
  const plan = {
    title: r.title, method, doseG: r.coffee.value, waterG: r.water.value, tempC: r.water_temp.value,
    steps: r.steps.map((step, i) => {
      const valve = method === 'hario-switch' && ext && 'switch_valves' in ext ? ext.switch_valves?.[i] : undefined
      return {
        duration: (r.steps[i + 1]?.at_s ?? r.finish_s) - step.at_s,
        pourTo: step.to_water.value, ...(valve && { valve }), ...(notes[i] && { note: notes[i] }),
      }
    }),
  }
  if (JSON.stringify(publicDocument(plan)) !== original) invalid()
  return plan
}

export async function recipeLink(plan: SharedRecipe, origin: string) {
  const bytes = new TextEncoder().encode(JSON.stringify(publicDocument(plan)))
  if (bytes.length > MAX_BYTES) throw new Error('Рецепт слишком большой для ссылки.')
  let payload = bytes
  if (typeof CompressionStream !== 'undefined') {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
    if (compressed.length < bytes.length) payload = compressed
  }
  const data = btoa(String.fromCharCode(...payload)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  return origin + '/r#d=' + data
}
