import type { GattProfile } from './driver'

interface Sensor {
  label: string
  profile: GattProfile
  unit: string
  decode: (data: DataView) => number | null
}

export const sensors: Sensor[] = [
  {
    label: 'BOOKOO Espresso Monitor',
    profile: { service: '0fff', notify: 'ff02' },
    unit: 'бар',
    decode: d => d.byteLength === 10 && d.getUint32(0) === 0x021b0000
      ? d.getUint16(4) / 100 : null,
  },
  {
    label: 'Температура · Bluetooth ESS',
    profile: { service: '181a', notify: '2a6e', poll: true },
    unit: '°C',
    decode: d => d.byteLength === 2 && d.getInt16(0, true) >= -27315
      ? d.getInt16(0, true) / 100 : null,
  },
  {
    label: 'Давление · Bluetooth ESS',
    profile: { service: '181a', notify: '2a6d', poll: true },
    unit: 'кПа',
    decode: d => d.byteLength === 4 && d.getUint32(0, true) !== 0xffffffff
      ? d.getUint32(0, true) / 10000 : null,
  },
]
