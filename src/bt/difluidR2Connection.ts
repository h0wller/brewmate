import { createR2MeasurementSession, R2_SESSION_TIMEOUT_MS } from './difluidR2Session'
import type { R2SessionState } from './difluidR2Session'
import { createR2FrameStream } from './difluidR2'
export type R2ConnectionState = R2SessionState | { kind: 'ready' } | { kind: 'disconnected' }
export interface R2Connection {
  readonly model: string
  readonly firmware: string
  getState: () => R2ConnectionState
  arm: () => Promise<R2ConnectionState>
  disconnect: () => void
}
export interface R2ConnectOptions {
  signal?: AbortSignal
  discovery?: 'standard' | 'service-filter'
  onChange?: (state: R2ConnectionState) => void
}

// Narrow Web Bluetooth boundary; DOM typings do not include this API.
// No dependency on the unrelated BLE scale transport.
interface R2Characteristic extends EventTarget {
  readonly properties: { notify: boolean; write: boolean }
  readonly value?: DataView
  startNotifications: () => Promise<unknown>
  stopNotifications: () => Promise<unknown>
  writeValueWithResponse: (bytes: Uint8Array) => Promise<unknown>
}
interface R2Gatt {
  readonly connected: boolean
  connect: () => Promise<unknown>
  disconnect: () => void
  getPrimaryService: (uuid: number) => Promise<{ getCharacteristic: (uuid: number) => Promise<R2Characteristic> }>
}
interface R2Device extends EventTarget {
  readonly name?: string
  readonly gatt?: R2Gatt
}
interface R2Bluetooth {
  requestDevice: (options: { filters: { namePrefix: string; services?: number[] }[]; optionalServices?: number[] }) => Promise<R2Device>
}
const bluetooth = () => typeof navigator === 'undefined' ? undefined :
  (navigator as Navigator & { bluetooth?: R2Bluetooth }).bluetooth
export const r2BluetoothSupported = () => typeof bluetooth()?.requestDevice === 'function'

const SERVICE = 0x00ff
const CHARACTERISTIC = 0xaa01
const STEP_TIMEOUT_MS = 5000
const disconnected = () => new R2InternalError('Подключение R2 отменено или потеряно.')
const timeout = () => new R2InternalError('R2 не ответил вовремя. Проверьте прибор и подключитесь заново.')
const notification = 'characteristicvaluechanged'

// Browser bridges can reject with plain objects or strings rather than an
// Error. Report only known stage/category, not arbitrary bridge messages,
// device names, identifiers or raw payloads.
class R2InternalError extends Error {}
type ConnectionStage = 'CHOOSER' | 'DEVICE' | 'GATT' | 'SERVICE' |
  'CHARACTERISTIC' | 'CAPABILITIES' | 'NOTIFICATIONS' | 'MODEL' |
  'FIRMWARE' | 'STOP-NOTIFICATIONS'
const stageLabel: Record<ConnectionStage, string> = {
  CHOOSER: 'выбор устройства', DEVICE: 'проверка устройства',
  GATT: 'соединение Bluetooth', SERVICE: 'поиск сервиса',
  CHARACTERISTIC: 'поиск характеристики', CAPABILITIES: 'проверка возможностей Bluetooth',
  NOTIFICATIONS: 'подписка на уведомления', MODEL: 'чтение модели',
  FIRMWARE: 'чтение прошивки', 'STOP-NOTIFICATIONS': 'завершение проверки уведомлений',
}
const knownBrowserErrors = new Set([
  'AbortError', 'NotAllowedError', 'NotFoundError', 'NetworkError', 'SecurityError',
  'NotSupportedError', 'InvalidStateError', 'OperationError', 'TimeoutError', 'TypeError',
])
function connectionFailure(stage: ConnectionStage, failure: unknown): Error {
  let category = 'unknown'
  let detail = 'Проверьте Bluetooth и доступ к прибору. Можно использовать ручной ввод.'
  try {
    if (failure instanceof R2InternalError) {
      category = 'validation'
      detail = failure.message
    } else if (failure !== null && typeof failure === 'object') {
      const name: unknown = (failure as { name?: unknown }).name
      if (typeof name === 'string' && knownBrowserErrors.has(name)) category = name
    }
  } catch { /* even bridge getters may throw; retain safe defaults */ }
  return new Error('R2: ' + stageLabel[stage] + ' (R2-' + stage + '/' + category + '). ' + detail)
}


// One lease per module/realm, not a cross-tab lock. A cancelled operation may
// still be pending in the browser; never let its late completion disconnect a
// newer handle. Hold the lease until every outstanding browser call settles.
let leased = false

/** Call from an explicit user gesture. Device selection is owned by the browser;
 * AbortSignal fences late selection, but cannot dismiss the system chooser.
 * A connected handle permits exactly one arm. No auto reconnect, no device
 * setting changes, no calibration or remote measurement command.
 */
