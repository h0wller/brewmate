import type { GattProfile } from './driver'
import { DRIVERS, pickDriver } from './drivers'
import { sensors } from './sensors'

const services = [...DRIVERS.flatMap(d => d.profiles ?? []), ...sensors.map(s => s.profile)]
const optionalServices = [...new Set(services.map(p =>
  p.service.length === 4 ? parseInt(p.service, 16) : p.service,
))]

function uuid(value: string) {
  return value.toLowerCase().replace(/^0000([a-f0-9]{4})-0000-1000-8000-00805f9b34fb$/, '$1')
}

export const btSupported = () => typeof (navigator as any).bluetooth !== 'undefined'

type DataHandler = (charUuid: string, bytes: Uint8Array) => void
type InfoHandler = (line: string) => void
type ConnectHandler = (deviceName: string) => void
type DisconnectHandler = () => void

export interface ScaleHandle {
  name: string
  write: (bytes: Uint8Array) => Promise<void>
  disconnect: () => void
}

export async function connectScale(
  onData: DataHandler,
  onInfo: InfoHandler,
  onConnect: ConnectHandler,
  onDisconnect?: DisconnectHandler,
  resolveProfiles: (name: string) => GattProfile[] | undefined = name => pickDriver(name).profiles,
): Promise<ScaleHandle> {
  const nav = navigator as any
  if (!nav.bluetooth) {
    throw new Error('Web Bluetooth недоступен (iOS). Нужен Android/Chrome.')
  }
  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices,
  })
  onInfo(`device: ${device.name || '(без имени)'}`)

  const profiles = resolveProfiles(device.name || '')
  if (!profiles?.length) throw new Error('Модель не распознана. Выберите профиль весов вручную.')
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let writeChar: any = null
  let manual = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let connectionGeneration = 0
  const notificationListeners: Array<{
    characteristic: any
    handler: (event: any) => void
  }> = []

  const clearNotificationListeners = () => {
    clearTimeout(pollTimer)
    for (const { characteristic, handler } of notificationListeners.splice(0)) {
      characteristic.removeEventListener('characteristicvaluechanged', handler)
    }
  }

  const isCurrentConnection = (generation: number) =>
    !manual && generation === connectionGeneration

  const setup = async (): Promise<boolean> => {
    const generation = ++connectionGeneration
    writeChar = null
    await device.gatt!.connect()
    if (!isCurrentConnection(generation)) return false

    const services = await device.gatt!.getPrimaryServices()
    if (!isCurrentConnection(generation)) return false

    for (const profile of profiles) {
      const service = services.find((s: any) => uuid(s.uuid) === profile.service)
      if (!service) continue
      const chars: any[] = await service.getCharacteristics()
      if (!isCurrentConnection(generation)) return false
      const c = chars.find(item => uuid(item.uuid) === profile.notify)
      if (!c) continue
      const writers = chars.filter(item =>
        (item.properties.write || item.properties.writeWithoutResponse) &&
        (profile.write === 'unique' || uuid(item.uuid) === profile.write))
      if (profile.write && writers.length !== 1) continue
      writeChar = writers[0]
      const emit = (v: DataView) => {
        if (isCurrentConnection(generation)) {
          onData(c.uuid, new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
        }
      }
      if (c.properties.notify || c.properties.indicate) {
        // Drain queued notifications before attaching a new session's listener.
        if (generation > 1) await c.stopNotifications()
        if (!isCurrentConnection(generation)) return false
        const handler = (e: any) => emit(e.target.value)
        c.addEventListener('characteristicvaluechanged', handler)
        notificationListeners.push({ characteristic: c, handler })
        await c.startNotifications()
      } else if (profile.poll && c.properties.read) {
        const poll = async () => {
          try { emit(await c.readValue()) }
          catch { if (isCurrentConnection(generation)) onInfo('Ошибка чтения датчика') }
          if (isCurrentConnection(generation)) pollTimer = setTimeout(poll, 1000)
        }
        void poll()
      } else continue
      return isCurrentConnection(generation)
    }
    throw new Error('Устройство не соответствует профилю. Проверьте модель и режим Bluetooth.')
  }

  /* весы тарируются перезагрузкой и рвут связь — возвращаемся сами */
  const lost = () => {
    if (manual) return
    // Invalidate every listener installed by this GATT session before clearing the live reading.
    connectionGeneration += 1
    clearNotificationListeners()
    writeChar = null
    onDisconnect?.()
    onInfo('⚠️ связь прервалась — переподключаюсь…')
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null
      if (manual) return
      try {
        const connected = await setup()
        if (manual) {
          try { device.gatt?.disconnect() } catch {}
          return
        }
        if (!connected) return
        onInfo('✔ переподключено')
        onConnect(device.name || '')
      } catch {
        if (!manual) {
          disconnect()
          onInfo('✖ Не удалось восстановить связь. Отключите устройство и подключите снова.')
        }
      }
    }, 2000)
  }

  const disconnect = () => {
    manual = true
    device.removeEventListener('gattserverdisconnected', lost)
    connectionGeneration += 1
    clearNotificationListeners()
    writeChar = null
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
    try { device.gatt?.disconnect() } catch {}
  }
  device.addEventListener('gattserverdisconnected', lost)
  try {
    if (await setup()) onConnect(device.name || '')
  } catch (error) {
    disconnect()
    throw error
  }

  return {
    name: device.name || 'scale',
    write: async (bytes: Uint8Array) => {
      if (!writeChar) throw new Error('нет write-характеристики')
      if (writeChar.properties.write) await writeChar.writeValueWithResponse(bytes)
      else await writeChar.writeValueWithoutResponse(bytes)
    },
    disconnect,
  }
}

export const hex = (b: Uint8Array) =>
  Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' ')