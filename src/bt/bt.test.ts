import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectScale } from './bt'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function createFakeDevice() {
  const device = new EventTarget() as EventTarget & {
    name: string
    gatt: {
      connect: () => Promise<void>
      disconnect: () => void
      getPrimaryServices: () => Promise<unknown[]>
    }
  }
  device.name = 'LFSmart Scale'

  const characteristic = Object.assign(new EventTarget(), {
    uuid: '0000fff4-0000-1000-8000-00805f9b34fb',
    properties: { notify: true, write: false, writeWithoutResponse: false, indicate: false },
    value: new DataView(new Uint8Array([1]).buffer),
    startNotifications: vi.fn(async () => undefined),
    stopNotifications: vi.fn(async () => undefined),
    writeValueWithResponse: vi.fn(async () => undefined),
  })
  // Track real listener registration so tests can detect leaked handlers.
  const listeners = new Set<EventListenerOrEventListenerObject>()
  const addListener = characteristic.addEventListener.bind(characteristic)
  const removeListener = characteristic.removeEventListener.bind(characteristic)
  characteristic.addEventListener = (type, listener, options) => {
    if (type === 'characteristicvaluechanged' && listener) listeners.add(listener)
    addListener(type, listener, options)
  }
  characteristic.removeEventListener = (type, listener, options) => {
    if (type === 'characteristicvaluechanged' && listener) listeners.delete(listener)
    removeListener(type, listener, options)
  }

  const writer = { uuid: '0000fff1-0000-1000-8000-00805f9b34fb', properties: { write: true }, writeValueWithResponse: vi.fn(async () => undefined) }
  const unrelated = Object.assign(new EventTarget(), { uuid: '0000fff5-0000-1000-8000-00805f9b34fb', properties: { notify: true, write: true }, startNotifications: vi.fn(async () => undefined), stopNotifications: vi.fn(async () => undefined), writeValueWithResponse: vi.fn(async () => undefined) })
  const service = {
    uuid: '0000fff0-0000-1000-8000-00805f9b34fb',
    getCharacteristics: vi.fn(async () => [characteristic, writer, unrelated]),
  }
  device.gatt = {
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(() => device.dispatchEvent(new Event('gattserverdisconnected'))),
    getPrimaryServices: vi.fn(async () => [service]),
  }

  return { device, characteristic, service, writer, unrelated, listenerCount: () => listeners.size }
}

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('connectScale disconnect lifecycle', () => {
  it('notifies the consumer immediately when an automatic GATT disconnect invalidates the live reading', async () => {
    vi.useFakeTimers()
    const { device } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const onDisconnect = vi.fn()
    const onInfo = vi.fn()
    const onConnect = vi.fn()

    const handle = await connectScale(
      vi.fn(),
      onInfo,
      onConnect,
      onDisconnect,
    )

    expect(onConnect).toHaveBeenCalledWith('LFSmart Scale', expect.objectContaining({ id: 'futula' }))
    device.dispatchEvent(new Event('gattserverdisconnected'))

    expect(onDisconnect).toHaveBeenCalledTimes(1)
    expect(onInfo).toHaveBeenCalledWith(expect.stringContaining('переподключаюсь'))

    const gatt = device.gatt as unknown as { connect: ReturnType<typeof vi.fn> }
    expect(gatt.connect).toHaveBeenCalledTimes(1)
    handle.disconnect()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(gatt.connect).toHaveBeenCalledTimes(1)
  })

  it('reconnects after the delay when the user has not manually disconnected', async () => {
    vi.useFakeTimers()
    const { device } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const onInfo = vi.fn()
    const onConnect = vi.fn()
    const onDisconnect = vi.fn()

    const handle = await connectScale(vi.fn(), onInfo, onConnect, onDisconnect)
    device.dispatchEvent(new Event('gattserverdisconnected'))

    expect(onDisconnect).toHaveBeenCalledTimes(1)
    expect(onConnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(onConnect).toHaveBeenCalledTimes(2)
    expect(onInfo).toHaveBeenCalledWith('✔ переподключено')
    handle.disconnect()
  })

  it('ignores delayed notifications from an invalidated GATT generation', async () => {
    vi.useFakeTimers()
    const { device, characteristic } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const onData = vi.fn()
    const onDisconnect = vi.fn()
    const onConnect = vi.fn()

    const handle = await connectScale(onData, vi.fn(), onConnect, onDisconnect)
    const notify = () => characteristic.dispatchEvent(new Event('characteristicvaluechanged'))

    notify()
    expect(onData).toHaveBeenCalledTimes(1)

    device.dispatchEvent(new Event('gattserverdisconnected'))
    expect(onDisconnect).toHaveBeenCalledTimes(1)

    // A notification already queued by the old connection must not restore stale live data.
    notify()
    expect(onData).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(onConnect).toHaveBeenCalledTimes(2)

    // The new connection's listener accepts fresh data; the old listener remains inert.
    notify()
    expect(onData).toHaveBeenCalledTimes(2)

    handle.disconnect()
    notify()
    expect(onData).toHaveBeenCalledTimes(2)
  })

  it('does not report a manual disconnect as an unexpected device loss', async () => {
    const { device } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const onDisconnect = vi.fn()

    const handle = await connectScale(vi.fn(), vi.fn(), vi.fn(), onDisconnect)
    handle.disconnect()

    expect(onDisconnect).not.toHaveBeenCalled()
  })
  it('drains a notification queued before disconnect before subscribing to the new GATT generation', async () => {
    vi.useFakeTimers()
    const { device, characteristic } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const onData = vi.fn()
    const onDisconnect = vi.fn()
    const handle = await connectScale(onData, vi.fn(), vi.fn(), onDisconnect)

    // Model a notification task queued before GATT loss but dispatched only after reconnect.
    const queuedOldNotification = new Event('characteristicvaluechanged')
    let queued = true
    characteristic.value = new DataView(new Uint8Array([0x11]).buffer)
    const stopNotifications = vi.fn(async () => {
      if (queued) {
        queued = false
        characteristic.dispatchEvent(queuedOldNotification)
      }
    })
    Object.assign(characteristic, { stopNotifications })

    device.dispatchEvent(new Event('gattserverdisconnected'))
    expect(onDisconnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(stopNotifications).toHaveBeenCalledTimes(1)

    // If the queue-drain barrier was skipped, this old event now reaches the new listener.
    if (queued) {
      queued = false
      characteristic.dispatchEvent(queuedOldNotification)
    }
    expect(onData).not.toHaveBeenCalled()

    characteristic.value = new DataView(new Uint8Array([0x22]).buffer)
    characteristic.dispatchEvent(new Event('characteristicvaluechanged'))
    expect(onData).toHaveBeenCalledTimes(1)

    handle.disconnect()
  })

  it('keeps one active notification listener across repeated reconnect cycles', async () => {
    vi.useFakeTimers()
    const { device, characteristic } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const onData = vi.fn()
    const handle = await connectScale(onData, vi.fn(), vi.fn(), vi.fn())
    const notify = () => characteristic.dispatchEvent(new Event('characteristicvaluechanged'))

    notify()
    expect(onData).toHaveBeenCalledTimes(1)

    for (let cycle = 1; cycle <= 2; cycle++) {
      device.dispatchEvent(new Event('gattserverdisconnected'))
      notify()
      expect(onData).toHaveBeenCalledTimes(cycle)
      await vi.advanceTimersByTimeAsync(2_000)
      notify()
      // Exactly one listener is attached after each reconnect; stale ones were removed.
      expect(onData).toHaveBeenCalledTimes(cycle + 1)
    }

    expect(characteristic.stopNotifications).toHaveBeenCalledTimes(2)
    handle.disconnect()
  })

  it('removes the previous connection listener as soon as GATT is lost', async () => {
    vi.useFakeTimers()
    const { device, listenerCount } = createFakeDevice()
    vi.stubGlobal('navigator', {
      bluetooth: { requestDevice: vi.fn(async () => device) },
    })
    const handle = await connectScale(vi.fn(), vi.fn(), vi.fn(), vi.fn())
    expect(listenerCount()).toBe(1)

    for (let cycle = 1; cycle <= 2; cycle++) {
      device.dispatchEvent(new Event('gattserverdisconnected'))
      // The old generation's handler is detached immediately, not left to pile up.
      expect(listenerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(listenerCount()).toBe(1)
    }

    handle.disconnect()
    expect(listenerCount()).toBe(0)
  })

})

describe('GATT identity boundary', () => {
  it('refuses an unknown device before connecting, even if it advertises the same services', async () => {
    const { device, writer, unrelated } = createFakeDevice()
    device.name = 'Other scale'
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const onData = vi.fn(), onConnect = vi.fn()
    await expect(connectScale(onData, vi.fn(), onConnect)).rejects.toThrow()
    expect(device.gatt.connect).not.toHaveBeenCalled()
    expect(onConnect).not.toHaveBeenCalled()
    expect(writer.writeValueWithResponse).not.toHaveBeenCalled()
    expect(unrelated.writeValueWithResponse).not.toHaveBeenCalled()
  })

  it('refuses a matched name with a missing profile writer, without subscribing or connecting successfully', async () => {
    const { device, service, characteristic, unrelated } = createFakeDevice()
    service.getCharacteristics.mockResolvedValue([characteristic, unrelated] as any)
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const onConnect = vi.fn()
    await expect(connectScale(vi.fn(), vi.fn(), onConnect)).rejects.toThrow()
    expect(onConnect).not.toHaveBeenCalled()
    expect(characteristic.startNotifications).not.toHaveBeenCalled()
    expect(device.gatt.disconnect).toHaveBeenCalled()
  })

  it('only writes to the declared characteristic and only subscribes to the declared notification', async () => {
    const { device, writer, unrelated, characteristic } = createFakeDevice()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const onData = vi.fn()
    const handle = await connectScale(onData, vi.fn(), vi.fn())
    const message = new Uint8Array([0x06, 0x0f, 0, 0])
    await handle.write(message)
    expect(writer.writeValueWithResponse).toHaveBeenCalledWith(message)
    expect(unrelated.writeValueWithResponse).not.toHaveBeenCalled()
    expect(unrelated.startNotifications).not.toHaveBeenCalled()
    characteristic.dispatchEvent(new Event('characteristicvaluechanged'))
    expect(onData).toHaveBeenCalledTimes(1)
    handle.disconnect()
  })

  it('refuses spoofed short UUID in a non-Bluetooth-base namespace', async () => {
    const { device, characteristic } = createFakeDevice()
    characteristic.uuid = '0000fff4-aaaa-bbbb-cccc-dddddddddddd'
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    await expect(connectScale(vi.fn(), vi.fn(), vi.fn())).rejects.toThrow()
  })

  it('does not rebind after reconnect to a different GATT profile', async () => {
    vi.useFakeTimers()
    const { device, service, characteristic, writer, unrelated } = createFakeDevice()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const onConnect = vi.fn(), onData = vi.fn()
    const handle = await connectScale(onData, vi.fn(), onConnect)
    device.dispatchEvent(new Event('gattserverdisconnected'))
    service.getCharacteristics.mockResolvedValue([characteristic, unrelated] as any)
    await vi.advanceTimersByTimeAsync(2000)
    await expect(handle.write(new Uint8Array([6,15,0,0]))).rejects.toThrow()
    expect(onConnect).toHaveBeenCalledTimes(1)
    expect(writer.writeValueWithResponse).not.toHaveBeenCalled()
    expect(unrelated.writeValueWithResponse).not.toHaveBeenCalled()
    handle.disconnect()
  })
})

describe('command lifecycle', () => {
  it('only sends a documented handshake on a live connection, not after a disconnect', async () => {
    vi.useFakeTimers()
    const { device, writer, unrelated } = createFakeDevice()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const handle = await connectScale(vi.fn(), vi.fn(), vi.fn())
    device.dispatchEvent(new Event('gattserverdisconnected'))
    await vi.advanceTimersByTimeAsync(600)
    expect(writer.writeValueWithResponse).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(writer.writeValueWithResponse).toHaveBeenCalledExactlyOnceWith(new Uint8Array([6,15,0,0]))
    expect(unrelated.writeValueWithResponse).not.toHaveBeenCalled()
    handle.disconnect()
    await vi.advanceTimersByTimeAsync(600)
    expect(writer.writeValueWithResponse).toHaveBeenCalledTimes(1)
  })

  it('rejects arbitrary hex even on a confirmed scale and does not retry blindly on write failure', async () => {
    vi.useFakeTimers()
    const { device, writer } = createFakeDevice()
    const fallback = vi.fn(async () => undefined)
    Object.assign(writer, { writeValueWithoutResponse: fallback })
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const handle = await connectScale(vi.fn(), vi.fn(), vi.fn())
    await expect(handle.write(new Uint8Array([1,2,3]))).rejects.toThrow()
    expect(writer.writeValueWithResponse).not.toHaveBeenCalled()
    writer.writeValueWithResponse.mockRejectedValueOnce(new Error('uncertain'))
    await expect(handle.write(new Uint8Array([6,15,0,0]))).rejects.toThrow('uncertain')
    expect(writer.writeValueWithResponse).toHaveBeenCalledTimes(1)
    expect(fallback).not.toHaveBeenCalled()
    handle.disconnect()
  })

  it('does not connect a device selected after the timer screen has gone away', async () => {
    const { device } = createFakeDevice()
    const selection = deferred<typeof device>()
    const controller = new AbortController()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: () => selection.promise } })
    const result = connectScale(vi.fn(), vi.fn(), vi.fn(), vi.fn(), controller.signal)
    controller.abort()
    selection.resolve(device)
    await expect(result).rejects.toThrow()
    expect(device.gatt.connect).not.toHaveBeenCalled()
  })

  it('cleans up an in-flight GATT connect after cancellation', async () => {
    const { device, writer } = createFakeDevice()
    const connected = deferred<void>()
    const entered = deferred<void>()
    Object.assign(device.gatt, { connect: () => { entered.resolve(); return connected.promise } })
    const controller = new AbortController()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const result = connectScale(vi.fn(), vi.fn(), vi.fn(), vi.fn(), controller.signal)
    await entered.promise
    controller.abort()
    connected.resolve()
    await expect(result).rejects.toThrow()
    expect(device.gatt.disconnect).toHaveBeenCalled()
    expect(writer.writeValueWithResponse).not.toHaveBeenCalled()
  })
})
