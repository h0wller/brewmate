import { afterEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  stateIndex: 0,
  refIndex: 0,
  states: [] as any[],
  refs: [] as any[],
  onData: undefined as ((uuid: string, bytes: Uint8Array) => void) | undefined,
  onDisconnect: undefined as (() => void) | undefined,
  onConnect: undefined as (() => void) | undefined,
  driver: {
    id: 'futula-test',
    label: 'FUTULA test scale',
    parse: () => ({ rawG: 25.4, stable: true, unit: 'г' }),
  },
  reset() {
    this.stateIndex = 0
    this.refIndex = 0
    this.states = []
    this.refs = []
    this.onData = undefined
    this.onDisconnect = undefined
    this.onConnect = undefined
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
    harness.onConnect()
    return {
      name: 'FUTULA test scale',
      write: async () => {},
      disconnect: vi.fn(),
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
    expect(findButton(tree, 'Tare (сайт)')).toBeDefined()

    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenCalledTimes(1)
    expect(onWeight.mock.calls[0][0]).toMatchObject({
      g: 25.4,
      evidence: { deviceValueG: 25.4, siteTareOffsetG: 0 },
    })

    harness.onDisconnect?.()
    expect(onWeight).toHaveBeenLastCalledWith(null)

    tree = render(onWeight, receiptTrace)
    const siteTareAfterDisconnect = findButton(tree, 'Tare (сайт)')
    expect(siteTareAfterDisconnect).toBeDefined()
    siteTareAfterDisconnect.props.onClick()
    expect(onWeight).toHaveBeenCalledTimes(2)

    // A fresh notification after reconnection becomes the new current reading.
    harness.onConnect?.()
    harness.onData?.('0000', new Uint8Array())
    tree = render(onWeight, receiptTrace)
    const siteTareAfterFreshReading = findButton(tree, 'Tare (сайт)')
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
})
