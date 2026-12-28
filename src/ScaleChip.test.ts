import { afterEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  stateIndex: 0,
  refIndex: 0,
  states: [] as any[],
  refs: [] as any[],
  onData: undefined as ((uuid: string, bytes: Uint8Array) => void) | undefined,
  onDisconnect: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
  writes: [] as number[][],
  disconnects: 0,
  onConnect: undefined as (() => void) | undefined,
  driver: {
    id: 'futula-test',
    label: 'FUTULA test scale',
    parse: () => ({ rawG: 25.4, stable: true, unit: 'г' }),
    tare: () => [1],
    setUnit: (unit: 'g' | 'ml') => [unit === 'g' ? 2 : 3],
  },
  reset() {
    this.stateIndex = 0
    this.refIndex = 0
    this.states = []
    this.refs = []
    this.onData = undefined
    this.onDisconnect = undefined
    this.onConnect = undefined
    this.gate = undefined
    this.writes = []
    this.disconnects = 0
  },
}))

/* Minimal hook harness: the component is exercised without a DOM or extra test dependency. */
vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = harness.stateIndex++
    if (!(index in harness.states)) harness.states[index] = initial
    return [
      harness.states[index],
      (next: unknown) => {
        harness.states[index] = typeof next === 'function'
          ? (next as (value: unknown) => unknown)(harness.states[index])
          : next
      },
    ]
  },
  useRef(initial: unknown) {
    const index = harness.refIndex++
    if (!(index in harness.refs)) harness.refs[index] = { current: initial }
    return harness.refs[index]
  },
  useEffect(effect: () => unknown) {
    effect()
  },
}))

vi.mock('./bt/bt', () => ({
  btSupported: () => true,
  connectScale: async (
    onData: (uuid: string, bytes: Uint8Array) => void,
    _onInfo: (line: string) => void,
    onConnect: (deviceName: string, driver: typeof harness.driver) => void,
    onDisconnect?: () => void,
  ) => {
    harness.onData = onData
    harness.onDisconnect = onDisconnect
    harness.onConnect = () => onConnect('FUTULA test scale', harness.driver)
    await harness.gate
    harness.onConnect()
    return {
      name: 'FUTULA test scale',
      write: async (bytes: Uint8Array) => { harness.writes.push([...bytes]) },
      disconnect: () => { harness.disconnects++ },
    }
  },
  hex: () => '',
}))

vi.mock('./bt/drivers', () => ({
  DRIVERS: [harness.driver],
  pickDriver: () => harness.driver,
}))

import { ScaleChip } from './ScaleChip'

function findText(node: any): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(findText).join('')
  return findText(node.props?.children)
}

function findButton(node: any, text: string): any | undefined {
  if (node == null) return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findButton(child, text)
      if (match) return match
    }
    return undefined
  }
  if (typeof node !== 'object') return undefined
  if (node.type === 'button' && findText(node.props?.children).includes(text)) return node
  return findButton(node.props?.children, text)
}

function render(onWeight: (reading: unknown) => void, receiptTrace = false) {
  harness.stateIndex = 0
  harness.refIndex = 0
  return ScaleChip({ onWeight, receiptTrace })
}

