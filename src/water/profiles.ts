import { mixWater } from './concentrates'
import { massMixRecipe, massMixComposition, type MassMixRecipe } from './massMix'

/** One stock bottle as it was measured into a saved mix, frozen at calculation time. */
export type MixRecipePart = {
  name: string
  axis: 'gh' | 'alkalinity'
  concentration: number
  ml: number
}

/**
 * The making of a saved mix: the base water, the finished volume and what was
 * measured from each bottle. It is a snapshot, never recomputed from the
 * current bottles, and copied into the selected water snapshot.
 */
export type MixRecipe = {
  finalMl: number
  base: { gh?: number; alkalinity?: number }
  parts: MixRecipePart[]
}

export type WaterProfile = {
  id: string
  name: string
  gh?: number
  alkalinity?: number
  tds?: number
  source?: string
  mix?: MixRecipe
  /** Mass-basis profile: concentrations in mg/kg as CaCO3, doses in g. Never stored in the mg/L fields. */
  unit?: 'mass'
  ghMgKg?: number
  alkalinityMgKg?: number
  massMix?: MassMixRecipe
}

export function supportsCupWater(method: string) {
  return method === 'v60' || method === 'hario-switch'
}

// A machine recipe can carry planned water without recording actual cup water.
export function supportsWaterPlan(method: string) {
  return supportsCupWater(method) || method === 'moccamaster'
}

export const WATER_KEY = 'brewmate.water-profiles.v1'

export const SIMPLE_WATER_OPTIONS = [
  ['bottled', 'Бутилированная без газа'], ['filter', 'Из фильтра'], ['blend', 'Своя смесь'],
] as const

export function parseAmount(text: string): number | undefined {
  const cleaned = text.trim().replace(',', '.')
  if (!cleaned) return undefined
  const value = Number(cleaned)
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned) || !Number.isFinite(value) ||
    (value === 0 && /[1-9]/.test(cleaned))) throw new Error('Введи неотрицательное число или оставь поле пустым.')
  return value
}

const nonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** A saved mix is either absent (older profile) or complete; partial data is rejected, never zero-filled. */
function mixRecipe(value: unknown): MixRecipe | undefined {
  if (value === undefined) return
  const fail = (): never => { throw new Error('Проверь данные профилей воды. Список не изменён.') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
  const row = value as Record<string, unknown>
  const finalMl = nonNegative(row.finalMl) && row.finalMl !== 0 ? row.finalMl : fail()
  const base = row.base && typeof row.base === 'object' && !Array.isArray(row.base)
    ? row.base as Record<string, unknown> : fail()
  const parts = Array.isArray(row.parts) && row.parts.length ? row.parts : fail()
  if ([base.gh, base.alkalinity].some(x => x !== undefined && !nonNegative(x))) fail()
  for (const part of parts) {
    if (!part || typeof part !== 'object' ||
      typeof (part as MixRecipePart).name !== 'string' || !(part as MixRecipePart).name.trim() ||
      ((part as MixRecipePart).axis !== 'gh' && (part as MixRecipePart).axis !== 'alkalinity') ||
      !nonNegative((part as MixRecipePart).concentration) ||
      !nonNegative((part as MixRecipePart).ml) || (part as MixRecipePart).ml === 0) fail()
  }
  const totalMl = parts.reduce((sum, part) => sum + (part as MixRecipePart).ml, 0)
  if (!Number.isFinite(totalMl) || totalMl > finalMl) fail()
  return {
    finalMl,
    base: {
      ...(base.gh !== undefined ? { gh: base.gh as number } : {}),
      ...(base.alkalinity !== undefined ? { alkalinity: base.alkalinity as number } : {}),
    },
    parts: parts.map(({ name, axis, concentration, ml }: MixRecipePart) => ({ name, axis, concentration, ml })),
  }
}

function profileFields(row: unknown): WaterProfile {
  const profile = row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : undefined
  if (!profile || typeof profile.id !== 'string' || !profile.id.trim() ||
      typeof profile.name !== 'string' || !profile.name.trim() ||
      (profile.source !== undefined && typeof profile.source !== 'string') ||
      [profile.gh, profile.alkalinity, profile.tds].some(x => x !== undefined && (!Number.isFinite(x) || (x as number) < 0))) {
    throw new Error('Проверь данные профилей воды. Список не изменён.')
  }
  const mass = profile.unit === 'mass'
  if (profile.unit !== undefined && !mass) throw new Error('Проверь данные профилей воды. Список не изменён.')
  if ([profile.ghMgKg, profile.alkalinityMgKg].some(x => x !== undefined && (!Number.isFinite(x) || (x as number) < 0))) {
    throw new Error('Проверь данные профилей воды. Список не изменён.')
  }
  if (mass) {
    if (profile.gh !== undefined || profile.alkalinity !== undefined || profile.tds !== undefined || profile.mix !== undefined) {
      throw new Error('Проверь данные профилей воды. Список не изменён.')
    }
  } else if (profile.ghMgKg !== undefined || profile.alkalinityMgKg !== undefined || profile.massMix !== undefined) {
    throw new Error('Проверь данные профилей воды. Список не изменён.')
  }
  return profile as WaterProfile
}

function validate(rows: unknown): WaterProfile[] {
  const seen = new Set<string>()
  if (!Array.isArray(rows)) throw new Error('Не удалось прочитать список профилей воды.')
  for (const row of rows) {
    profileFields(row)
    if (seen.has(row.id)) throw new Error('Проверь данные профилей воды. Список не изменён.')
    mixRecipe(row.mix)
    massMixRecipe(row.massMix)
    seen.add(row.id)
  }
  return rows
}

/**
 * An external file is all-or-nothing: one damaged recipe rejects the whole water list
 * before anything is written locally.
 */
export function waterProfilesFrom(raw: unknown) {
  return raw && typeof raw === 'object' && 'waterProfiles' in raw ? validate(raw.waterProfiles) : []
}

/**
 * Local read: a damaged optional mix is dropped and reported, never shown as a working
 * recipe, while the profile itself stays usable and exportable. Never writes storage.
 */
export function readLocalWaterProfiles(storage: Pick<Storage, 'getItem'> = localStorage): {
  profiles: WaterProfile[]
  mixUnavailable: string[]
} {
  const raw = storage.getItem(WATER_KEY)
  if (raw === null) return { profiles: [], mixUnavailable: [] }
  const rows: unknown = JSON.parse(raw)
  if (!Array.isArray(rows)) throw new Error('Не удалось прочитать список профилей воды.')
  const mixUnavailable: string[] = []
  const seen = new Set<string>()
  const profiles = rows.map(row => {
    const profile = profileFields(row)
    if (seen.has(profile.id)) throw new Error('Проверь данные профилей воды. Список не изменён.')
    seen.add(profile.id)
    let out = profile
    if (profile.mix !== undefined) {
      try { out = { ...out, mix: mixRecipe(profile.mix) } }
      catch { const { mix: _damaged, ...rest } = out; out = rest; mixUnavailable.push(profile.id) }
    }
    if (profile.massMix !== undefined) {
      try { out = { ...out, massMix: massMixRecipe(profile.massMix) } }
      catch { const { massMix: _damagedMass, ...rest } = out; out = rest; if (!mixUnavailable.includes(profile.id)) mixUnavailable.push(profile.id) }
    }
    return out
  })
  return { profiles, mixUnavailable }
}

export function mergeWaterProfiles(current: WaterProfile[], incoming: WaterProfile[]) {
  const existing = new Set(current.map(p => p.id))
  return [...current, ...incoming.filter(p => !existing.has(p.id))]
}

export function loadWaterProfiles(storage: Pick<Storage, 'getItem'> = localStorage) {
  return readLocalWaterProfiles(storage).profiles
}

export function saveWaterProfiles(previous: WaterProfile[], next: WaterProfile[],
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  if (JSON.stringify(loadWaterProfiles(storage)) !== JSON.stringify(previous)) {
    throw new Error('Профили воды изменились в другой вкладке. Обнови страницу перед сохранением.')
  }
  storage.setItem(WATER_KEY, JSON.stringify(validate(next)))
}

/** Evaluate the frozen volume instructions using the same existing calculation as snapshots. */
function volumeMixFinal(mix: MixRecipe) {
  return mixWater(mix.finalMl, mix.base, mix.parts.map(({ ml, axis, concentration }) => ({
    ml, stock: { gh: 0, alkalinity: 0, [axis]: concentration },
  }))).final
}

/** Only a jointly known, different axis proves a discrepancy. Unknown is not zero or a mismatch. */
export function volumeMixDiffers(profile: Pick<WaterProfile, 'gh' | 'alkalinity' | 'mix'>): boolean {
  if (!profile.mix) return false
  try {
    const final = volumeMixFinal(profile.mix)
    return (['gh', 'alkalinity'] as const).some(axis =>
      profile[axis] !== undefined && final[axis] !== undefined && profile[axis] !== final[axis])
  } catch { return false }
}

/** As with volume instructions, only a jointly known, different mass axis proves a discrepancy. */
export function massMixDiffers(profile: Pick<WaterProfile, 'ghMgKg' | 'alkalinityMgKg' | 'massMix'>): boolean {
  try {
    const mix = massMixRecipe(profile.massMix)
    if (!mix) return false
    const { final } = massMixComposition(mix)
    return (['gh', 'alkalinity'] as const).some(axis => {
      const recorded = axis === 'gh' ? profile.ghMgKg : profile.alkalinityMgKg
      return nonNegative(recorded) && final[axis] !== undefined && recorded !== final[axis]
    })
  } catch { return false }
}

// A cup records what was selected, without the mutable profile ID or private source note.
export type WaterSnapshot = Pick<WaterProfile, 'name' | 'gh' | 'alkalinity' | 'tds' | 'mix' | 'unit' | 'ghMgKg' | 'alkalinityMgKg' | 'massMix'>

export function waterSnapshot(value: unknown): WaterSnapshot | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const row = value as Record<string, unknown>
  const name = row.name
  if (typeof name !== 'string' || !name.trim()) return
  const result: WaterSnapshot = { name }
  const massBased = row.unit === 'mass'
  const values = massBased ? ['ghMgKg', 'alkalinityMgKg'] as const : ['gh', 'alkalinity', 'tds'] as const
  for (const key of values) {
    const amount = row[key]
    if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) {
      result[key] = amount
    }
  }
  if (massBased) result.unit = 'mass'
  // The profile can be edited after calculation. Verify its embedded instructions
  // against the original axes only, never look for a similar profile or bottle.
  if (!massBased && row.mix !== undefined) {
    try {
      const mix = mixRecipe(row.mix)
      if (mix) {
        const final = volumeMixFinal(mix)
        if ((final.gh !== undefined || final.alkalinity !== undefined) &&
            final.gh === row.gh && final.alkalinity === row.alkalinity) result.mix = mix
      }
    } catch { /* Invalid optional instructions must not hide a usable water record. */ }
  }
  if (massBased && row.massMix !== undefined) {
    try {
      const mass = massMixRecipe(row.massMix)
      if (mass) {
        const { final } = massMixComposition(mass)
        if ((final.gh !== undefined || final.alkalinity !== undefined) &&
            final.gh === row.ghMgKg && final.alkalinity === row.alkalinityMgKg) result.massMix = mass
      }
    } catch { /* Invalid optional mass instructions must not hide a usable water record. */ }
  }
  return result
}

