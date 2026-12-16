export const btSupported = () => typeof (globalThis.navigator as any)?.bluetooth?.requestDevice === 'function'

type DataHandler = (charUuid: string, bytes: Uint8Array) => void
type InfoHandler = (line: string) => void
type ConnectHandler = (deviceName: string) => void
type DisconnectHandler = () => void

export class ScaleNotSelected extends Error {}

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
): Promise<ScaleHandle> {
  const nav = navigator as any
  if (!nav.bluetooth) {
    throw new Error('Web Bluetooth недоступен (iOS). Нужен Android/Chrome.')
  }
  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: [0xfff0, 0xffe0, 0xffe5, 0x180f, 0x180a],
  }).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'NotFoundError') {
      throw new ScaleNotSelected()
    }
    throw error
  })
  onInfo(`device: ${device.name || '(без имени)'}`)

  let writeChar: any = null
  let manual = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let connectionGeneration = 0
  const notificationListeners: Array<{
    characteristic: any
    handler: (event: any) => void
  }> = []

  const clearNotificationListeners = () => {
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

    for (const s of services) {
      if (!isCurrentConnection(generation)) return false
      let chars: any[] = []
      try { chars = await s.getCharacteristics() } catch { continue }
      if (!isCurrentConnection(generation)) return false

      for (const c of chars) {
        if (!isCurrentConnection(generation)) return false
        const p = c.properties
        if (p.write || p.writeWithoutResponse) writeChar = c
        if (p.notify || p.indicate) {
          // stopNotifications() is a Bluetooth-task-source queue barrier: after it
          // resolves, no value-change notification event can still be pending.
          // Run it after reconnect and before subscribing/attaching the next handler.
          if (generation > 1) {
            await c.stopNotifications()
            if (!isCurrentConnection(generation)) return false
          }

          try {
            await c.startNotifications()
            if (!isCurrentConnection(generation)) return false
            const handler = (e: any) => {
              if (!isCurrentConnection(generation)) return
              const v = e.target.value as DataView
              onData(c.uuid, new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
            }
            c.addEventListener('characteristicvaluechanged', handler)
            notificationListeners.push({ characteristic: c, handler })
          } catch { /* ок */ }
        }
      }
    }
    return isCurrentConnection(generation)
  }

  /* весы тарируются перезагрузкой и рвут связь — возвращаемся сами */
  device.addEventListener('gattserverdisconnected', () => {
    if (manual) return
    // Invalidate every listener installed by this GATT session before clearing the live reading.
    connectionGeneration += 1
    clearNotificationListeners()
    writeChar = null
    onDisconnect?.()
    onInfo('⚠️ весы перезагрузились — переподключаюсь…')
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
        if (!manual) onInfo('✖ переподключение не удалось')
      }
    }, 2000)
  })

  const connected = await setup()
  if (connected) onConnect(device.name || '')

  return {
    name: device.name || 'scale',
    write: async (bytes: Uint8Array) => {
      if (!writeChar) throw new Error('нет write-характеристики')
      try { await writeChar.writeValueWithResponse(bytes) }
      catch { await writeChar.writeValueWithoutResponse(bytes) }
    },
    disconnect: () => {
      manual = true
      connectionGeneration += 1
      clearNotificationListeners()
      writeChar = null
      if (reconnectTimer) clearTimeout(reconnectTimer)
      reconnectTimer = null
      try { device.gatt?.disconnect() } catch {}
    },
  }
}

export const hex = (b: Uint8Array) =>
  Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' ')