/** R2 transport packet primitives. These are not confirmed cup measurements. */
export type R2Mode = 'single' | 'average' | 'calibration'
export type R2Packet =
  | { kind: 'status'; mode: R2Mode; code: number }
  | { kind: 'temperature'; mode: R2Mode; prism: number; sample: number; unit: 'C' | 'F' }
  | { kind: 'reading'; mode: R2Mode; tdsPercent: number; refractiveIndex: number }
  | { kind: 'running-average'; tdsPercent: number }
  | { kind: 'average-progress'; prism: number; sample: number; round: number; total: number }
  | { kind: 'device-error'; errorClass: number; code: number }
  | { kind: 'unknown-device-error' }

export function decodeR2Packet(_frame: Uint8Array): R2Packet | null {
  return null
}

export function createR2FrameStream(): {
  push: (chunk: Uint8Array) => { frames: Uint8Array[]; invalid: boolean }
  reset: () => void
} {
  return { push: () => ({ frames: [], invalid: false }), reset: () => {} }
}
