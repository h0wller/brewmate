import { concentrateSalts, saltAxis, stockFromSalt, stockFromSaltByMass, type ConcentrateSalt, type WaterAxes } from './concentrates'

export type ConcentrateAxis = 'gh' | 'alkalinity'

/**
 * One prepared stock bottle, recorded once. A bottle is either made from a known
 * salt form or has a known concentration for its axis. It is recorded by volume
 * (mg/L as CaCO3, doses in mL) or by mass (mg/kg as CaCO3, doses in g). The two
 * bases are never converted into each other without a measured density. The
 * concentration of a salt bottle is always derived, never stored.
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
  | {
      id: string; name: string; axis: ConcentrateAxis; basis: 'mass'
      salt: ConcentrateSalt; massG: number; finalG: number; purity?: number
      source?: string; preparedOn?: string
    }
  | {
      id: string; name: string; axis: ConcentrateAxis; basis: 'mass'
      concentrationMgKg: number
      source?: string; preparedOn?: string
    }

export const BOTTLES_KEY = 'brewmate.water-concentrates.v1'

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

export function bottleUnit(bottle: ConcentrateBottle): 'volume' | 'mass' {
  return 'basis' in bottle && bottle.basis === 'mass' ? 'mass' : 'volume'
}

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
    const mass = bottle.basis === 'mass'
    if (bottle.basis !== undefined && !mass) fail()
    const fromSalt = bottle.salt !== undefined
    const known = mass ? bottle.concentrationMgKg !== undefined : bottle.concentration !== undefined
    if (fromSalt === known) fail()
    // The other basis's fields must be absent: no hidden g<->mL or mg/kg<->mg/L mixing.
    if (mass) {
      if (bottle.finalMl !== undefined || bottle.concentration !== undefined) fail()
    } else if (bottle.finalG !== undefined || bottle.concentrationMgKg !== undefined) fail()
    if (fromSalt) {
      const final = mass ? bottle.finalG : bottle.finalMl
      if (!concentrateSalts.includes(bottle.salt as ConcentrateSalt) ||
        saltAxis(bottle.salt as ConcentrateSalt) !== bottle.axis ||
        !positive(bottle.massG) || !positive(final) ||
        (bottle.purity !== undefined &&
          !(typeof bottle.purity === 'number' && bottle.purity > 0 && bottle.purity <= 1))) fail()
      // The persisted mass recipe must be physically possible before any
      // write or import. Do not equate finalMl with finalG.
      if (mass && positive(bottle.massG) && positive(final) && bottle.massG >= final) fail()
    } else if (!positive(mass ? bottle.concentrationMgKg : bottle.concentration)) fail()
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

/** Stock in the bottle's own unit (mg/L for volume, mg/kg for mass). The other axis stays unknown, never zero. */
export function bottleStock(bottle: ConcentrateBottle): WaterAxes {
  if ('salt' in bottle) {
    const stock = 'basis' in bottle
      ? stockFromSaltByMass(bottle.salt, bottle.massG, bottle.finalG, bottle.purity ?? 1)
      : stockFromSalt(bottle.salt, bottle.massG, bottle.finalMl, bottle.purity ?? 1)
    return { gh: stock.gh, alkalinity: stock.alkalinity }
  }
  const value = 'concentrationMgKg' in bottle ? bottle.concentrationMgKg : bottle.concentration
  return bottle.axis === 'gh' ? { gh: value } : { alkalinity: value }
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
  const unit = bottleUnit(bottle) === 'mass' ? 'мг/кг' : 'мг/л'
  const concentration = `${axis} ${bottleNumber.format(bottleConcentration(bottle))} ${unit} CaCO₃${'salt' in bottle ? ' (расчётная)' : ''}`
  const recipe = 'salt' in bottle
    ? `${saltLabels[bottle.salt]} · ${bottleNumber.format(bottle.massG)} г на ${'basis' in bottle ? `${bottleNumber.format(bottle.finalG)} г раствора` : `${bottleNumber.format(bottle.finalMl)} мл`}`
    : 'известная концентрация'
  return [bottle.name, concentration, recipe, bottle.preparedOn].filter(Boolean).join(' · ')
}
