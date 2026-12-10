import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectR2, r2BluetoothSupported } from './difluidR2Connection'
import type { R2Connection } from './difluidR2Connection'

// Captured DFT-R102/V230 identity and single result frames, DiFluid Korea,
// CC BY 4.0, https://github.com/difluid-korea/difluid-ble-guide/blob/26e427c38e2b29d8c244692ab36af5d507046d97/r2/protocol.md
const hex = (s: string) => Uint8Array.from(s.split(' ').map(b => Number.parseInt(b, 16)))
const model = hex('DF DF 00 01 08 44 46 54 2D 52 31 30 32 B7')
const firmware = hex('DF DF 00 02 04 56 32 33 30 AF')
const single = hex('DF DF 03 00 03 00 0B 00 CF DF DF 03 00 03 00 00 00 C4 DF DF 03 00 06 01 00 BB 00 B3 00 36 DF DF 03 00 07 02 03 2B 00 02 0E 55 5D')
const info = (cmd: number, value: string) => {
  const b = [0xdf, 0xdf, 0, cmd, value.length, ...Array.from(value, c => c.charCodeAt(0))]
  return Uint8Array.from([...b, b.reduce((sum, n) => sum + n, 0) & 255])
}
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}
const handles: R2Connection[] = []
function fake() {
  const device = Object.assign(new EventTarget(), { name: 'DiFluid R2 123456' })
  const characteristic = Object.assign(new EventTarget(), {
    properties: { notify: true, write: true },
    value: new DataView(new ArrayBuffer(0)),
    startNotifications: vi.fn(async (): Promise<void> => undefined),
    stopNotifications: vi.fn(async (): Promise<void> => undefined),
    writeValueWithResponse: vi.fn(async (_bytes: Uint8Array): Promise<void> => undefined),
  })
  const emit = (bytes: Uint8Array) => {
    // Offset view catches accidental consumption of the whole backing buffer.
    const padded = Uint8Array.from([0xaa, ...bytes, 0xbb])
    characteristic.value = new DataView(padded.buffer, 1, bytes.length)
    characteristic.dispatchEvent(new Event('characteristicvaluechanged'))
  }
  characteristic.writeValueWithResponse.mockImplementation(async bytes => {
    emit(bytes[3] === 1 ? model : firmware)
  })
  const service = { getCharacteristic: vi.fn(async (_uuid: number) => characteristic) }
  const gatt = {
    connected: false,
    connect: vi.fn(async () => { gatt.connected = true; return gatt }),
    disconnect: vi.fn(() => {
      gatt.connected = false
      device.dispatchEvent(new Event('gattserverdisconnected'))
    }),
    getPrimaryService: vi.fn(async (_uuid: number) => service),
  }
  const selected = Object.assign(device, { gatt })
  const requestDevice = vi.fn(async (_options: unknown) => selected)
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  return { device: selected, characteristic, service, gatt, requestDevice, emit }
}
async function open(options: Parameters<typeof connectR2>[0] = {}) {
  const connection = await connectR2(options)
  handles.push(connection)
  return connection
}
afterEach(() => {
  for (const handle of handles.splice(0)) handle.disconnect()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('R2 Web Bluetooth connection (synthetic GATT transport)', () => {
  describe('diagnostics for nonstandard browser bridge failures (#193)', () => {
    it('identifies chooser failure without exposing the bridge payload and permits retry', async () => {
      const f = fake()
      f.requestDevice.mockRejectedValueOnce({ name: 'NetworkError', message: 'private-device-identifier' })
      await expect(connectR2()).rejects.toMatchObject({
        message: expect.stringContaining('R2-CHOOSER/NetworkError'),
      })
      expect(f.gatt.connect).not.toHaveBeenCalled()
      expect((await open()).getState()).toEqual({ kind: 'ready' })
    })
    it.each(['GATT', 'SERVICE', 'CHARACTERISTIC', 'NOTIFICATIONS', 'MODEL', 'STOP-NOTIFICATIONS'] as const)(
      'reports %s failures as safe errors, releases the connection, and never writes new commands', async stage => {
        const f = fake()
        const rejection = { name: 'NetworkError', message: 'private-device-identifier' }
        if (stage === 'GATT') f.gatt.connect.mockRejectedValueOnce(rejection)
        if (stage === 'SERVICE') f.gatt.getPrimaryService.mockRejectedValueOnce(rejection)
        if (stage === 'CHARACTERISTIC') f.service.getCharacteristic.mockRejectedValueOnce(rejection)
        if (stage === 'NOTIFICATIONS') f.characteristic.startNotifications.mockRejectedValueOnce(rejection)
        if (stage === 'MODEL') f.characteristic.writeValueWithResponse.mockRejectedValueOnce(rejection)
        if (stage === 'STOP-NOTIFICATIONS') f.characteristic.stopNotifications.mockRejectedValueOnce(rejection)
        const failure: unknown = await connectR2().then(() => null, error => error)
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toContain('R2-' + stage + '/NetworkError')
        expect((failure as Error).message).not.toContain('private-device-identifier')
        expect(f.gatt.connected).toBe(false)
        expect(f.characteristic.writeValueWithResponse.mock.calls.every(([bytes]) =>
          bytes.length === 6 && (bytes[3] === 1 || bytes[3] === 2))).toBe(true)
        expect((await open()).getState()).toEqual({ kind: 'ready' })
      },
    )
    it('does not disclose arbitrary rejection names, strings or getters', async () => {
      const f = fake()
      for (const rejection of ['private-device-identifier', { name: 'private-device-identifier' },
        { get name() { throw new Error('private-device-identifier') } }]) {
        f.requestDevice.mockRejectedValueOnce(rejection)
        const failure: unknown = await connectR2().then(() => null, error => error)
        expect(failure).toBeInstanceOf(Error)
        expect((failure as Error).message).toContain('R2-CHOOSER/unknown')
        expect((failure as Error).message).not.toContain('private-device-identifier')
      }
    })
  })

  it('reports unsupported browser and refuses connection without a chooser', async () => {
    vi.stubGlobal('navigator', {})
    expect(r2BluetoothSupported()).toBe(false)
    await expect(connectR2()).rejects.toThrow()
  })
  it('explicit alternative discovery requests R2 name and service in one filter, without optionalServices', async () => {
    const f = fake()
    const handle = await open({ discovery: 'service-filter' })
    expect(f.requestDevice).toHaveBeenCalledTimes(1)
    expect(f.requestDevice).toHaveBeenCalledWith({ filters: [{ namePrefix: 'DiFluid R2', services: [0x00ff] }] })
    expect(handle.model).toBe('DFT-R102')
    expect(handle.firmware).toBe('V230')
  })
  it('alternate discovery refuses a wrong selected name before GATT', async () => {
    const f = fake()
    f.device.name = 'Other device'
    await expect(connectR2({ discovery: 'service-filter' })).rejects.toThrow()
    expect(f.gatt.connect).not.toHaveBeenCalled()
    expect(f.characteristic.writeValueWithResponse).not.toHaveBeenCalled()
    expect(f.requestDevice).toHaveBeenCalledTimes(1)
  })
  it('requests only R2 names and service; reads exact identity with response writes only', async () => {
    const f = fake()
    expect(r2BluetoothSupported()).toBe(true)
    const handle = await open()
    expect(f.requestDevice).toHaveBeenCalledWith({ filters: [{ namePrefix: 'DiFluid R2' }], optionalServices: [0x00ff] })
    expect(f.gatt.getPrimaryService).toHaveBeenCalledWith(0x00ff)
    expect(f.service.getCharacteristic).toHaveBeenCalledWith(0xaa01)
    expect(f.characteristic.writeValueWithResponse.mock.calls.map(([bytes]) => [...bytes])).toEqual([
      [...hex('DF DF 00 01 00 BF')], [...hex('DF DF 00 02 00 C0')],
    ])
    expect(handle.model).toBe('DFT-R102')
    expect(handle.firmware).toBe('V230')
    expect(handle.getState()).toEqual({ kind: 'ready' })
  })
  it.each([{ cmd: 1, value: 'R3' }, { cmd: 2, value: 'V211' }, { cmd: 2, value: 'V240' }, { cmd: 2, value: 'T003' }])('refuses unverified identity $value', async ({ cmd, value }) => {
    const f = fake()
    f.characteristic.writeValueWithResponse.mockImplementation(async bytes => {
      emitIdentity(bytes)
    })
    function emitIdentity(bytes: Uint8Array) {
      f.emit(bytes[3] === cmd ? info(cmd, value) : bytes[3] === 1 ? model : firmware)
    }
    await expect(connectR2()).rejects.toThrow()
    expect(f.gatt.connected).toBe(false)
  })
  it('rejects wrong device name and missing notification property', async () => {
    const f = fake()
    f.device.name = 'Other 123456'
    await expect(connectR2()).rejects.toThrow()
    expect(f.gatt.connect).not.toHaveBeenCalled()
    f.device.name = 'DiFluid R2 123456'
    f.characteristic.properties.notify = false
    await expect(connectR2()).rejects.toThrow()
    expect(f.gatt.connected).toBe(false)
  })
  it('handles fragmented identity responses and validates the expected command', async () => {
    const f = fake()
    f.characteristic.writeValueWithResponse.mockImplementation(async bytes => {
      const response = bytes[3] === 1 ? model : firmware
      f.emit(response.slice(0, 4))
      f.emit(response.slice(4))
    })
    const h = await open()
    expect(h.firmware).toBe('V230')
    h.disconnect()
    f.characteristic.writeValueWithResponse.mockImplementation(async () => f.emit(firmware))
    await expect(connectR2()).rejects.toThrow()
  })
  it('ignores idle packets, fences notification subscription, then accepts exactly one physical-button sequence', async () => {
    const f = fake()
    const onChange = vi.fn()
    const h = await open({ onChange })
    f.emit(single)
    expect(h.getState()).toEqual({ kind: 'ready' })
    expect(await h.arm()).toEqual({ kind: 'waiting' })
    expect(f.characteristic.stopNotifications).toHaveBeenCalled()
    f.emit(single)
    expect(h.getState()).toMatchObject({ kind: 'complete', result: { tdsPercent: 8.11 } })
    const done = h.getState()
    f.emit(single)
    expect(h.getState()).toEqual(done)
    await expect(h.arm()).rejects.toThrow()
    expect(f.characteristic.writeValueWithResponse).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenCalledWith(done)
  })
  it('disconnect invalidates a completed result, ignores old notifications and never reconnects', async () => {
    vi.useFakeTimers()
    const f = fake()
    const change = vi.fn()
    const h = await open({ onChange: change })
    await h.arm()
    f.emit(single)
    f.gatt.disconnect()
    expect(h.getState()).toEqual({ kind: 'disconnected' })
    const calls = change.mock.calls.length
    f.emit(single)
    await vi.advanceTimersByTimeAsync(130000)
    expect(change).toHaveBeenCalledTimes(calls)
    expect(f.gatt.connect).toHaveBeenCalledTimes(1)
    await expect(h.arm()).rejects.toThrow()
  })
  it('times out a waiting arm without relying on another packet', async () => {
    vi.useFakeTimers()
    const f = fake()
    const h = await open()
    await h.arm()
    await vi.advanceTimersByTimeAsync(120000)
    expect(h.getState()).toEqual({ kind: 'failed', reason: 'timeout' })
    f.emit(single)
    expect(h.getState()).toEqual({ kind: 'failed', reason: 'timeout' })
  })
  it('times out missing identity response and closes GATT', async () => {
    vi.useFakeTimers()
    const f = fake()
    f.characteristic.writeValueWithResponse.mockImplementation(async () => undefined)
    const task = connectR2()
    const assertion = expect(task).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10000)
    await assertion
    expect(f.gatt.connected).toBe(false)
  })
  it('pre-aborted signal never opens chooser; abort on ready closes connection', async () => {
    const f = fake()
    const controller = new AbortController()
    controller.abort()
    await expect(connectR2({ signal: controller.signal })).rejects.toThrow()
    expect(f.requestDevice).not.toHaveBeenCalled()
    const c = new AbortController()
    const h = await open({ signal: c.signal })
    c.abort()
    expect(h.getState()).toEqual({ kind: 'disconnected' })
    expect(f.gatt.connected).toBe(false)
  })
  it('holds a single connection lease during chooser and rejects late chooser after cancellation', async () => {
    const f = fake()
    const c = new AbortController()
    const pending = deferred<typeof f.device>()
    f.requestDevice.mockImplementationOnce(() => pending.promise)
    const task = connectR2({ signal: c.signal })
    const assertion = expect(task).rejects.toThrow()
    await expect(connectR2()).rejects.toThrow()
    c.abort()
    pending.resolve(f.device)
    await assertion
    expect(f.gatt.connect).not.toHaveBeenCalled()
    await open()
  })
  it('late GATT connection after abort is closed before another connection can start', async () => {
    const f = fake()
    const c = new AbortController()
    const pending = deferred<void>()
    f.gatt.connect.mockImplementationOnce(async () => { await pending.promise; f.gatt.connected = true; return f.gatt })
    const task = connectR2({ signal: c.signal })
    const assertion = expect(task).rejects.toThrow()
    await vi.waitFor(() => expect(f.gatt.connect).toHaveBeenCalledTimes(1))
    c.abort()
    await assertion
    await expect(connectR2()).rejects.toThrow()
    pending.resolve()
    // connected is initially false, so wait for the late connection's actual cleanup.
    await vi.waitFor(() => expect(f.gatt.disconnect).toHaveBeenCalledTimes(1))
    expect(f.gatt.connected).toBe(false)
    await open()
  })
  it('does not accept notifications during a pending arm or after cancelling it', async () => {
    const f = fake()
    const h = await open()
    const pending = deferred<void>()
    f.characteristic.startNotifications.mockImplementationOnce(() => pending.promise)
    const arming = h.arm()
    const assertion = expect(arming).rejects.toThrow()
    f.emit(single)
    expect(h.getState()).toEqual({ kind: 'ready' })
    h.disconnect()
    pending.resolve()
    await assertion
    f.emit(single)
    expect(h.getState()).toEqual({ kind: 'disconnected' })
  })
})
