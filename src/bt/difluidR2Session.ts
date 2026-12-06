/** One-shot, explicitly armed measurement session. No device I/O or persistence. */
export type R2Sample = Readonly<{
  tdsPercent: number
  sampleTemperature: Readonly<{ value: number; unit: 'C' | 'F' }>
  refractiveIndex: number
}>
export type R2Result = Readonly<{
  mode: 'single' | 'average'
  tdsPercent: number
  samples: readonly R2Sample[]
  receivedAtMs: number
}>
export type R2SessionState =
  | { kind: 'waiting' }
  | { kind: 'measuring'; mode: 'single' | 'average'; roundsCompleted: number; totalRounds?: number }
  | { kind: 'complete'; result: R2Result }
  | { kind: 'failed'; reason: 'protocol' | 'device' | 'concentration' | 'timeout' | 'clock' | 'aborted' }
export function createR2MeasurementSession(_armedAtMs: number) {
  const state: R2SessionState = { kind: 'waiting' }
  return {
    getState: (): R2SessionState => state,
    push: (_chunk: Uint8Array, _receivedAtMs: number): R2SessionState => state,
    tick: (_nowMs: number): R2SessionState => state,
    abort: (): R2SessionState => state,
  }
}
