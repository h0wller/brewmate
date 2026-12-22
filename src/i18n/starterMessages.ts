import type { MethodKey } from '../beans/engine'
import type { GrindSize } from '../grinders/size'
import type { WaterTdsBand } from '../water/tds'

export const englishMethods = {
  v60: 'V60', 'hario-switch': 'Hario Switch', drip: 'Drip coffee maker',
  moccamaster: 'Moccamaster', french: 'French press', aero: 'AeroPress', cupping: 'Cupping',
} satisfies Record<MethodKey, string>

export const englishGrindSizes = {
  extra_fine: 'extra fine', fine: 'fine', medium_fine: 'medium-fine', medium: 'medium',
  medium_coarse: 'medium-coarse', coarse: 'coarse', extra_coarse: 'extra coarse',
} satisfies Record<GrindSize, string>

export const englishTdsBands = {
  low: 'low TDS', medium: 'medium TDS', high: 'high TDS',
} satisfies Record<WaterTdsBand, string>

export const englishWaterSources = {
  unknown: 'Not sure', bottled: 'Still bottled water', filter: 'Filtered water', blend: 'My own blend',
}

const enNumber = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
export const englishCoffeeGrams = (g: number) => `${enNumber.format(g)} g`
export const englishPlanFacts = (coffee: number, water: number, temp: number) =>
  `${englishCoffeeGrams(coffee)} coffee · ${englishCoffeeGrams(water)} water · ${enNumber.format(temp)} °C`

export const starterReasonText = {
  ru: {
    light: 'для светлой обжарки вода горячее',
    dark: 'для тёмной обжарки вода прохладнее',
    fresh: 'для свежей обжарки предсмачивание дольше',
    adjusted: (changes: string[]) => `Базовый V60 — ${changes.join(', ')}.`,
    ratio: (ratio: number) => `Базовый V60 — на 1 г кофе берём ${ratio} г воды.`,
  },
  en: {
    light: 'hotter water for a light roast',
    dark: 'cooler water for a dark roast',
    fresh: 'a longer bloom for freshly roasted coffee',
    adjusted: (changes: string[]) => `Starting V60 plan: ${new Intl.ListFormat('en').format(changes)}.`,
    ratio: (ratio: number) => `Starting V60 ratio: ${englishCoffeeGrams(ratio)} of water per 1 g of coffee.`,
  },
}