describe('ScaleChip BLE disconnect integration', () => {
  afterEach(() => harness.reset())

  it.each([false, true])('does not replay the pre-disconnect reading with receiptTrace=%s', async receiptTrace => {
    harness.reset()
    const onWeight = vi.fn()
    let tree = render(onWeight, receiptTrace)

    const connect = findButton(tree, 'Подключить весы')
    expect(connect).toBeDefined()
    await connect.props.onClick()

    tree = render(onWeight, receiptTrace)
    expect(findButton(tree, 'Обнулить в приложении')).toBeDefined()

    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenCalledTimes(1)
    expect(onWeight.mock.calls[0][0]).toMatchObject({
      g: 25.4,
      evidence: { deviceValueG: 25.4, siteTareOffsetG: 0 },
    })

    harness.onDisconnect?.()
    expect(onWeight).toHaveBeenLastCalledWith(null)

    tree = render(onWeight, receiptTrace)
    const siteTareAfterDisconnect = findButton(tree, 'Обнулить в приложении')
    expect(siteTareAfterDisconnect).toBeDefined()
    expect(siteTareAfterDisconnect.props.disabled).toBe(true)
    siteTareAfterDisconnect.props.onClick()
    expect(onWeight).toHaveBeenCalledTimes(2)

    // A fresh notification after reconnection becomes the new current reading.
    harness.onConnect?.()
    harness.onData?.('0000', new Uint8Array())
    tree = render(onWeight, receiptTrace)
    const siteTareAfterFreshReading = findButton(tree, 'Обнулить в приложении')
    expect(siteTareAfterFreshReading).toBeDefined()
    siteTareAfterFreshReading.props.onClick()

    expect(onWeight).toHaveBeenCalledTimes(4)
    expect(onWeight.mock.calls[2][0]).toMatchObject({ g: 25.4 })
    if (receiptTrace) {
      expect(onWeight.mock.calls[3][0]).toBeNull()
      // Site tare changes interpretation; only the next notification is evidence.
      harness.onData?.('0000', new Uint8Array())
      expect(onWeight).toHaveBeenCalledTimes(5)
    }
    expect(onWeight.mock.calls[receiptTrace ? 4 : 3][0]).toMatchObject({
      g: 0,
      evidence: { deviceValueG: 25.4, siteTareOffsetG: 25.4 },
    })
  })
  it('keeps the device name informational and device/local tare independent', async () => {
    const onWeight = vi.fn()
    await findButton(render(onWeight, true), 'Подключить весы').props.onClick()
    let tree = render(onWeight, true)
    expect(findButton(tree, 'FUTULA test scale')).toBeUndefined()
    expect(findText(tree)).toContain('FUTULA test scale')
    expect(findText(tree)).toContain('Нет свежего показания')
    expect(findButton(tree, 'Обнулить в приложении').props.disabled).toBe(true)
    harness.onData?.('0000', new Uint8Array())
    tree = render(onWeight, true)
    expect(findText(tree)).toContain('25.4')
    await findButton(tree, 'Обнулить весы').props.onClick()
    expect(harness.writes).toEqual([[1]])
    expect(onWeight).toHaveBeenLastCalledWith(null)
    harness.onData?.('0000', new Uint8Array())
    findButton(render(onWeight, true), 'Обнулить в приложении').props.onClick()
    expect(harness.writes).toEqual([[1]])
    expect(onWeight).toHaveBeenLastCalledWith(null)
    expect(findText(render(onWeight, true))).toContain('Тара приложения: 25.4 г')
    await findButton(render(onWeight, true), 'Миллилитры').props.onClick()
    expect(harness.writes).toEqual([[1], [3]])
    findButton(render(onWeight, true), 'Отключить весы').props.onClick()
    expect(harness.disconnects).toBe(1)
    expect(findText(render(onWeight, true))).not.toContain('25.4')
  })

  it('cancels a pending connection without accepting its late result', async () => {
    let finish!: () => void
    harness.gate = new Promise<void>(resolve => { finish = resolve })
    const onWeight = vi.fn()
    const connecting = findButton(render(onWeight, true), 'Подключить весы').props.onClick()
    let tree = render(onWeight, true)
    expect(findText(tree)).toContain('Подключение…')
    findButton(tree, 'Отменить подключение').props.onClick()
    tree = render(onWeight, true)
    expect(findText(tree)).toContain('Подключение отменено')
    expect(findButton(tree, 'Подключить весы')).toBeDefined()
    finish()
    await connecting
    expect(harness.disconnects).toBe(1)
    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenCalledTimes(1)
    expect(onWeight).toHaveBeenLastCalledWith(null)
    tree = render(onWeight, true)
    expect(findText(tree)).not.toContain('FUTULA test scale')
    expect(findButton(tree, 'Подключить весы')).toBeDefined()
  })

})
