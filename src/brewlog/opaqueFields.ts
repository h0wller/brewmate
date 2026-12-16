type Shape = true | { readonly [key: string]: Shape } | readonly [Shape]
type JsonObject = Record<string, unknown>
const object = (value: unknown): JsonObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined

const source = {
  kind: true, capturedAtMs: true, recipeId: true, recipeUpdatedAtMs: true,
  clock: true, calculatedAtMs: true, operation: true, version: true,
  inputs: [true], context: true, estimatedAtMs: true, method: true,
} as const
const grind = { setting: true, size: true, grinder: { id: true, label: true } } as const
const cup: Shape = {
  id: true, recipeId: true, title: true, method: true, doseG: true, waterG: true, tempC: true,
  beanId: true, beanName: true, beanRoastDate: true, waterTdsBand: true,
  startedAt: true, durationS: true, finalG: true, rating: true, taste: true, notes: true,
  createdAt: true, updatedAt: true, grind,
  steps: [{ duration: true, pourTo: true, note: true }],
  reference: { sourceLogId: true, sourceRating: true },
  trial: { sourceLogId: true, variable: true, baselineTaste: true },
  provenance: { version: true, fields: {
    title: source, method: source, doseG: source, waterG: source, tempC: source,
    grind: source, steps: source, beanId: source, beanName: source, beanRoastDate: source,
    waterTdsBand: source, startedAt: source, durationS: source, finalG: source,
    rating: source, taste: source, notes: source,
  } },
  curve: [{ t: true, g: true, evidence: {
    version: true, kind: true, sourceUnit: true, deviceValueG: true,
    siteTareOffsetG: true, deviceStable: true, receivedAtMs: true,
    instrument: { type: true, transport: true, driverId: true, driverLabel: true },
  } }],
}

// JSON equality for opaque subtrees. Key order is not data; array order is.
function sameOpaque(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameOpaque(value, b[i]))
  const left = object(a), right = object(b)
  return !!left && !!right && Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(key => Object.hasOwn(right, key) && sameOpaque(left[key], right[key]))
}

function retains(source: unknown, winner: unknown, shape: Shape): boolean {
  if (shape === true) return true
  if (Array.isArray(shape)) {
    return !Array.isArray(source) || source.every((value, i) =>
      retains(value, Array.isArray(winner) ? winner[i] : undefined, shape[0]))
  }
  const value = object(source)
  if (!value) return true
  const kept = object(winner)
  const fields = shape as Readonly<Record<string, Shape>>
  return Object.entries(value).every(([key, child]) => child === undefined ||
    (Object.hasOwn(fields, key)
      ? retains(child, kept && Object.hasOwn(kept, key) ? kept[key] : undefined, fields[key])
      : !!kept && Object.hasOwn(kept, key) && sameOpaque(child, kept[key])))
}

export const retainsOpaqueCupFields = (source: unknown, winner: unknown) => retains(source, winner, cup)
export const hasOpaqueGrindFields = (source: unknown) => !retains(source, undefined, grind)
