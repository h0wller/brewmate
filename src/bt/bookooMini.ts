/**
 * BOOKOO Mini Scale — clean decoder (isolated prototype).
 *
 * Protocol source: https://github.com/BooKooCode/OpenSource
 * Commit: a4d93127bb27ef64251bb5334a9da53c1c81bcb2
 * File: bookoo_mini_scale/protocols.md
 * License: MIT
 *
 * Reference implementation and synthetic fixture (MIT): https://github.com/michidk/brewscale-web
 * Commit: 7895de59fcd1d5fbe1f3ed974a3c9894d1b6f4d7
 * Files: src/bookoo/wire.ts and src/bookoo/index.test.ts
 *
 * PACKET FORMAT (20 bytes):
 *   Byte  0: PRODUCT NUMBER (Header 1) = 0x03
 *   Byte  1: TYPE (Header 2) = 0x0B (weight data)
 *   Bytes 2-4: Milliseconds — unsigned 24-bit
 *   Byte  5: Unit code — 1='g' (reference fixture; official Mini supports grams only)
 *   Byte  6: Weight sign — 0x2B ('+')=positive, 0x2D ('-')=negative
 *   Bytes 7-9: Weight * 100 — unsigned 24-bit magnitude
 *   Byte 10: Flow sign — 0x2B ('+')=positive, 0x2D ('-')=negative
 *   Bytes 11-12: Flow * 100 — unsigned 16-bit magnitude
 *   Byte 13: Battery percentage
 *   Bytes 14-15: Standby time (min * 10) — unsigned 16-bit
 *   Byte 16: Beep level
 *   Byte 17: Flow smoothing switch (0=off, 1=on)
 *   Byte 18: Reserved
 *   Byte 19: checkSum = XOR of bytes 0-18
 *
 * STRICT VALIDATION: Only gram code (1) and sign bytes
 * (0x2B, 0x2D) are accepted. Unknown values are REJECTED — no guessing,
 * no "default plus".
 *
 * All test fixtures are SYNTHETIC — built from the protocol document
 * and the reference fixture, not from a physical scale.
 */

export const BOOKOO_MINI_PACKET_LENGTH = 20
export const BOOKOO_MINI_HEADER_1 = 0x03
export const BOOKOO_MINI_HEADER_2 = 0x0B

/** Known unit codes (from reference fixture analysis). */
export const UNIT_GRAMS = 1

/** Known sign bytes (ASCII characters, from reference fixture analysis). */
export const SIGN_PLUS = 0x2b // '+'
export const SIGN_MINUS = 0x2d // '-'

export interface BookooMiniReading {
  /** Milliseconds since scale start — unsigned 24-bit. */
  milliseconds: number
  /** The Mini wire specification returns grams only. */
  unit: 'g'
  /** Weight in grams (signed); wire range, not a physical capacity claim. */
  weight: number
  /** Flow rate in g/s (signed). */
  flowRate: number
  /** Battery percentage (0-100). */
  powerPercent: number | null
  /** Standby time in minutes. */
  standbyMinutes: number
  /** Beep level (0-5). */
  beepLevel: number | null
  /** Flow smoothing: true=on, false=off. */
  flowSmoothing: boolean | null
}

export type DecodeResult =
  | { ok: true; reading: BookooMiniReading }
  | { ok: false; error: string }

function xorChecksum(bytes: Uint8Array): number {
  let checksum = 0
  for (let i = 0; i < 19; i++) checksum ^= bytes[i]
  return checksum
}

function u24(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2]
}

function u16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1]
}

/**
 * Decode a BOOKOO Mini Scale weight packet.
 * Strict: rejects unknown unit codes and sign bytes.
 */
export function decodeBookooMini(bytes: Uint8Array): DecodeResult {
  if (bytes.length !== BOOKOO_MINI_PACKET_LENGTH) {
    return { ok: false, error: `Expected ${BOOKOO_MINI_PACKET_LENGTH} bytes, got ${bytes.length}` }
  }

  if (bytes[0] !== BOOKOO_MINI_HEADER_1) {
    return { ok: false, error: `Invalid header 1: expected 0x03, got 0x${bytes[0].toString(16)}` }
  }

  if (bytes[1] !== BOOKOO_MINI_HEADER_2) {
    return { ok: false, error: `Invalid header 2: expected 0x0B, got 0x${bytes[1].toString(16)}` }
  }

  // XOR checksum
  if (xorChecksum(bytes) !== bytes[19]) {
    return { ok: false, error: `Checksum mismatch` }
  }

  // Unit code — only known values accepted
  const unitRaw = bytes[5]
  if (unitRaw !== UNIT_GRAMS) return { ok: false, error: `Unknown unit code: 0x${unitRaw.toString(16)}` }

  // Weight sign — only known values accepted
  const weightSignRaw = bytes[6]
  let weightSign: number
  if (weightSignRaw === SIGN_PLUS) weightSign = 1
  else if (weightSignRaw === SIGN_MINUS) weightSign = -1
  else return { ok: false, error: `Unknown weight sign: 0x${weightSignRaw.toString(16)}` }

  // Flow sign — only known values accepted
  const flowSignRaw = bytes[10]
  let flowSign: number
  if (flowSignRaw === SIGN_PLUS) flowSign = 1
  else if (flowSignRaw === SIGN_MINUS) flowSign = -1
  else return { ok: false, error: `Unknown flow sign: 0x${flowSignRaw.toString(16)}` }

  const milliseconds = u24(bytes, 2)
  const weightMagnitude = u24(bytes, 7) / 100
  const flowMagnitude = u16(bytes, 11) / 100

  return {
    ok: true,
    reading: {
      milliseconds,
      unit: 'g',
      weight: weightSign * weightMagnitude,
      flowRate: flowSign * flowMagnitude,
      powerPercent: bytes[13] <= 100 ? bytes[13] : null,
      standbyMinutes: u16(bytes, 14) / 10,
      beepLevel: bytes[16] <= 5 ? bytes[16] : null,
      flowSmoothing: bytes[17] <= 1 ? bytes[17] === 1 : null,
    },
  }
}