// A changed label or a difference on a jointly recorded axis is evidence of a changed record, not chemistry.
export function recordedWaterDiffers(a: WaterSnapshot, b: WaterSnapshot): boolean {
  if ((a.unit ?? 'volume') !== (b.unit ?? 'volume')) return true
  return a.name !== b.name || (['gh', 'alkalinity', 'tds', 'ghMgKg', 'alkalinityMgKg'] as const).some(key =>
    a[key] !== undefined && b[key] !== undefined && a[key] !== b[key])
}

export function describeWater(value: unknown) {
  const water = waterSnapshot(value)
  if (!water) return 'не указана'
  const { name, gh, alkalinity, tds, ghMgKg, alkalinityMgKg, unit } = water
  const mass = unit === 'mass'
  return [
    name,
    gh === undefined ? undefined : `GH ${gh} мг/л CaCO₃`,
    alkalinity === undefined ? undefined : `Щёлочность ${alkalinity} мг/л CaCO₃`,
    ghMgKg === undefined ? undefined : `GH ${ghMgKg} мг/кг CaCO₃`,
    alkalinityMgKg === undefined ? undefined : `Щёлочность ${alkalinityMgKg} мг/кг CaCO₃`,
    tds === undefined ? undefined : `TDS ${tds} мг/л`,
    mass ? 'по массе' : undefined,
  ].filter(Boolean).join(' · ')
}
