import type {
  BrewLog,
  BrewTaste,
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

  // New Moccamaster, Switch and V60 timer logs record the explicit start selection.
  // Never backfill older imported snapshots.
  if ((log.method === 'moccamaster' || log.method === 'hario-switch' || log.method === 'v60') && log.waterSnapshot !== undefined) {
    put(fields, 'waterSnapshot', { kind: 'user_selected', capturedAtMs, context: 'brew_context' })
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

  const patchValues = patch as unknown as Record<string, unknown>
  const trackedFields = [
    ...USER_SELECTED_FIELDS,
    ...USER_REPORTED_FIELDS,
    ...USER_EDITED_FIELDS,
  ] as readonly string[]
  const hasTrackedChanges = Object.keys(patchValues).some(field => trackedFields.includes(field))
  const existingProvenance = (log as unknown as { provenance?: unknown }).provenance

  // An older client must not reinterpret, replace or downgrade a provenance version it does not know.
  if (
    hasTrackedChanges &&
    existingProvenance !== undefined &&
    (!isRecord(existingProvenance) || existingProvenance.version !== 1)
  ) return log

  const existingProvenanceRecord = isRecord(existingProvenance) && existingProvenance.version === 1
    ? existingProvenance
    : undefined
  const existingFields = existingProvenanceRecord && isRecord(existingProvenanceRecord.fields)
    ? existingProvenanceRecord.fields
    : {}
  const fields = { ...existingFields }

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
  const hasAdditiveTopLevelKeys = existingProvenanceRecord !== undefined &&
    Object.keys(existingProvenanceRecord).some(key => key !== 'version' && key !== 'fields')

  if (Object.keys(fields).length === 0 && !hasAdditiveTopLevelKeys) {
    delete next.provenance
    return next
  }

  return {
    ...next,
    provenance: {
      ...(existingProvenanceRecord ?? {}),
      version: 1,
      fields,
    } as BrewLogProvenanceV1,
  }
}


type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isExactStringTuple(value: unknown, expected: readonly string[]): boolean {
  return Array.isArray(value) &&
    value.length === expected.length &&
    value.every((item, index) => item === expected[index])
}

type SourceKind = BrewLogFieldSourceV1['kind']

const RECIPE_OR_EDIT: readonly SourceKind[] = ['recipe_snapshot', 'user_edited']
const RECIPE_OR_SELECTION: readonly SourceKind[] = ['recipe_snapshot', 'user_selected']

/** docs/architecture/brewlog-provenance-v1.md §3; `estimated` is self-describing and allowed everywhere. */
const FIELD_SOURCE_KINDS: Record<BrewLogProvenanceFieldV1, readonly SourceKind[]> = {
  title: RECIPE_OR_EDIT,
  method: RECIPE_OR_EDIT,
  doseG: RECIPE_OR_EDIT,
  waterG: RECIPE_OR_EDIT,
  tempC: RECIPE_OR_EDIT,
  grind: RECIPE_OR_EDIT,
  steps: RECIPE_OR_EDIT,
  beanId: RECIPE_OR_SELECTION,
  beanRoastDate: RECIPE_OR_SELECTION,
  beanName: ['user_selected'],
  waterTdsBand: ['user_selected'],
  waterSnapshot: ['user_selected'],
  startedAt: ['derived'],
  durationS: ['timer'],
  finalG: ['calculated'],
  rating: ['user_reported'],
  taste: ['user_reported'],
  notes: ['user_reported'],
}

function isValidFieldSource(value: unknown): value is BrewLogFieldSourceV1 {
  if (!isRecord(value) || !isNonEmptyString(value.kind)) return false

  switch (value.kind) {
    case 'recipe_snapshot':
      return isTimestamp(value.capturedAtMs) &&
        isNonEmptyString(value.recipeId) &&
        (value.recipeUpdatedAtMs === undefined || isTimestamp(value.recipeUpdatedAtMs))
    case 'timer':
      return isTimestamp(value.capturedAtMs) && value.clock === 'app_wall_clock'
    case 'derived':
      return isTimestamp(value.calculatedAtMs) &&
        value.operation === 'created_at_minus_duration' &&
        value.version === 1 &&
        isExactStringTuple(value.inputs, ['createdAt', 'durationS'])
    case 'user_selected':
      return isTimestamp(value.capturedAtMs) &&
        (value.context === 'brew_context' || value.context === 'bean_association')
    case 'user_reported':
    case 'user_edited':
      return isTimestamp(value.capturedAtMs)
    case 'calculated':
      return isTimestamp(value.calculatedAtMs) &&
        value.operation === 'last_curve_sample' &&
        value.version === 1 &&
        isExactStringTuple(value.inputs, ['curve'])
    case 'estimated':
      return isTimestamp(value.estimatedAtMs) &&
        isNonEmptyString(value.method) &&
        isNonEmptyString(value.version) &&
        Array.isArray(value.inputs) &&
        value.inputs.every(isNonEmptyString)
    default:
      return false
  }
}

/** Validate known v1 field metadata without interpreting unknown additive field keys. */
function isValidProvenanceV1(value: UnknownRecord, log: BrewLog): boolean {
  if (value.version !== 1) return false
  if (value.fields === undefined) return true
  if (!isRecord(value.fields)) return false

  for (const [field, source] of Object.entries(value.fields)) {
    if (!Object.prototype.hasOwnProperty.call(FIELD_SOURCE_KINDS, field)) continue
    const provenanceField = field as BrewLogProvenanceFieldV1
    if (!isValidFieldSource(source)) return false
    if (source.kind !== 'estimated' && !FIELD_SOURCE_KINDS[provenanceField].includes(source.kind)) {
      return false
    }

    // A v1 operation is provenance for a current value, not just a well-shaped claim.
    // Validate its recorded inputs whenever the corresponding value is present.
    const logValues = log as unknown as Record<string, unknown>
    if (source.kind === 'derived' && provenanceField === 'startedAt') {
      const startedAt = logValues.startedAt
      if (startedAt !== undefined && startedAt !== null) {
        if (
          typeof startedAt !== 'number' || !Number.isFinite(startedAt) ||
          !Number.isFinite(log.createdAt) || !Number.isFinite(log.durationS) ||
          startedAt !== log.createdAt - log.durationS * 1000
        ) return false
      }
    }

    if (source.kind === 'calculated' && provenanceField === 'finalG') {
      const finalG = logValues.finalG
      if (finalG !== undefined && finalG !== null) {
        const lastSample = Array.isArray(log.curve) ? log.curve.at(-1) : undefined
        if (
          typeof finalG !== 'number' || !Number.isFinite(finalG) ||
          !isRecord(lastSample) ||
          typeof lastSample.g !== 'number' || !Number.isFinite(lastSample.g) ||
          finalG !== lastSample.g
        ) return false
      }
    }
  }
  return true
}

/** Selection at brew start is reported, not measured. Legacy and opaque machine rows are not promoted. */
export function hasMoccamasterWaterSelection(log: BrewLog): boolean {
  const provenance = log.provenance
  if (log.method !== 'moccamaster' || log.waterSnapshot === undefined || !isRecord(provenance) || !isValidProvenanceV1(provenance, log)) return false
  const source = provenance.fields?.waterSnapshot
  return source?.kind === 'user_selected' && source.context === 'brew_context' &&
    Number.isSafeInteger(log.createdAt) && log.createdAt > 0 && source.capturedAtMs === log.createdAt &&
    Object.keys(source).length === 3 && ['kind','capturedAtMs','context'].every(key => Object.hasOwn(source,key))
}

/** Switch V5 selection proof; legacy rows stay transient. */
export function hasSwitchWaterSelection(log: BrewLog): boolean {
  const provenance = log.provenance
  if (log.method !== 'hario-switch' || log.waterSnapshot === undefined || !isRecord(provenance) || !isValidProvenanceV1(provenance, log)) return false
  const source = provenance.fields?.waterSnapshot
  return source?.kind === 'user_selected' && source.context === 'brew_context' &&
    Number.isSafeInteger(log.createdAt) && log.createdAt > 0 && source.capturedAtMs === log.createdAt &&
    Object.keys(source).length === 3 && ['kind','capturedAtMs','context'].every(key => Object.hasOwn(source,key))
}

/** V60 sweetness V6 selection proof; legacy rows stay transient. */
export function hasV60SweetnessWaterSelection(log: BrewLog): boolean {
  const provenance = log.provenance
  if (log.method !== 'v60' || log.waterSnapshot === undefined || !isRecord(provenance) || !isValidProvenanceV1(provenance, log)) return false
  const source = provenance.fields?.waterSnapshot
  return source?.kind === 'user_selected' && source.context === 'brew_context' &&
    Number.isSafeInteger(log.createdAt) && log.createdAt > 0 && source.capturedAtMs === log.createdAt &&
    Object.keys(source).length === 3 && ['kind','capturedAtMs','context'].every(key => Object.hasOwn(source,key))
}

/**
 * Returns whether one sensory field is backed by a valid v1 user report.
 * Each field is checked independently; legacy values and unknown future versions
 * remain stored but are never promoted to user-reported evidence.
 */
export function hasUserReportedBrewLogField(
  log: BrewLog,
  field: 'rating' | 'taste' | 'notes',
): boolean {
  const rawProvenance = (log as unknown as { provenance?: unknown }).provenance
  if (!isRecord(rawProvenance) || !isValidProvenanceV1(rawProvenance, log)) return false
  if (!isRecord(rawProvenance.fields)) return false

  const source = rawProvenance.fields[field]
  if (!isRecord(source) || source.kind !== 'user_reported' || !isValidFieldSource(source)) return false

  if (field === 'rating') {
    return typeof log.rating === 'number' &&
      Number.isInteger(log.rating) &&
      Number.isFinite(log.rating) &&
      log.rating >= 1 &&
      log.rating <= 5
  }

  if (field === 'notes') return typeof log.notes === 'string' && log.notes.trim().length > 0

  return log.taste !== undefined &&
    (['sour', 'bitter', 'weak', 'balanced'] as readonly BrewTaste[]).includes(log.taste)
}

/**
 * True only for a valid current v1 calculation from the last saved curve point.
 * Neither this operation nor instrument evidence establishes beverage mass.
 */
export function hasCalculatedBrewLogFinalG(log: BrewLog): boolean {
  if (typeof log.finalG !== 'number' || !Number.isFinite(log.finalG)) return false
  const rawProvenance = (log as unknown as { provenance?: unknown }).provenance
  if (!isRecord(rawProvenance) || !isValidProvenanceV1(rawProvenance, log)) return false
  if (!isRecord(rawProvenance.fields)) return false
  const source = rawProvenance.fields.finalG
  if (!isRecord(source) || source.kind !== 'calculated') return false

  const last = Array.isArray(log.curve) ? log.curve.at(-1) : undefined
  return isRecord(last) &&
    typeof last.t === 'number' && Number.isFinite(last.t) && last.t >= 0 &&
    typeof last.g === 'number' && Number.isFinite(last.g) && last.g === log.finalG
}

function isValidWeightSampleEvidenceV1(value: UnknownRecord, sampleG: unknown): boolean {
  if (value.version !== 1 || value.kind !== 'instrument_reading' || !isRecord(value.instrument)) {
    return false
  }

  const instrument = value.instrument
  return instrument.type === 'scale' &&
    instrument.transport === 'web_bluetooth' &&
    isNonEmptyString(instrument.driverId) &&
    (instrument.driverLabel === undefined || isNonEmptyString(instrument.driverLabel)) &&
    value.sourceUnit === 'г' &&
    typeof value.deviceValueG === 'number' && Number.isFinite(value.deviceValueG) &&
    typeof value.siteTareOffsetG === 'number' && Number.isFinite(value.siteTareOffsetG) &&
    typeof sampleG === 'number' && Number.isFinite(sampleG) &&
    sampleG === Math.round((value.deviceValueG - value.siteTareOffsetG) * 10) / 10 &&
    typeof value.deviceStable === 'boolean' &&
    isTimestamp(value.receivedAtMs)
}

/**
 * Validate known v1 provenance at persistence boundaries.
 * Unknown future versions are left byte-for-byte opaque; invalid v1 field metadata
 * is removed without dropping the BrewLog itself. A bad point's evidence is
 * stripped independently, leaving its timer coordinate and gram value intact.
 */
export function sanitizeBrewLogProvenance(log: BrewLog): BrewLog {
  let result = log
  const rawProvenance = (log as unknown as { provenance?: unknown }).provenance

  if (rawProvenance !== undefined) {
    const hasVersion = isRecord(rawProvenance) &&
      Object.prototype.hasOwnProperty.call(rawProvenance, 'version')
    const isUnknownVersion = hasVersion && rawProvenance.version !== 1
    const isInvalidKnownVersion = !isRecord(rawProvenance) ||
      !hasVersion ||
      (rawProvenance.version === 1 && !isValidProvenanceV1(rawProvenance, log))

    if (!isUnknownVersion && isInvalidKnownVersion) {
      const { provenance: _invalid, ...clean } = result as BrewLog & { provenance?: unknown }
      result = clean
    } else if (
      isRecord(rawProvenance) &&
      rawProvenance.version === 1 &&
      isRecord(rawProvenance.fields)
    ) {
      const fields = { ...rawProvenance.fields }
      let fieldsChanged = false
      const logValues = log as unknown as Record<string, unknown>
      for (const field of Object.keys(FIELD_SOURCE_KINDS) as BrewLogProvenanceFieldV1[]) {
        if (!Object.prototype.hasOwnProperty.call(fields, field)) continue
        if (logValues[field] !== undefined && logValues[field] !== null) continue
        delete fields[field]
        fieldsChanged = true
      }
      if (fieldsChanged) {
        result = {
          ...result,
          provenance: { ...rawProvenance, fields } as unknown as BrewLogProvenanceV1,
        }
      }
    }
  }

  if (!Array.isArray(result.curve)) return result

  let changed = false
  const curve = result.curve.map(sample => {
    if (!isRecord(sample) || !Object.prototype.hasOwnProperty.call(sample, 'evidence')) return sample
    const evidence = sample.evidence

    // Future evidence versions are opaque and retained; unknown or malformed v1 data is dropped.
    const hasVersion = isRecord(evidence) &&
      Object.prototype.hasOwnProperty.call(evidence, 'version')
    if (hasVersion && evidence.version !== 1) return sample
    if (isRecord(evidence) && isValidWeightSampleEvidenceV1(evidence, sample.g)) return sample

    changed = true
    const { evidence: _invalid, ...clean } = sample
    return clean
  })

  return changed ? { ...result, curve } : result
}
