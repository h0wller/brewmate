import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readLabelOnDevice } from './localLabelOcr'
const { createWorker } = vi.hoisted(() => ({ createWorker: vi.fn() }))
vi.mock('tesseract.js', () => ({
  createWorker, OEM: { LSTM_ONLY: 1 }, PSM: { SPARSE_TEXT: 11 },
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function fakeReader() {
  return {
    terminate: vi.fn(async () => {}),
    setParameters: vi.fn(async () => undefined),
    recognize: vi.fn(async () => ({ data: { text: ' Amber Hill ' } })),
  }
}
async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
describe('local OCR lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('location', { origin: 'https://synthetic.test' })
    createWorker.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('uses the same worker to compare a weak reading with a second image', async () => {
    const reader = fakeReader()
    const result = (text:string,confidence:number) => ({data:{text,confidence}})
    reader.recognize.mockResolvedValueOnce(result('b1?',22)).mockResolvedValueOnce(result('Amber Hill',91))
    createWorker.mockResolvedValue(reader)
    const retry = vi.fn(async () => 'higher contrast')
    expect(await readLabelOnDevice('original',new AbortController().signal,'sparse',retry)).toBe('Amber Hill')
    expect(createWorker).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledOnce()
  })
  it('leaves a confident original alone', async () => {
    const reader = fakeReader()
    const original = {data:{text:'Coffee name: Golden Hill',confidence:95}}
    reader.recognize.mockResolvedValueOnce(original)
    createWorker.mockResolvedValue(reader)
    const retry = vi.fn(async () => 'higher contrast')
    expect(await readLabelOnDevice('original',new AbortController().signal,'sparse',retry)).toBe(original.data.text)
    expect(retry).not.toHaveBeenCalled()
  })
  it('does not create a worker with a pre-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(readLabelOnDevice('synthetic', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(createWorker).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('trims text, terminates once, clears the deadline and removes the listener', async () => {
    const worker = fakeReader()
    createWorker.mockResolvedValue(worker)
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    await expect(readLabelOnDevice('synthetic', controller.signal)).resolves.toBe('Amber Hill')
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
    controller.abort()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })
  for (const kind of ['abort', 'deadline'] as const) {
    it(`${kind} during worker initialization terminates a late worker exactly once`, async () => {
      const worker = fakeReader()
      const late = deferred<typeof worker>()
      createWorker.mockReturnValue(late.promise)
      const controller = new AbortController()
      const remove = vi.spyOn(controller.signal, 'removeEventListener')
      const pending = expect(readLabelOnDevice('synthetic', controller.signal)).rejects.toMatchObject({
        name: kind === 'abort' ? 'AbortError' : 'TimeoutError',
      })
      if (kind === 'abort') controller.abort()
      else {
        await vi.advanceTimersByTimeAsync(44_999)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(1)
      }
      await pending
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
      expect(vi.getTimerCount()).toBe(0)
      expect(worker.terminate).not.toHaveBeenCalled()
      late.resolve(worker)
      await flush()
      expect(worker.terminate).toHaveBeenCalledTimes(1)
      expect(worker.setParameters).not.toHaveBeenCalled()
      expect(worker.recognize).not.toHaveBeenCalled()
    })
  }
  for (const phase of ['setParameters', 'recognize'] as const) {
    for (const kind of ['abort', 'deadline'] as const) it(`${kind} while waiting for ${phase} cleans up the worker`, async () => {
      const worker = fakeReader()
      const late = deferred<never>()
      worker[phase].mockReturnValue(late.promise)
      createWorker.mockResolvedValue(worker)
      const controller = new AbortController()
      const remove = vi.spyOn(controller.signal, 'removeEventListener')
      const pending = expect(readLabelOnDevice('synthetic', controller.signal)).rejects.toMatchObject({
        name: kind === 'abort' ? 'AbortError' : 'TimeoutError',
      })
      await flush()
      expect(worker[phase]).toHaveBeenCalledTimes(1)
      if (kind === 'abort') controller.abort()
      else await vi.advanceTimersByTimeAsync(45_000)
      await pending
      expect(worker.terminate).toHaveBeenCalledTimes(1)
      if (phase === 'setParameters') expect(worker.recognize).not.toHaveBeenCalled()
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
      expect(vi.getTimerCount()).toBe(0)
    })
  }
  it('terminates a worker arriving after initialization reported an error', async () => {
    const worker = fakeReader()
    const late = deferred<typeof worker>()
    const error = new Error('synthetic worker initialization failure')
    createWorker.mockImplementation((_languages, _oem, options) => {
      options.errorHandler(error)
      return late.promise
    })
    await expect(readLabelOnDevice('synthetic', new AbortController().signal)).rejects.toBe(error)
    expect(vi.getTimerCount()).toBe(0)
    late.resolve(worker)
    await flush()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(worker.setParameters).not.toHaveBeenCalled()
  })
})

it('offers readable contiguous text from one line without joining separate labels',async()=>{
  const { labelChoices } = await import('./localLabelOcr')
  const word = (line:number,confidence:number,value:string) =>
    [5,1,1,1,line,1,1,1,123,40,confidence,value].join('\t')
  expect(labelChoices([
    word(1,10,'rr'),word(1,95,'Blue'),word(1,89,'River'),
    word(2,20,'ll'),word(3,95,'oo'),word(4,4,'XXX'),
    word(5,98,'Blue'),word(5,95,'River'),
  ].join('\n'))).toEqual(['Blue River'])
})
