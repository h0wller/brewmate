import type { TdsReading } from './measurement'

const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })

/** Known positive values below the two-decimal display resolution are not zero.
 * Callers separately represent unknown/invalid values and supply units. */
export function formatMeasurementNumber(value: number): string {
  return value > 0 && value < 0.005 ? '<0,01' : decimal.format(value)
}

/** A rounded display must not claim equality for a nonzero signed difference. */
export function formatMeasurementDelta(value: number): string {
  return value !== 0 && Math.abs(value) < 0.005
    ? (value > 0 ? '+' : '−') + '<0,01'
    : signed.format(value)
}


/** Only call with a validated reading: opaque legacy readings stay unsupported. */
export function formatMeasurementSource(reading: TdsReading): string {
  if (reading.source === 'ble') return 'DiFluid R2, Bluetooth'
  return reading.instrument === 'difluid-r2' ? 'DiFluid R2, вручную' : 'Другой рефрактометр, вручную'
}
