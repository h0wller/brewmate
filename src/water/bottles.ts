import { concentrateSalts, saltAxis, stockFromSalt, type ConcentrateSalt, type WaterAxes } from './concentrates'

export type ConcentrateAxis = 'gh' | 'alkalinity'

/**
 * One prepared stock bottle, recorded once. A bottle is either made from a
 * known salt form (mass + finished volume) or has a known concentration for
 * its axis in mg/L as CaCO3. The concentration of a salt bottle is always
 * derived, never stored, so there is no second source of truth.
 */
export type ConcentrateBottle =
  | {
      id: string; name: string; axis: ConcentrateAxis
      salt: ConcentrateSalt; massG: number; finalMl: number; purity?: number
      source?: string; preparedOn?: string
    }
  | {
      id: string; name: string; axis: ConcentrateAxis
      concentration: number
      source?: string; preparedOn?: string
    }

export const BOTTLES_KEY = 'brewmate.water-concentrates.v1'

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

function validate(rows: unknown): ConcentrateBottle[] {
  const seen = new Set<string>()
  if (!Array.isArray(rows)) throw new Error('Не удалось прочитать список концентратов.')
  for (const row of rows) {
    const fail = () => { throw new Error('Проверь данные концентратов. Список не изменён.') }
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail()
    const bottle = row as Record<string, unknown>
    if (typeof bottle.id !== 'string' || !bottle.id.trim() || seen.has(bottle.id) ||
      typeof bottle.name !== 'string' || !bottle.name.trim() ||
      (bottle.axis !== 'gh' && bottle.axis !== 'alkalinity') ||
      (bottle.source !== undefined && typeof bottle.source !== 'string') ||
      (bottle.preparedOn !== undefined && typeof bottle.preparedOn !== 'string')) fail()
    seen.add(bottle.id as string)
    const fromSalt = bottle.salt !== undefined
    const known = bottle.concentration !== undefined
    if (fromSalt === known) fail()
    if (fromSalt) {
      if (!concentrateSalts.includes(bottle.salt as ConcentrateSalt) ||
        saltAxis(bottle.salt as ConcentrateSalt) !== bottle.axis ||
        !positive(bottle.massG) || !positive(bottle.finalMl) ||
        (bottle.purity !== undefined &&
          !(typeof bottle.purity === 'number' && bottle.purity > 0 && bottle.purity <= 1))) fail()
    } else if (!positive(bottle.concentration)) fail()
  }
  return rows as ConcentrateBottle[]
}

export function bottlesFrom(raw: unknown) {
  return raw && typeof raw === 'object' && 'waterConcentrates' in raw ? validate(raw.waterConcentrates) : []
}

export function mergeBottles(current: ConcentrateBottle[], incoming: ConcentrateBottle[]) {
  const existing = new Set(current.map(b => b.id))
  return [...current, ...incoming.filter(b => !existing.has(b.id))]
}

export function loadBottles(storage: Pick<Storage, 'getItem'> = localStorage) {
  const raw = storage.getItem(BOTTLES_KEY)
  return raw === null ? [] : validate(JSON.parse(raw))
}

export function saveBottles(previous: ConcentrateBottle[], next: ConcentrateBottle[],
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  if (JSON.stringify(loadBottles(storage)) !== JSON.stringify(previous)) {
    throw new Error('Концентраты изменились в другой вкладке. Обнови страницу перед сохранением.')
  }
  storage.setItem(BOTTLES_KEY, JSON.stringify(validate(next)))
}

/** Stock for the existing mixer. A known-concentration bottle leaves the other axis unknown, never zero. */
export function bottleStock(bottle: ConcentrateBottle): WaterAxes {
  if ('salt' in bottle) {
    const stock = stockFromSalt(bottle.salt, bottle.massG, bottle.finalMl, bottle.purity ?? 1)
    return { gh: stock.gh, alkalinity: stock.alkalinity }
  }
  return bottle.axis === 'gh' ? { gh: bottle.concentration } : { alkalinity: bottle.concentration }
}

export function bottleConcentration(bottle: ConcentrateBottle): number {
  return bottleStock(bottle)[bottle.axis] as number
}

export const saltLabels: Record<ConcentrateSalt, string> = {
  'CaCl2-2H2O': 'Хлорид кальция, дигидрат (CaCl₂·2H₂O)',
  'MgSO4-7H2O': 'Сульфат магния, гептагидрат (MgSO₄·7H₂O)',
  NaHCO3: 'Гидрокарбонат натрия (NaHCO₃)',
  KHCO3: 'Гидрокарбонат калия (KHCO₃)',
}

const bottleNumber = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 })

export function describeBottle(bottle: ConcentrateBottle) {
  const axis = bottle.axis === 'gh' ? 'GH' : 'щёлочность'
  const concentration = `${axis} ${bottleNumber.format(bottleConcentration(bottle))} мг/л CaCO₃${'salt' in bottle ? ' (расчётная)' : ''}`
  const recipe = 'salt' in bottle
    ? `${saltLabels[bottle.salt]} · ${bottleNumber.format(bottle.massG)} г на ${bottleNumber.format(bottle.finalMl)} мл`
    : 'известная концентрация'
  return [bottle.name, concentration, recipe, bottle.preparedOn].filter(Boolean).join(' · ')
}
