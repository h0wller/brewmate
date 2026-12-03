import { afterEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  cursor: 0,
  hooks: [] as any[],
  onData: undefined as ((uuid: string, bytes: Uint8Array) => void) | undefined,
  onDisconnect: undefined as (() => void) | undefined,
  driver: {
    id: 'futula-test',
    label: 'FUTULA test scale',
    parse: () => ({ rawG: 25.4, stable: true, unit: 'г' }),
  },
  reset() {
    for (const hook of this.hooks) hook?.cleanup?.()
    this.hooks = []
    this.cursor = 0
    this.onData = undefined
    this.onDisconnect = undefined
  },
  beginRender() {
    this.cursor = 0
  },
}))

vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = harness.cursor++
    if (!(index in harness.hooks)) harness.hooks[index] = initial
    return [
      harness.hooks[index],
      (next: unknown) => {
        harness.hooks[index] = typeof next === 'function'
          ? (next as (value: unknown) => unknown)(harness.hooks[index])
          : next
      },
    ]
  },
  useRef(initial: unknown) {
    const index = harness.cursor++
    if (!(index in harness.hooks)) harness.hooks[index] = { current: initial }
    return harness.hooks[index]
  },
  useEffect(effect: () => void | (() => void), deps?: unknown[]) {
    const index = harness.cursor++
    const previous = harness.hooks[index] as { deps: unknown[] | null; cleanup?: () => void } | undefined
    const previousDeps = previous?.deps ?? null
    const changed = !previous || deps === undefined || previousDeps === null
      ? true
      : deps.length !== previousDeps.length || deps.some((value, i) => value !== previousDeps[i])
    if (changed) {
      previous?.cleanup?.()
      const cleanup = effect()
      harness.hooks[index] = { deps: deps ?? null, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
    }
  },
}))

vi.mock('./bt/bt', () => ({
  btSupported: () => true,
  connectScale: async (
    onData: (uuid: string, bytes: Uint8Array) => void,
    _onInfo: (line: string) => void,
    onConnect: (deviceName: string) => void,
    onDisconnect?: () => void,
  ) => {
    harness.onData = onData
    harness.onDisconnect = onDisconnect
    onConnect('FUTULA test scale')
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

function render(onWeight: (reading: unknown) => void) {
  harness.beginRender()
  return ScaleChip({ onWeight })
}

describe('ScaleChip BLE disconnect integration', () => {
  afterEach(() => harness.reset())

  it('does not replay the pre-disconnect reading when site tare is used before a fresh notification', async () => {
    harness.reset()
    const onWeight = vi.fn()
    let tree = render(onWeight)

    const connect = findButton(tree, 'Подключить весы')
    expect(connect).toBeDefined()
    await connect.props.onClick()

    tree = render(onWeight)
    expect(findButton(tree, 'Tare (сайт)')).toBeDefined()

    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenCalledTimes(1)
    expect(onWeight.mock.calls[0][0]).toMatchObject({
      g: 25.4,
      evidence: { deviceValueG: 25.4, siteTareOffsetG: 0 },
    })

    harness.onDisconnect?.()
    expect(onWeight).toHaveBeenLastCalledWith(null)

    tree = render(onWeight)
    const siteTareAfterDisconnect = findButton(tree, 'Tare (сайт)')
    expect(siteTareAfterDisconnect).toBeDefined()
    siteTareAfterDisconnect.props.onClick()

    // A cached notification is no longer live after disconnect and must not be replayed.
    expect(onWeight).toHaveBeenCalledTimes(2)

    // A fresh notification after reconnection becomes the new current reading.
    harness.onData?.('0000', new Uint8Array())
    tree = render(onWeight)
    const siteTareAfterFreshReading = findButton(tree, 'Tare (сайт)')
    expect(siteTareAfterFreshReading).toBeDefined()
    siteTareAfterFreshReading.props.onClick()

    expect(onWeight).toHaveBeenCalledTimes(4)
    expect(onWeight.mock.calls[2][0]).toMatchObject({ g: 25.4 })
    expect(onWeight.mock.calls[3][0]).toMatchObject({
      g: 0,
      evidence: { deviceValueG: 25.4, siteTareOffsetG: 25.4 },
    })
  })
})
