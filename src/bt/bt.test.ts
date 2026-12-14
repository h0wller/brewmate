import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectScale } from './bt'

function createFakeDevice() {
  const device = new EventTarget() as EventTarget & {
    name: string
    gatt: {
      connect: () => Promise<void>
      disconnect: () => void
      getPrimaryServices: () => Promise<unknown[]>
    }
  }
  device.name = 'FUTULA test scale'

  const characteristic = Object.assign(new EventTarget(), {
    uuid: '0000fff4-0000-1000-8000-00805f9b34fb',
    properties: { notify: true, write: true, writeWithoutResponse: false, indicate: false },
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

  const service = {
    uuid: 'fff0',
    getCharacteristics: vi.fn(async () => [characteristic]),
  }
  device.gatt = {
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(() => device.dispatchEvent(new Event('gattserverdisconnected'))),
    getPrimaryServices: vi.fn(async () => [service]),
  }

  return { device, characteristic, service, listenerCount: () => listeners.size }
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

    expect(onConnect).toHaveBeenCalledWith('FUTULA test scale')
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

describe('GATT profile selection', () => {
  it('rejects unknown devices before connecting and cleans up mismatched connections', async () => {
    const { device, characteristic } = createFakeDevice()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    device.name = 'unknown'
    await expect(connectScale(vi.fn(), vi.fn(), vi.fn())).rejects.toThrow('не распознана')
    expect(device.gatt.connect).not.toHaveBeenCalled()
    device.name = 'Decent Scale'
    await expect(connectScale(vi.fn(), vi.fn(), vi.fn())).rejects.toThrow('не соответствует')
    expect(device.gatt.disconnect).toHaveBeenCalledOnce()
    expect(characteristic.startNotifications).not.toHaveBeenCalled()
  })

  it('protects read-only profiles even if the device exposes writable characteristics', async () => {
    const { device, characteristic } = createFakeDevice()
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => device } })
    const handle = await connectScale(vi.fn(), vi.fn(), vi.fn(), undefined,
      () => [{ service: 'fff0', notify: 'fff4' }])
    await expect(handle.write(new Uint8Array([0]))).rejects.toThrow('нет write')
    expect(characteristic.writeValueWithResponse).not.toHaveBeenCalled()
    handle.disconnect()
  })
})
