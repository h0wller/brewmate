import type { WeightSampleReading } from '../types'

/* Интерфейс драйвера BLE-весов. Новая модель весов = новый файл-драйвер
   и запись в реестре (drivers.ts); UI (ScaleChip) про протоколы ничего не знает. */

export interface ScaleReading {
  rawG: number     // вес в текущих единицах весов (до тары на сайте)
  stable: boolean
  unit: string     // 'г' | 'мл' | 'oz' | 'lb' | …
}

export interface GattProfile {
  service: string
  notify: string
  write?: string
  poll?: boolean
}

export interface ScaleDriver {
  profiles?: GattProfile[]
  configure?: number[]
  heartbeat?: number[]
  reportsStability?: boolean
  confirmGrams?: boolean
  id: string
  label: string
  /** подходит ли драйвер устройству с таким именем (если драйверов несколько) */
  match?: (deviceName: string) => boolean
  /** разбор данных GATT-характеристики; shortUuid — 4 hex-символа, напр. 'fff4' */
  parse: (shortUuid: string, bytes: Uint8Array) => ScaleReading | null
  /** команда, которую нужно отправить после подключения */
  handshake?: () => number[]
  /** аппаратная тара; нет поля — весы не поддерживают */
  tare?: () => number[]
  /** переключение единиц; нет поля — не поддерживается */
  setUnit?: (unit: 'g' | 'ml') => number[]
}

/**
 * Return a scale reading only when its device-reported unit is grams.
 * Volume and other mass units are deliberately not converted: no density
 * assumption is valid for a generic scale reading.
 */
export function asWeightGrams(
  reading: { rawG: number; unit: string } | null,
  siteTareOffset = 0,
): number | null {
  if (
    !reading ||
    reading.unit !== 'г' ||
    !Number.isFinite(reading.rawG) ||
    !Number.isFinite(siteTareOffset)
  ) return null

  const grams = reading.rawG - siteTareOffset
  return Number.isFinite(grams) ? grams : null
}

/**
 * Normalize a device reading for the gram-only brew curve.
 * A unit transition invalidates the site tare because its numeric offset is
 * meaningful only in the unit in which it was captured.
 */
export function normalizeScaleReading(
  reading: Pick<ScaleReading, 'rawG' | 'unit'> | null,
  previousUnit: string,
  siteTareOffset: number,
): { unit: string; siteTareOffset: number; grams: number | null } {
  if (!reading) {
    return { unit: previousUnit, siteTareOffset, grams: null }
  }

  const nextSiteTareOffset = reading.unit === previousUnit ? siteTareOffset : 0
  return {
    unit: reading.unit,
    siteTareOffset: nextSiteTareOffset,
    grams: asWeightGrams(reading, nextSiteTareOffset),
  }
}


/**
 * Build a timer reading together with evidence from this exact BLE notification.
 * The receipt timestamp is captured at the notification boundary, not when the
 * timer samples the latest value. Only explicit finite gram readings qualify.
 */
export function toWeightSampleReading(
  reading: ScaleReading | null,
  driver: Pick<ScaleDriver, 'id' | 'label'>,
  siteTareOffsetG: number,
  receivedAtMs: number,
): WeightSampleReading | null {
  const grams = asWeightGrams(reading, siteTareOffsetG)
  if (
    !reading ||
    grams === null ||
    typeof reading.stable !== 'boolean' ||
    !driver.id.trim() ||
    !Number.isFinite(receivedAtMs) ||
    receivedAtMs < 0
  ) return null

  const driverLabel = driver.label.trim()
  return {
    g: grams,
    evidence: {
      version: 1,
      kind: 'instrument_reading',
      instrument: {
        type: 'scale',
        transport: 'web_bluetooth',
        driverId: driver.id,
        ...(driverLabel ? { driverLabel } : {}),
      },
      sourceUnit: 'г',
      deviceValueG: reading.rawG,
      siteTareOffsetG,
      deviceStable: reading.stable,
      receivedAtMs,
    },
  }
}
