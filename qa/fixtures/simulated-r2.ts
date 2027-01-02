export async function installSimulatedR2(page: import('@playwright/test').Page, awaitPhysicalPress = false) {
  await page.addInitScript(awaitPhysicalPress => {
    const hex = (s: string) => Uint8Array.from(s.split(' ').map(b => Number.parseInt(b, 16)))
    const model = hex('DF DF 00 01 08 44 46 54 2D 52 31 30 32 B7')
    const firmware = hex('DF DF 00 02 04 56 32 33 30 AF')
    const single = hex('DF DF 03 00 03 00 0B 00 CF DF DF 03 00 03 00 00 00 C4 DF DF 03 00 06 01 00 BB 00 B3 00 36 DF DF 03 00 07 02 03 2B 00 02 0E 55 5D')
    const emit = (target: EventTarget & { value: DataView }, bytes: Uint8Array) => {
      target.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      target.dispatchEvent(new Event('characteristicvaluechanged'))
    }
    const makeDevice = () => {
      const device = new EventTarget()
      Object.defineProperty(device, 'name', { value: 'DiFluid R2 QA-СИМ' })
      let notifyStarts = 0
      const characteristic = Object.assign(new EventTarget(), {
        properties: { notify: true, write: true },
        value: new DataView(new ArrayBuffer(0)),
        startNotifications: async () => {
          notifyStarts += 1
          // 1-й запуск — при подключении, 2-й — arm() перед измерением.
          if (notifyStarts === 2) {
            if (awaitPhysicalPress) Object.assign(window, { qaPressR2: () => emit(characteristic, single) })
            else setTimeout(() => emit(characteristic, single), 40)
          }
          return characteristic
        },
        stopNotifications: async () => characteristic,
        writeValueWithResponse: async (bytes: Uint8Array) => {
          emit(characteristic, bytes[3] === 1 ? model : firmware)
        },
      })
      const gatt = {
        connected: false,
        connect: async () => { gatt.connected = true; return gatt },
        disconnect: () => {
          if (!gatt.connected) return
          gatt.connected = false
          device.dispatchEvent(new Event('gattserverdisconnected'))
        },
        getPrimaryService: async () => ({ getCharacteristic: async () => characteristic }),
      }
      if (awaitPhysicalPress) Object.assign(window, { qaDisconnectR2: () => gatt.disconnect() })
      Object.defineProperty(device, 'gatt', { value: gatt })
      return device
    }
    const requested: unknown[] = []
    Object.assign(window, { qaR2RequestedOptions: requested })
    Object.defineProperty(navigator, 'bluetooth', {
      configurable: true,
      value: { requestDevice: async (options: unknown) => {
        requested.push(options)
        return makeDevice()
      } },
    })
  }, awaitPhysicalPress)
}
