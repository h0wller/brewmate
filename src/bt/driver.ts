/* Интерфейс драйвера BLE-весов. Новая модель весов = новый файл-драйвер
   и запись в реестре (drivers.ts); UI (ScaleChip) про протоколы ничего не знает. */

export interface ScaleReading {
  rawG: number     // вес в текущих единицах весов (до тары на сайте)
  stable: boolean
  unit: string     // 'г' | 'мл' | 'oz' | 'lb' | …
}

export interface ScaleDriver {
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
