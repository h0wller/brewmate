import type {
  BrewLog,
  BrewLogFieldSourceV1,
  BrewLogProvenanceFieldV1,
  BrewLogProvenanceV1,
} from '../types'

const RECIPE_FIELDS = [
  'title', 'method', 'doseG', 'waterG', 'tempC', 'grind', 'steps', 'beanId', 'beanRoastDate',
] as const satisfies readonly BrewLogProvenanceFieldV1[]

const USER_SELECTED_FIELDS = [
  'beanId', 'beanName', 'beanRoastDate', 'waterTdsBand',
] as const satisfies readonly BrewLogProvenanceFieldV1[]

const USER_REPORTED_FIELDS = ['rating', 'taste', 'notes'] as const
const USER_EDITED_FIELDS = ['title', 'method', 'doseG', 'waterG', 'tempC', 'grind', 'steps'] as const

function validTime(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function put(
  fields: Partial<Record<BrewLogProvenanceFieldV1, BrewLogFieldSourceV1>>,
  field: BrewLogProvenanceFieldV1,
  source: BrewLogFieldSourceV1,
): void {
  fields[field] = source
}

/**
 * Capture provenance for the values copied into a new BrewLog.
 * Missing optional fields stay absent instead of receiving invented sources.
 */
export function createBrewLogProvenance(log: BrewLog, capturedAtMs: number): BrewLogProvenanceV1 {
  if (!validTime(capturedAtMs)) throw new RangeError('capturedAtMs must be a finite non-negative timestamp')

  const fields: Partial<Record<BrewLogProvenanceFieldV1, BrewLogFieldSourceV1>> = {}
  const recipeId = log.recipeId?.trim()

  if (recipeId) {
    const snapshot: BrewLogFieldSourceV1 = {
      kind: 'recipe_snapshot',
      capturedAtMs,
      recipeId,
    }

    for (const field of RECIPE_FIELDS) {
      const value = log[field]
      if (value !== undefined) put(fields, field, snapshot)
    }
  }

  if (log.beanName) {
    put(fields, 'beanName', {
      kind: 'user_selected',
      capturedAtMs,
      context: 'bean_association',
    })
  }

  if (log.waterTdsBand !== undefined) {
    put(fields, 'waterTdsBand', {
      kind: 'user_selected',
      capturedAtMs,
      context: 'brew_context',
    })
  }

  if (validTime(log.durationS)) {
    put(fields, 'durationS', {
      kind: 'timer',
      capturedAtMs,
      clock: 'app_wall_clock',
    })
  }

  const expectedStartedAt = log.createdAt - log.durationS * 1000
  if (
    validTime(log.createdAt) &&
    validTime(log.durationS) &&
    Number.isFinite(log.startedAt) &&
    log.startedAt === expectedStartedAt
  ) {
    put(fields, 'startedAt', {
      kind: 'derived',
      calculatedAtMs: capturedAtMs,
      operation: 'created_at_minus_duration',
      version: 1,
      inputs: ['createdAt', 'durationS'],
    })
  }

  const lastSample = log.curve?.at(-1)
  if (
    lastSample &&
    Number.isFinite(lastSample.g) &&
    Number.isFinite(log.finalG) &&
    log.finalG === lastSample.g
  ) {
    put(fields, 'finalG', {
      kind: 'calculated',
      calculatedAtMs: capturedAtMs,
      operation: 'last_curve_sample',
      version: 1,
      inputs: ['curve'],
    })
  }

  return { version: 1, fields }
}

/**
 * Update field values and their current provenance in one immutable BrewLog
 * update. No previous values or edit events are retained.
 */
export function updateBrewLogWithProvenance(
  log: BrewLog,
  patch: Partial<BrewLog>,
  capturedAtMs = Date.now(),
): BrewLog {
  if (!validTime(capturedAtMs)) throw new RangeError('capturedAtMs must be a finite non-negative timestamp')

  const fields = { ...(log.provenance?.fields ?? {}) }
  const patchValues = patch as Record<string, unknown>

  for (const field of Object.keys(patchValues)) {
    const value = patchValues[field]
    const provenanceField = field as BrewLogProvenanceFieldV1
    const selected = (USER_SELECTED_FIELDS as readonly string[]).includes(field)
    const reported = (USER_REPORTED_FIELDS as readonly string[]).includes(field)
    const edited = (USER_EDITED_FIELDS as readonly string[]).includes(field)

    if (!selected && !reported && !edited) continue

    const cleared = value === undefined || value === null ||
      (field === 'notes' && typeof value === 'string' && value.trim() === '')

    if (cleared) {
      delete fields[provenanceField]
      continue
    }

    let source: BrewLogFieldSourceV1
    if (selected) {
      source = {
        kind: 'user_selected',
        capturedAtMs,
        context: field === 'waterTdsBand' ? 'brew_context' : 'bean_association',
      }
    } else if (reported) {
      source = { kind: 'user_reported', capturedAtMs }
    } else {
      source = { kind: 'user_edited', capturedAtMs }
    }

    put(fields, provenanceField, source)
  }

  const next = { ...log, ...patch }
  if (Object.keys(fields).length === 0) {
    const { provenance: _provenance, ...withoutProvenance } = next
    return withoutProvenance
  }

  return {
    ...next,
    provenance: { version: 1, fields },
  }
}
