import { DRIVERS, pickDriver } from './drivers'
import type { ScaleDriver } from './driver'

export const btSupported = () => typeof (globalThis.navigator as any)?.bluetooth?.requestDevice === 'function'

type DataHandler = (charUuid: string, bytes: Uint8Array) => void
type InfoHandler = (line: string) => void
type ConnectHandler = (deviceName: string, driver: ScaleDriver) => void
type DisconnectHandler = () => void

export class ScaleNotSelected extends Error {}

export interface ScaleHandle {
  name: string
  write: (bytes: Uint8Array) => Promise<void>
  disconnect: () => void
}

const bleUuid = (id: number) => `0000${id.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`
const matchesUuid = (actual: unknown, id: number) =>
  typeof actual === 'string' && actual.toLowerCase() === bleUuid(id)

export async function connectScale(
  onData: DataHandler,
  onInfo: InfoHandler,
  onConnect: ConnectHandler,
  onDisconnect?: DisconnectHandler,
  signal?: AbortSignal,
): Promise<ScaleHandle> {
  const nav = navigator as any
  if (!nav.bluetooth) throw new Error('Web Bluetooth недоступен. Используйте совместимый браузер или таймер без весов.')
  signal?.throwIfAborted()
  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: [...new Set(DRIVERS.map(d => d.gatt.service))],
  }).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'NotFoundError') {
      throw new ScaleNotSelected()
    }
    throw error
  })
  signal?.throwIfAborted()
  const name = typeof device.name === 'string' ? device.name : ''
  const driver = pickDriver(name)
  if (!driver) throw new Error('Неизвестная модель весов. Команды не отправлены. Можно продолжить без весов.')
  if (!device.gatt) throw new Error('У весов недоступен BLE GATT.')
  const profile = driver.gatt

  let writeChar: any = null
  let closed = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null
  let generation = 0
  let notification: { characteristic: any; handler: (event: any) => void } | null = null

  const clearConnection = () => {
    generation += 1
    writeChar = null
    if (handshakeTimer !== null) clearTimeout(handshakeTimer)
    handshakeTimer = null
    if (notification) {
      notification.characteristic.removeEventListener('characteristicvaluechanged', notification.handler)
      notification = null
    }
  }

  const isCurrent = (g: number) => !closed && g === generation && !signal?.aborted
  const allowedCommands = [driver.handshake?.(), driver.tare?.(), driver.setUnit?.('g'), driver.setUnit?.('ml')]
  const write = async (bytes: Uint8Array) => {
    const target = writeChar
    if (!target || closed || signal?.aborted) throw new Error('Нет подтверждённого соединения с весами')
    if (!allowedCommands.some(command =>
      command && bytes.length === command.length && command.every((value, i) => value === bytes[i]),
    )) throw new Error('Команда не входит в протокол выбранных весов')
    // Never retry on another characteristic or write mode after an uncertain failure.
    await target.writeValueWithResponse(bytes)
  }

  let first = true
  const setup = async (): Promise<boolean> => {
    const g = ++generation
    writeChar = null
    await device.gatt.connect()
    if (!isCurrent(g)) return false
    const services = (await device.gatt.getPrimaryServices()).filter((s: any) => matchesUuid(s.uuid, profile.service))
    if (!isCurrent(g)) return false
    if (services.length !== 1) throw new Error('Не найден однозначный сервис совместимых весов. Команды не отправлены.')
    const chars = await services[0].getCharacteristics()
    if (!isCurrent(g)) return false
    const readers = chars.filter((c: any) => matchesUuid(c.uuid, profile.notify) && (c.properties.notify || c.properties.indicate))
    const writers = chars.filter((c: any) => matchesUuid(c.uuid, profile.write) && c.properties.write && typeof c.writeValueWithResponse === 'function')
    if (readers.length !== 1 || writers.length !== 1) throw new Error('Протокол весов не подтверждён. Команды не отправлены.')
    const reader = readers[0]
    if (!first) {
      // Preserve the queue-drain barrier before installing a listener on reconnect.
      await reader.stopNotifications()
      if (!isCurrent(g)) return false
    }
    first = false
    await reader.startNotifications()
    if (!isCurrent(g)) return false
    const handler = (e: any) => {
      if (!isCurrent(g) || !writeChar || e.target !== reader) return
      const value = reader.value
      if (!(value instanceof DataView)) return
      onData(bleUuid(profile.notify), new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
    }
    reader.addEventListener('characteristicvaluechanged', handler)
    notification = { characteristic: reader, handler }
    writeChar = writers[0]
    onConnect(name, driver)

    const command = driver.handshake?.()
    if (command) handshakeTimer = setTimeout(() => {
      handshakeTimer = null
      if (!isCurrent(g)) return
      void write(new Uint8Array(command)).then(() => {
        if (isCurrent(g)) onInfo('→ handshake')
      }, () => {
        if (isCurrent(g)) onInfo('✖ handshake: не удалось отправить')
      })
    }, 600)
    return true
  }

  const disconnect = () => {
    closed = true
    clearConnection()
    if (reconnectTimer !== null) clearTimeout(reconnectTimer)
    reconnectTimer = null
    device.removeEventListener('gattserverdisconnected', lost)
    signal?.removeEventListener('abort', disconnect)
    try { device.gatt.disconnect() } catch { /* already disconnected */ }
  }

  const lost = () => {
    if (closed) return
    clearConnection()
    onDisconnect?.()
    onInfo('⚠️ связь потеряна — переподключаюсь…')
    if (reconnectTimer !== null) clearTimeout(reconnectTimer)
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null
      if (closed) return
      try {
        const connected = await setup()
        if (closed) { try { device.gatt.disconnect() } catch {} }
        else if (connected) onInfo('✔ переподключено')
      } catch {
        if (!closed) {
          disconnect()
          onInfo('✖ переподключение не удалось')
        }
      }
    }, 2000)
  }

  device.addEventListener('gattserverdisconnected', lost)
  signal?.addEventListener('abort', disconnect, { once: true })
  try {
    if (!await setup()) throw new Error('Подключение весов прервано.')
    signal?.throwIfAborted()
    return { name, write, disconnect }
  } catch (error) {
    disconnect()
    throw error
  }
}

export const hex = (b: Uint8Array) =>
  Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' ')
