import type { ScaleDriver } from './driver'
import { fdCmd, parseFutula, unitCmd } from './futula'

/* FUTULA / LFSmart Scale (протокол — по реверсу родного приложения, см. futula.ts) */
export const futulaDriver: ScaleDriver = {
  id: 'futula',
  label: 'FUTULA / LFSmart',
  // CK811: https://github.com/oMtQB4/Profitec-Move-2.0-BLE-Adapter-Acaia/blob/2ee5c02279a2ea74114eb5882047696df01f48b4/main/scale/drivers/Futula.cpp
  match: name => /^(?:LFSmart Scale|LEFU-CK811(?:[-_ ][a-z0-9]{1,16})?|FUTULA Kitchen Scale 3)$/i.test(name.trim()),
  gatt: { service: 0xfff0, notify: 0xfff4, write: 0xfff1 },
  parse: (shortUuid, bytes) => (shortUuid === 'fff4' ? parseFutula(bytes) : null),
  handshake: () => [0x06, 0x0f, 0x00, 0x00],
  tare: () => fdCmd(0x32),
  setUnit: unit => unitCmd(unit === 'ml' ? 0x07 : 0x04),
}

/* Неизвестный прибор не получает команды другого протокола. */
export const DRIVERS: ScaleDriver[] = [futulaDriver]

export const pickDriver = (deviceName: string): ScaleDriver | undefined =>
  DRIVERS.find(d => d.match(deviceName))
