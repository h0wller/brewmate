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

// Vendor protocol: DF DF | function | command | payload length | payload | sum.
// Evidence and firmware limitations are recorded in docs/architecture/difluid-r2.md.
const HEADER = 0xdf
const MAX_PAYLOAD = 20
const OVERHEAD = 6

function validFrame(frame: Uint8Array): boolean {
  if (frame.length < OVERHEAD || frame[0] !== HEADER || frame[1] !== HEADER ||
      frame[4] > MAX_PAYLOAD || frame.length !== frame[4] + OVERHEAD) return false
  let sum = 0
  for (let i = 0; i < frame.length - 1; i++) sum = (sum + frame[i]) & 0xff
  return sum === frame[frame.length - 1]
}

/** Decode one exact, checksum-valid action packet. Null is not a measurement.
 * Raw packet values (including negative concentration and intermediate rounds)
 * must be validated and associated with a completed measurement session later.
 */
export function decodeR2Packet(frame: Uint8Array): R2Packet | null {
  if (!validFrame(frame) || frame[2] !== 3) return null
  const command = frame[3]
  const len = frame[4]
  const payload = new DataView(frame.buffer, frame.byteOffset + 5, len)
  if (command === 0xfe) {
    return len === 3 && payload.getUint8(0) === 0
      ? { kind: 'device-error', errorClass: payload.getUint8(1), code: payload.getUint8(2) }
      : null
  }
  if (command === 0xff) {
    return len === 4 && payload.getUint32(0, false) === 0xffffffff
      ? { kind: 'unknown-device-error' } : null
  }
  const mode: R2Mode | undefined = command === 0 ? 'single' :
    command === 1 ? 'average' : command === 2 ? 'calibration' : undefined
  if (!mode || len === 0) return null
  const pkg = payload.getUint8(0)
  switch (pkg) {
    case 0:
      return len === 3 && payload.getUint8(2) === 0
        ? { kind: 'status', mode, code: payload.getUint8(1) } : null
    case 1: {
      if (len !== 6) return null
      const unit = payload.getUint8(5)
      if (unit !== 0 && unit !== 1) return null
      return { kind: 'temperature', mode, prism: payload.getUint16(1, false) / 10,
        sample: payload.getUint16(3, false) / 10, unit: unit === 0 ? 'C' : 'F' }
    }
    case 2:
      return len === 7 ? { kind: 'reading', mode,
        tdsPercent: payload.getInt16(1, false) / 100,
        refractiveIndex: payload.getUint32(3, false) / 100000 } : null
    case 3:
      // The trailing four bytes in a running-average packet are NOT verified RI.
      return mode === 'average' && len === 7
        ? { kind: 'running-average', tdsPercent: payload.getInt16(1, false) / 100 }
        : null
    case 4: {
      if (mode !== 'average' || len !== 7) return null
      const round = payload.getUint8(5)
      const total = payload.getUint8(6)
      if (round < 1 || total < round || total > 10) return null
      // This packet carries no unit; do not convert it to Celsius by assumption.
      return { kind: 'average-progress', prism: payload.getUint16(1, false) / 10,
        sample: payload.getUint16(3, false) / 10, round, total }
    }
    default:
      return null
  }
}

/** Session-local transport splitter. A corrupt chunk discards all frames from
 * that push and clears the suffix. Do not scan untrusted payloads for a new
 * header. The caller must invalidate its active measurement when invalid=true,
 * and reset this splitter on disconnect, reconnect, timeout or cancellation.
 */
export function createR2FrameStream(): {
  push: (chunk: Uint8Array) => { frames: Uint8Array[]; invalid: boolean }
  reset: () => void
} {
  let suffix = new Uint8Array(0)
  const reset = () => { suffix = new Uint8Array(0) }
  const reject = () => {
    reset()
    return { frames: [], invalid: true }
  }
  return {
    reset,
    push(chunk) {
      const bytes = new Uint8Array(suffix.length + chunk.length)
      bytes.set(suffix)
      bytes.set(chunk, suffix.length)
      const frames: Uint8Array[] = []
      let offset = 0
      while (offset < bytes.length) {
        const available = bytes.length - offset
        if (bytes[offset] !== HEADER ||
            (available >= 2 && bytes[offset + 1] !== HEADER)) return reject()
        if (available < 5) break
        const len = bytes[offset + 4]
        if (len > MAX_PAYLOAD) return reject()
        const size = len + OVERHEAD
        if (available < size) break
        const frame = bytes.slice(offset, offset + size)
        if (!validFrame(frame)) return reject()
        frames.push(frame)
        offset += size
      }
      suffix = bytes.slice(offset)
      return { frames, invalid: false }
    },
  }
}
