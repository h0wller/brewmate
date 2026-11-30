export type WaterTdsBand = 'low' | 'medium' | 'high'
export type LegacyWaterTdsKey = 'soft' | 'balanced' | 'hard'

/** Labels for a user-selected category. They are not measurements or chemistry results. */
export const WATER_TDS_BAND_LABEL: Readonly<Record<WaterTdsBand, string>> = {
  low: 'Низкий TDS',
  medium: 'Средний TDS',
  high: 'Высокий TDS',
}

export function isWaterTdsBand(value: unknown): value is WaterTdsBand {
  return value === 'low' || value === 'medium' || value === 'high'
}

/** Map the existing BeanView identifiers without treating them as water hardness. */
export function waterTdsBandFromKey(key: LegacyWaterTdsKey): WaterTdsBand {
  switch (key) {
    case 'soft': return 'low'
    case 'balanced': return 'medium'
    case 'hard': return 'high'
  }
}
