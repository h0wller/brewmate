/** Acceptance policy for positive beverage evidence on DFT-R102/V230.
 * Transport decoding is deliberately broader (diagnostics remain raw).
 * Wire scales follow the pinned protocol/captures; optical bounds follow
 * the R2 Extract user manual. This is not a calibration or accuracy claim.
 * See docs/architecture/difluid-r2.md.
 */
const isNative = (value: unknown, scale: number, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max &&
  Math.round(value * scale) / scale === value

export const isR2BeverageTds = (value: unknown): value is number =>
  isNative(value, 100, 0.01, 30)

export const isR2BeverageRi = (value: unknown): value is number =>
  isNative(value, 100000, 1.33299, 1.38660)

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function own(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined
}

export function isR2NativeSample(value: unknown): boolean {
  if (!isRecord(value) || !isR2BeverageTds(own(value, 'tdsPercent')) ||
      !isR2BeverageRi(own(value, 'refractiveIndex'))) return false
  const temp = own(value, 'sampleTemperature')
  // Native uint16 / 10 and unit only; the manual's ambient operating
  // temperature range is not a verified bound on the sample temperature.
  return isRecord(temp) && isNative(own(temp, 'value'), 10, 0, 6553.5) &&
    (own(temp, 'unit') === 'C' || own(temp, 'unit') === 'F')
}
