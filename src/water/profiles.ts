export type WaterProfile = {
  id: string
  name: string
  gh?: number
  alkalinity?: number
  tds?: number
  source?: string
}

export const WATER_KEY = 'brewmate.water-profiles.v1'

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
