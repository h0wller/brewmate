import { afterEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  stateIndex: 0,
  refIndex: 0,
  states: [] as any[],
  refs: [] as any[],
  onInfo: undefined as ((line: string) => void) | undefined,
  onData: undefined as ((uuid: string, bytes: Uint8Array) => void) | undefined,
  onDisconnect: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
  writes: [] as number[][],
  failWrite: false,
  disconnects: 0,
  onConnect: undefined as (() => void) | undefined,
  driver: {
    id: 'futula-test',
    label: 'FUTULA test scale',
    parse: () => ({ rawG: 25.4, stable: true, unit: 'г' }),
    tare: (() => [1]) as (() => number[]) | undefined,
    setUnit: (unit: 'g' | 'ml') => [unit === 'g' ? 2 : 3],
  },
  reset() {
    this.stateIndex = 0
    this.refIndex = 0
    this.states = []
    this.refs = []
    this.onInfo = undefined
    this.onData = undefined
    this.onDisconnect = undefined
    this.onConnect = undefined
    this.gate = undefined
    this.writes = []
    this.failWrite = false
    this.driver.tare = () => [1]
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
    harness.onInfo = _onInfo
    harness.onData = onData
    harness.onDisconnect = onDisconnect
    harness.onConnect = () => onConnect('FUTULA test scale', harness.driver)
    await harness.gate
    harness.onConnect()
    return {
      name: 'FUTULA test scale',
      write: async (bytes: Uint8Array) => {
        harness.writes.push([...bytes])
        if (harness.failWrite) throw new Error('fixture write failure')
      },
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

function render(onWeight: (reading: unknown) => void, receiptTrace = false, inline?: Parameters<typeof ScaleChip>[0]['inline']) {
  harness.stateIndex = 0
  harness.refIndex = 0
  return ScaleChip({ onWeight, receiptTrace, inline })
}

describe('ScaleChip BLE disconnect integration', () => {
  afterEach(() => harness.reset())

  it.each([false, true])('does not replay the pre-disconnect reading with receiptTrace=%s', async receiptTrace => {
    harness.reset()
    harness.driver.tare = undefined // synthetic unsupported operation; no production driver is added
    const onWeight = vi.fn()
    let tree = render(onWeight, receiptTrace)

    const connect = findButton(tree, 'Подключить весы')
    expect(connect).toBeDefined()
    await connect.props.onClick()

    tree = render(onWeight, receiptTrace)
    expect(findButton(tree, 'Обнулить показание')).toBeDefined()

    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenCalledTimes(1)
    expect(onWeight.mock.calls[0][0]).toMatchObject({
      g: 25.4,
      evidence: { deviceValueG: 25.4, siteTareOffsetG: 0 },
    })

    harness.onDisconnect?.()
    expect(onWeight).toHaveBeenLastCalledWith(null)

    tree = render(onWeight, receiptTrace)
    const siteTareAfterDisconnect = findButton(tree, 'Обнулить показание')
    expect(siteTareAfterDisconnect).toBeDefined()
    siteTareAfterDisconnect.props.onClick()
    expect(onWeight).toHaveBeenCalledTimes(2)

    // A fresh notification after reconnection becomes the new current reading.
    harness.onConnect?.()
    harness.onData?.('0000', new Uint8Array())
    tree = render(onWeight, receiptTrace)
    const siteTareAfterFreshReading = findButton(tree, 'Обнулить показание')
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
  it('guided scales defer grams to the current action and expose only hardware zero when supported', async () => {
    const onWeight = vi.fn()
    const frame = (liveMass: number | null, massInAction = true) => render(onWeight, true, { liveMass, massInAction })
    await findButton(frame(null), 'Подключить весы').props.onClick()
    let tree = frame(null)
    expect(tree.type).toBe('details')
    expect(findButton(tree, 'FUTULA test scale')).toBeUndefined()
    expect(findText(tree)).toContain('нет данных')
    expect(findButton(tree, 'Обнулить').props.disabled).toBe(false)
    expect(findButton(tree, 'Обнулить показание')).toBeUndefined()
    harness.onData?.('0000', new Uint8Array())
    tree = frame(25.4)
    expect(findText(tree)).toContain('на связи')
    expect(findText(tree)).not.toContain('25.4 г')
    expect(findText(frame(25.4, false))).toContain('25.4 г')
    await findButton(tree, 'Обнулить').props.onClick()
    expect(harness.writes).toEqual([[1]])
    expect(onWeight).toHaveBeenLastCalledWith(null)
    harness.onData?.('0000', new Uint8Array())
    expect(harness.writes).toEqual([[1]])
    expect(onWeight).toHaveBeenLastCalledWith(expect.objectContaining({g:25.4, evidence: expect.objectContaining({siteTareOffsetG:0})}))
    expect(findText(frame(null))).toContain('нет данных')
    await findButton(frame(null), 'Миллилитры').props.onClick()
    expect(harness.writes).toEqual([[1],[3]])
    findButton(frame(null), 'Отключить весы').props.onClick()
    expect(harness.disconnects).toBe(1)
    expect(findButton(frame(null), 'Подключить весы')).toBeDefined()
  })

  it.each([false, true])('hardware failure never applies local zero, guided=%s', async guided => {
    const onWeight = vi.fn()
    const frame = () => render(onWeight, guided, guided ? {liveMass:25.4,massInAction:true} : undefined)
    await findButton(frame(), 'Подключить весы').props.onClick()
    harness.onData?.('0000', new Uint8Array())
    let tree = frame()
    expect(findButton(tree, 'Обнулить показание')).toBeUndefined()
    harness.failWrite = true
    await findButton(tree, 'Обнулить').props.onClick()
    expect(harness.writes).toEqual([[1]])
    tree = frame()
    expect(findText(tree)).toContain('Команда не подтверждена весами.')
    expect(findButton(tree,'Обнулить показание')).toBeUndefined()
    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenLastCalledWith(expect.objectContaining({g:25.4,evidence:expect.objectContaining({siteTareOffsetG:0})}))
  })

  it('guided unsupported hardware exposes only honest local zero; fresh receipt is still required', async () => {
    harness.driver.tare = undefined
    const onWeight = vi.fn()
    const frame = () => render(onWeight, true, {liveMass:null,massInAction:true})
    await findButton(frame(), 'Подключить весы').props.onClick()
    expect(findButton(frame(), 'Обнулить показание').props.disabled).toBe(true)
    harness.onData?.('0000', new Uint8Array())
    const tree = frame()
    expect(findText(tree)).toContain('Только в BrewMate, не на весах.')
    const before = onWeight.mock.calls.length
    findButton(tree,'Обнулить показание').props.onClick()
    expect(harness.writes).toEqual([])
    expect(onWeight.mock.calls.slice(before)).toEqual([[null]])
    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenLastCalledWith(expect.objectContaining({g:0,evidence:expect.objectContaining({siteTareOffsetG:25.4})}))
  })

  it('only reports searching while reconnecting and explicitly says disconnected after failure', async () => {
    const onWeight = vi.fn()
    const frame = () => render(onWeight, true, { liveMass:null,massInAction:true })
    await findButton(frame(),'Подключить весы').props.onClick()
    harness.onDisconnect?.()
    expect(findText(frame())).toContain('поиск связи')
    expect(findButton(frame(),'Подключить заново')).toBeUndefined()
    harness.onInfo?.('✖ переподключение не удалось')
    expect(findText(frame())).toContain('не подключены')
    expect(findText(frame())).not.toContain('поиск связи')
    expect(findButton(frame(),'Подключить заново')).toBeDefined()
    expect(findButton(frame(),'Обнулить').props.disabled).toBe(true)
  })

  it('guided scales cancel a pending selection without accepting its late result', async () => {
    let finish!: () => void
    harness.gate = new Promise<void>(resolve => { finish = resolve })
    const onWeight = vi.fn()
    const frame = () => render(onWeight, true, { liveMass: null, massInAction: true })
    const connecting = findButton(frame(), 'Подключить весы').props.onClick()
    findButton(frame(), 'Отменить подключение').props.onClick()
    expect(findText(frame())).toContain('Подключение отменено')
    finish()
    await connecting
    expect(harness.disconnects).toBe(1)
    harness.onData?.('0000', new Uint8Array())
    expect(onWeight).toHaveBeenCalledTimes(1)
    expect(onWeight).toHaveBeenLastCalledWith(null)
    expect(findButton(frame(), 'Подключить весы')).toBeDefined()
  })

})
