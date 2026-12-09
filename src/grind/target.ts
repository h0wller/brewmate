import { GRIND_SIZES } from '../grinders/size.js'
import type { GrindSize } from '../grinders/size.js'

/* Ориентиры D50 (по объёму) для уровней крупности, мкм. Это правила большого пальца, а не
   измерения: источник не установлен, значения пересекаются намеренно. Применяются, пока у пользователя
   нет своих замеров удачных заварок; он может их уточнить (см. advise.ts: вкус сдвигает цель). */
export const TARGET_UM: Record<GrindSize, [number, number]> = {
  extra_fine: [150, 300],
  fine: [250, 450],
  medium_fine: [500, 750],
  medium: [700, 950],
  medium_coarse: [850, 1150],
  coarse: [1000, 1400],
  extra_coarse: [1300, 1800],
}

/* Номинальные ориентиры для эвристической поправки по фото просеянной фракции.
   Границы 250/2000 мкм у открытых фракций — принятые модельные границы, не данные сита.
   d50Um — условное число, а не измеренный D50 фракции; источник и погрешность не установлены.
   Существующие значения оставлены для совместимости, не являются эталонной калибровкой. */
export const SIEVE_REFERENCES = {
  'under-600': { label: '< 600 мкм (проход 600)', minUm: 250, maxUm: 600, d50Um: 450 },
  '600-900': { label: '600–900 мкм (между 600 и 900)', minUm: 600, maxUm: 900, d50Um: 735 },
  '900-1400': { label: '900–1400 мкм (между 900 и 1400)', minUm: 900, maxUm: 1400, d50Um: 1122 },
  'over-1400': { label: '> 1400 мкм (остаток на 1400)', minUm: 1400, maxUm: 2000, d50Um: 1620 },
} as const

export type SieveBracket = keyof typeof SIEVE_REFERENCES

/* Середина диапазона в логарифмическом масштабе: размеры растут «в разы», а не «на сколько-то» */
export const midUm = (size: GrindSize): number => {
  const [lo, hi] = TARGET_UM[size]
  return Math.sqrt(lo * hi)
}

/* Размер, мкм → непрерывная крупность 0..6 (как coarseness в движке и пресетах) */
export function coarsenessFromUm(um: number): number {
  const mids = GRIND_SIZES.map(midUm)
  if (um <= mids[0]) return 0
  if (um >= mids[mids.length - 1]) return mids.length - 1
  for (let i = 0; i < mids.length - 1; i++) {
    if (um <= mids[i + 1]) {
      return i + (Math.log(um) - Math.log(mids[i])) / (Math.log(mids[i + 1]) - Math.log(mids[i]))
    }
  }
  return mids.length - 1
}
/* Обратный перевод: непрерывная крупность 0..6 (из настройки кофемолки) → ожидаемый размер частиц D50, мкм */
export function umFromCoarseness(coarseness: number): number {
  const mids = GRIND_SIZES.map(midUm)
  const c = Math.max(0, Math.min(mids.length - 1, coarseness))
  const i = Math.floor(c)
  const frac = c - i
  if (i >= mids.length - 1) return mids[mids.length - 1]
  return Math.exp(Math.log(mids[i]) + frac * (Math.log(mids[i + 1]) - Math.log(mids[i])))
}
