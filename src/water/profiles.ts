export type WaterProfile = {
  id: string
  name: string
  gh?: number
  alkalinity?: number
  tds?: number
  source?: string
}

export function supportsCupWater(method: string) {
  return method === 'v60' || method === 'hario-switch'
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

function validate(rows: unknown): WaterProfile[] {
  const seen = new Set<string>()
  if (!Array.isArray(rows)) throw new Error('Не удалось прочитать список профилей воды.')
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id.trim() || seen.has(row.id) ||
        typeof row.name !== 'string' || !row.name.trim() ||
        (row.source !== undefined && typeof row.source !== 'string') ||
        [row.gh, row.alkalinity, row.tds].some(x => x !== undefined && (!Number.isFinite(x) || x < 0))) {
      throw new Error('Проверь данные профилей воды. Список не изменён.')
    }
    seen.add(row.id)
  }
  return rows
}

export function waterProfilesFrom(raw: unknown) {
  return raw && typeof raw === 'object' && 'waterProfiles' in raw ? validate(raw.waterProfiles) : []
}

export function mergeWaterProfiles(current: WaterProfile[], incoming: WaterProfile[]) {
  const existing = new Set(current.map(p => p.id))
  return [...current, ...incoming.filter(p => !existing.has(p.id))]
}

export function loadWaterProfiles(storage: Pick<Storage, 'getItem'> = localStorage) {
  const raw = storage.getItem(WATER_KEY)
  return raw === null ? [] : validate(JSON.parse(raw))
}

export function saveWaterProfiles(previous: WaterProfile[], next: WaterProfile[],
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  if (JSON.stringify(loadWaterProfiles(storage)) !== JSON.stringify(previous)) {
    throw new Error('Профили воды изменились в другой вкладке. Обнови страницу перед сохранением.')
  }
  storage.setItem(WATER_KEY, JSON.stringify(validate(next)))
}

// A cup records what was selected, without the mutable profile ID or private source note.
export type WaterSnapshot = Pick<WaterProfile, 'name' | 'gh' | 'alkalinity' | 'tds'>

export function waterSnapshot(value: unknown): WaterSnapshot | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const row = value as Record<string, unknown>
  const name = row.name
  if (typeof name !== 'string' || !name.trim()) return
  const result: WaterSnapshot = { name }
  for (const key of ['gh', 'alkalinity', 'tds'] as const) {
    const amount = row[key]
    if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) {
      result[key] = amount
    }
  }
  return result
}

// A changed label or a difference on a jointly recorded axis is evidence of a changed record, not chemistry.
export function recordedWaterDiffers(a: WaterSnapshot, b: WaterSnapshot): boolean {
  return a.name !== b.name || (['gh', 'alkalinity', 'tds'] as const).some(key =>
    a[key] !== undefined && b[key] !== undefined && a[key] !== b[key])
}

export function describeWater(value: unknown) {
  const water = waterSnapshot(value)
  if (!water) return 'не указана'
  const { name, gh, alkalinity, tds } = water
  return [
    name,
    gh === undefined ? undefined : `GH ${gh} мг/л CaCO₃`,
    alkalinity === undefined ? undefined : `Щёлочность ${alkalinity} мг/л CaCO₃`,
    tds === undefined ? undefined : `TDS ${tds} мг/л`,
  ].filter(Boolean).join(' · ')
}