export async function connectR2(options: R2ConnectOptions = {}): Promise<R2Connection> {
  const bt = bluetooth()
  if (!bt || typeof bt.requestDevice !== 'function') throw new R2InternalError('Web Bluetooth недоступен. Используйте ручной ввод.')
  if (options.signal?.aborted) throw disconnected()
  if (leased) throw new R2InternalError('Подключение R2 уже выполняется или активно. Завершите его перед новым.')
  leased = true
  let stage: ConnectionStage = 'CHOOSER'
  let closed = false
  let outstanding = 0
  let device: R2Device | undefined
  let gatt: R2Gatt | undefined
  let characteristic: R2Characteristic | undefined
  let infoListener: EventListener | undefined
  let measurementListener: EventListener | undefined
  let state: R2ConnectionState = Object.freeze({ kind: 'ready' })
  let armed = false
  let session: ReturnType<typeof createR2MeasurementSession> | undefined
  let sessionTimer: ReturnType<typeof setTimeout> | undefined
  const cancellations = new Set<() => void>()

  const releaseIfClosed = () => {
    if (closed && outstanding === 0) leased = false
  }
  const disconnectGatt = () => {
    try { if (gatt?.connected) gatt.disconnect() } catch { /* local handle is already invalid */ }
  }
  const publish = (next: R2ConnectionState) => {
    if (state === next) return state
    state = Object.freeze(next)
    // Consumer callbacks cannot break transport cleanup.
    try { options.onChange?.(state) } catch { /* ignore consumer exception */ }
    return state
  }
  const clearSessionTimer = () => {
    if (sessionTimer !== undefined) clearTimeout(sessionTimer)
    sessionTimer = undefined
  }
  const detachMeasurement = () => {
    if (characteristic && measurementListener) characteristic.removeEventListener(notification, measurementListener)
    measurementListener = undefined
  }
  const detachInfo = () => {
    if (characteristic && infoListener) characteristic.removeEventListener(notification, infoListener)
    infoListener = undefined
  }
  const close = () => {
    if (closed) return
    closed = true
    clearSessionTimer()
    detachInfo()
    detachMeasurement()
    session?.abort()
    for (const cancel of [...cancellations]) cancel()
    device?.removeEventListener('gattserverdisconnected', close)
    options.signal?.removeEventListener('abort', close)
    disconnectGatt()
    releaseIfClosed()
    publish({ kind: 'disconnected' })
  }
  const ensureOpen = () => {
    if (closed || options.signal?.aborted) throw disconnected()
  }
  const ensureConnected = () => {
    ensureOpen()
    if (!gatt?.connected) throw disconnected()
  }

  // Race the browser operation with cancellation and a fixed per-step deadline.
  // Track the actual browser promise independently of the public race. For
  // a local response waiter, track=false: there is no late GATT side effect.
  function bounded<T>(start: () => Promise<T>, ms?: number, track = true): Promise<T> {
    ensureOpen()
    if (track) outstanding += 1
    let raw: Promise<T>
    try { raw = Promise.resolve(start()) }
    catch (error) { raw = Promise.reject(error) }
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (action: () => void) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        cancellations.delete(cancel)
        action()
      }
      const cancel = () => finish(() => reject(disconnected()))
      cancellations.add(cancel)
      if (ms !== undefined) timer = setTimeout(() => finish(() => reject(timeout())), ms)
      const actualSettled = () => {
        if (!track) return
        outstanding -= 1
        if (closed) disconnectGatt()
        releaseIfClosed()
      }
      raw.then(value => {
        actualSettled()
        finish(() => resolve(value))
      }, error => {
        actualSettled()
        finish(() => reject(error))
      })
      // A synchronous browser callback may have closed the handle in start().
      if (closed) cancel()
    })
  }
  const bytesOf = (c: R2Characteristic) => {
    const view = c.value
    if (!view) throw new R2InternalError('R2 прислал пустое уведомление.')
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }

  async function queryIdentity(c: R2Characteristic, cmd: 1 | 2): Promise<string> {
    const stream = createR2FrameStream()
    let buffered = 0
    let received = false
    let accept!: (value: string) => void
    let reject!: (reason: Error) => void
    const response = new Promise<string>((resolve, fail) => { accept = resolve; reject = fail })
    infoListener = () => {
      if (closed) return
      try {
        const bytes = bytesOf(c)
        const { frames, invalid } = stream.push(bytes)
        buffered += bytes.length - frames.reduce((sum, frame) => sum + frame.length, 0)
        if (invalid || frames.length > 1 || (received && bytes.length > 0)) throw new R2InternalError('Некорректный ответ идентификации R2.')
        if (frames.length === 0) return
        const frame = frames[0]
        if (buffered !== 0 || frame[2] !== 0 || frame[3] !== cmd || frame[4] === 0) throw new R2InternalError('Неожиданный ответ идентификации R2.')
        const payload = frame.slice(5, -1)
        if (payload.some(b => b < 0x20 || b > 0x7e)) throw new R2InternalError('Некорректный текст идентификации R2.')
        received = true
        accept(String.fromCharCode(...payload))
      } catch {
        reject(new R2InternalError('Не удалось подтвердить модель или прошивку R2.'))
        close()
      }
    }
    c.addEventListener(notification, infoListener)
    try {
      // Only these two read-only vendor commands may be written by C2.
      // Response listener is installed before writing (synchronous notifications).
      const packet = Uint8Array.from([0xdf, 0xdf, 0, cmd, 0, 0xbe + cmd])
      const [value] = await Promise.all([
        bounded(() => response, STEP_TIMEOUT_MS, false),
        bounded(() => c.writeValueWithResponse(packet), STEP_TIMEOUT_MS),
      ])
      ensureConnected()
      return value
    } finally {
      detachInfo()
    }
  }

  function publishSession(next: R2SessionState): R2ConnectionState {
    if (closed) return state
    if (next.kind === 'complete' || next.kind === 'failed') {
      clearSessionTimer()
      detachMeasurement()
    }
    return publish(next)
  }

  options.signal?.addEventListener('abort', close, { once: true })
  try {
    // No await before the chooser call: preserve transient user activation.
    // Explicit compatibility experiment for browsers that reject optionalServices.
    // No automatic retry, broad scan or relaxation of device identity checks.
    const selected = await bounded(() => bt.requestDevice(options.discovery === 'service-filter'
      ? { filters: [{ namePrefix: 'DiFluid R2', services: [SERVICE] }] }
      : { filters: [{ namePrefix: 'DiFluid R2' }], optionalServices: [SERVICE] }))
    ensureOpen()
    stage = 'DEVICE'
    if (!/^DiFluid R2(?: |$)/i.test(selected.name ?? '') || !selected.gatt) throw new R2InternalError('Выберите рефрактометр DiFluid R2.')
    if (selected.gatt.connected) throw new R2InternalError('R2 уже подключён. Завершите прежнее соединение.')
    device = selected
    gatt = selected.gatt
    device.addEventListener('gattserverdisconnected', close)
    stage = 'GATT'
    await bounded(() => gatt!.connect(), STEP_TIMEOUT_MS)
    ensureConnected()
    stage = 'SERVICE'
    const service = await bounded(() => gatt!.getPrimaryService(SERVICE), STEP_TIMEOUT_MS)
    ensureConnected()
    stage = 'CHARACTERISTIC'
    const c = await bounded(() => service.getCharacteristic(CHARACTERISTIC), STEP_TIMEOUT_MS)
    ensureConnected()
    characteristic = c
    stage = 'CAPABILITIES'
    if (!c.properties.notify || !c.properties.write || typeof c.writeValueWithResponse !== 'function') throw new R2InternalError('R2: неподдерживаемый GATT-интерфейс.')
    stage = 'NOTIFICATIONS'
    await bounded(() => c.startNotifications(), STEP_TIMEOUT_MS)
    ensureConnected()
    stage = 'MODEL'
    const model = await queryIdentity(c, 1)
    if (model !== 'DFT-R102') throw new R2InternalError('Модель R2 не подтверждена. Используйте ручной ввод.')
    stage = 'FIRMWARE'
    const firmware = await queryIdentity(c, 2)
    // Conservative initial allowlist: exact captured combination only.
    // The vendor minimum V212 is not a verified general version parser.
    if (firmware !== 'V230') throw new R2InternalError('Прошивка R2 пока не проверена' + (/^V\d{1,5}$/.test(firmware) ? ': ' + firmware : '') + '. Используйте ручной ввод.')
    // Drain queued information/idle notification events before measurement arm.
    stage = 'STOP-NOTIFICATIONS'
    await bounded(() => c.stopNotifications(), STEP_TIMEOUT_MS)
    ensureConnected()
    return Object.freeze({
      model,
      firmware,
      getState: () => state,
      disconnect: close,
      async arm() {
        ensureConnected()
        if (armed) throw new R2InternalError('Для нового измерения подключите R2 заново.')
        armed = true
        try {
          // No listener while the subscription is being established.
          // User presses the physical R2 button only after arm resolves.
          await bounded(() => c.startNotifications(), STEP_TIMEOUT_MS)
          ensureConnected()
          const armedAt = Date.now()
          session = createR2MeasurementSession(armedAt)
          measurementListener = () => {
            if (closed || !session) return
            try {
              if (!gatt?.connected) { close(); return }
              publishSession(session.push(bytesOf(c), Date.now()))
            } catch {
              close()
            }
          }
          c.addEventListener(notification, measurementListener)
          const initial = session.getState()
          if (initial.kind === 'waiting') {
            sessionTimer = setTimeout(() => {
              if (!closed && session) publishSession(session.tick(Math.max(Date.now(), armedAt + R2_SESSION_TIMEOUT_MS)))
            }, R2_SESSION_TIMEOUT_MS)
          }
          return publishSession(initial)
        } catch (error) {
          close()
          throw error
        }
      },
    })
  } catch (error) {
    close()
    throw connectionFailure(stage, error)
  }
}
