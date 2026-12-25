import { getGrinderScale, parseDialValue, type GrinderScale } from '../grinders/presets'
import { CATALOG } from '../grinders/catalog'

/** Legacy ~ and canonical ≈ are references, not measured/manual settings. */
export const isApproximateSetting = (value?: string): boolean =>
  typeof value === 'string' && /^[≈~]/.test(value.trim())

const NUMBER = String.raw`[-+]?(?:\d+(?:[.,]\d+)?|[.,]\d+)`
const DIAL = String.raw`(?:\d+\s*[-–—:.]\s*\d+\s*[-–—:.]\s*\d+|\d+\s*[-–—:]\s*\d+)`
const wholeNumber = new RegExp(`^${NUMBER}$`)
const wholeDial = new RegExp(`^${DIAL}$`)
const UNITS: Record<string, string> = {
  'кл.': String.raw`кл\.?|клик(?:а|ов)?|clicks?`,
  'дел.': String.raw`дел\.?|делени(?:е|я|й)|divisions?`,
  'ст.': String.raw`ст\.?|ступен(?:ь|и|ей)`,
  'об.': String.raw`об\.?|оборот(?:а|ов)?|turns?|rotations?`,
  'мкм': String.raw`мкм|µm|μm|um|microns?`,
}
const measurement = new RegExp(
  String.raw`(?:^|\s)(${NUMBER})\s*(${Object.values(UNITS).join('|')})(?:\s*\((${DIAL})\))?$`, 'iu',
)

const finiteNumber = (value: string): number | null => {
  const parsed = Number(value.replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : null
}
const actualDial = (value: string, scale?: GrinderScale): number | null => {
  if (!scale?.coffeeOsDial) return null
  const parsed = parseDialValue(value.replace(/\s+/g, ''), scale)
  return parsed !== null && Number.isFinite(parsed) ? parsed : null
}

/* A legacy free-text setting may prefix an explicit measurement with a
   catalogue model or brand. Other text could be a range, a negation, or a
   model number; never guess which number the user meant. */
function knownGrinderPrefix(prefix: string, scale?: GrinderScale): boolean {
  const name = prefix.trim().toLowerCase()
  if (!name) return true
  return CATALOG.some(model =>
    (!scale || getGrinderScale(model.id) === scale) &&
    [model.id, model.label, model.label.split(/\s+/)[0], ...(model.aliases ?? [])]
      .some(label => label.toLowerCase() === name),
  )
}

/** Parse only whole settings or unambiguous explicit measurements.
 * The reference converter intentionally accepts broader input; this path does not.
 */
export function parseActualSetting(value?: string, scale?: GrinderScale): number | null {
  if (!value || isApproximateSetting(value)) return null
  const text = value.trim()
  if (wholeNumber.test(text)) return finiteNumber(text)
  if (wholeDial.test(text)) return actualDial(text, scale)
  const match = text.match(measurement)
  if (!match || match.index === undefined || !knownGrinderPrefix(text.slice(0, match.index), scale)) return null
  if (scale && (!UNITS[scale.unit] || !new RegExp(`^(?:${UNITS[scale.unit]})$`, 'iu').test(match[2]))) return null
  const parsed = finiteNumber(match[1])
  // Redundant display notation is only evidence when the two readings agree.
  if (match[3] && (parsed === null || actualDial(match[3], scale) !== parsed)) return null
  return parsed
}

export type SettingSource = 'user' | 'log' | 'calibration' | 'none'

export interface SettingTransition {
  setting: number | null
  source: SettingSource
}

/** Resolve the value and provenance together so a skipped reference cannot be
 * recorded as a log setting or keep that priority after changing size.
 */
export function initialActualSetting(logSetting?: string, calibration?: string, scale?: GrinderScale): SettingTransition {
  const fromLog = parseActualSetting(logSetting, scale)
  if (fromLog !== null) return { setting: fromLog, source: 'log' }
  const fromCalibration = parseActualSetting(calibration, scale)
  return fromCalibration !== null
    ? { setting: fromCalibration, source: 'calibration' }
    : { setting: null, source: 'none' }
}

/**
 * When the target grind size changes, only a size-specific calibration should be
 * replaced. A value entered by the user or loaded from a brew-log entry is the
 * actual current grinder setting and must be preserved.
 */
export function settingAfterSizeChange(
  currentSetting: number | null,
  source: SettingSource,
  nextCalibrationSetting: number | null,
): SettingTransition {
  if (source === 'user' || source === 'log') {
    return { setting: currentSetting, source }
  }
  if (nextCalibrationSetting !== null) {
    return { setting: nextCalibrationSetting, source: 'calibration' }
  }
  return { setting: null, source: 'none' }
}
