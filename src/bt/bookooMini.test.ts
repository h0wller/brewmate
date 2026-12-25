/**
 * Tests for BOOKOO Mini Scale decoder (strict mode).
 *
 * Protocol source: https://github.com/BooKooCode/OpenSource
 * Commit: a4d93127bb27ef64251bb5334a9da53c1c81bcb2
 * License: MIT
 *
 * Reference fixture: https://github.com/michidk/brewscale-web
 * Commit: 7895de59fcd1d5fbe1f3ed974a3c9894d1b6f4d7
 * File: src/bookoo/index.test.ts
 *
 * ALL FIXTURES ARE SYNTHETIC — built from the protocol document and
 * the reference fixture, not from a physical scale.
 *
 * STRICT MODE: Only gram code (1='g') and sign bytes
 * (0x2B='+', 0x2D='-') are accepted. Unknown values are REJECTED.
 */

import { describe, expect, it } from 'vitest'
import {
  decodeBookooMini,
  BOOKOO_MINI_PACKET_LENGTH,
  BOOKOO_MINI_HEADER_1,
  BOOKOO_MINI_HEADER_2,
  UNIT_GRAMS,
  SIGN_PLUS,
  SIGN_MINUS,
} from './bookooMini'

const computeBookooMiniChecksum = (packet: Uint8Array) => packet.slice(0, 19).reduce((a, b) => a ^ b, 0)

/** Build a synthetic packet for testing. Marked as SYNTHETIC. */
function buildSyntheticPacket(overrides: {
  milliseconds?: number
  unitRaw?: number
  weightSignRaw?: number
  weightRaw?: number
  flowSignRaw?: number
  flowRaw?: number
  powerPercent?: number
  standbyRaw?: number
  beepLevel?: number
  flowSmoothing?: number
  reserved?: number
}): Uint8Array {
  const b = new Uint8Array(20)
  b[0] = BOOKOO_MINI_HEADER_1
  b[1] = BOOKOO_MINI_HEADER_2
  const ms = overrides.milliseconds ?? 0
  b[2] = (ms >> 16) & 0xff
  b[3] = (ms >> 8) & 0xff
  b[4] = ms & 0xff
  b[5] = overrides.unitRaw ?? UNIT_GRAMS
  b[6] = overrides.weightSignRaw ?? SIGN_PLUS
  const w = overrides.weightRaw ?? 0
  b[7] = (w >> 16) & 0xff
  b[8] = (w >> 8) & 0xff
  b[9] = w & 0xff
  b[10] = overrides.flowSignRaw ?? SIGN_PLUS
  const f = overrides.flowRaw ?? 0
  b[11] = (f >> 8) & 0xff
  b[12] = f & 0xff
  b[13] = overrides.powerPercent ?? 100
  const st = overrides.standbyRaw ?? 0
  b[14] = (st >> 8) & 0xff
  b[15] = st & 0xff
  b[16] = overrides.beepLevel ?? 0
  b[17] = overrides.flowSmoothing ?? 0
  b[18] = overrides.reserved ?? 0
  b[19] = computeBookooMiniChecksum(b)
  return b
}


describe('BOOKOO Mini Scale decoder (strict)', () => {
  describe('structure validation', () => {
    it('rejects packets with wrong length', () => {
      expect(decodeBookooMini(new Uint8Array(19)).ok).toBe(false)
      expect(decodeBookooMini(new Uint8Array(21)).ok).toBe(false)
    })

    it('rejects invalid header 1', () => {
      const packet = buildSyntheticPacket({})
      packet[0] = 0x04
      packet[19] = computeBookooMiniChecksum(packet)
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('header 1')
    })

    it('rejects invalid header 2', () => {
      const packet = buildSyntheticPacket({})
      packet[1] = 0x0C
      packet[19] = computeBookooMiniChecksum(packet)
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('header 2')
    })

    it('rejects invalid checksum', () => {
      const packet = buildSyntheticPacket({ milliseconds: 1000, weightRaw: 15000 })
      packet[19] = packet[19] ^ 0xff
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Checksum')
    })
  })

  describe('reference fixture decoding', () => {
    it('decodes the reference fixture packet correctly', () => {
      // Reference fixture from brewscale-web:
      // [3, 0x0b, 1, 2, 3, 1, 43, 0, 7, 12, 45, 0, 250, 87, 2, 88, 2, 1, 0]
      // Expected: elapsedMs=66051, unit='g', weight=18.04, flow=-2.5,
      //           battery=87, standbyMinutes=60, beepLevel=2, flowSmoothing=true
      const packet = Uint8Array.from([3, 0x0b, 1, 2, 3, 1, 43, 0, 7, 12, 45, 0, 250, 87, 2, 88, 2, 1, 0, 0xf0])
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.reading.milliseconds).toBe(66051)
        expect(result.reading.unit).toBe('g')
        expect(result.reading.weight).toBe(18.04)
        expect(result.reading.flowRate).toBe(-2.5)
        expect(result.reading.powerPercent).toBe(87)
        expect(result.reading.standbyMinutes).toBe(60)
        expect(result.reading.beepLevel).toBe(2)
        expect(result.reading.flowSmoothing).toBe(true)
      }
    })
  })

  describe('unit code validation', () => {
    it('accepts unit code 1 (grams)', () => {
      const packet = buildSyntheticPacket({ unitRaw: UNIT_GRAMS })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.unit).toBe('g')
    })

    it('rejects unit code 2: the Mini specification is grams only', () => {
      const result = decodeBookooMini(buildSyntheticPacket({ unitRaw: 2 }))
      expect(result.ok).toBe(false)
    })

    it('rejects unknown unit code 0', () => {
      const packet = buildSyntheticPacket({ unitRaw: 0 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown unit')
    })

    it('rejects unknown unit code 3', () => {
      const packet = buildSyntheticPacket({ unitRaw: 3 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown unit')
    })

    it('rejects unknown unit code 0xFF', () => {
      const packet = buildSyntheticPacket({ unitRaw: 0xff })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown unit')
    })
  })

  describe('sign validation', () => {
    it('accepts SIGN_PLUS (0x2B) for weight', () => {
      const packet = buildSyntheticPacket({ weightSignRaw: SIGN_PLUS, weightRaw: 15000 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.weight).toBe(150)
    })

    it('accepts SIGN_MINUS (0x2D) for weight', () => {
      const packet = buildSyntheticPacket({ weightSignRaw: SIGN_MINUS, weightRaw: 15000 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.weight).toBe(-150)
    })

    it('accepts SIGN_PLUS (0x2B) for flow', () => {
      const packet = buildSyntheticPacket({ flowSignRaw: SIGN_PLUS, flowRaw: 250 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.flowRate).toBe(2.5)
    })

    it('accepts SIGN_MINUS (0x2D) for flow', () => {
      const packet = buildSyntheticPacket({ flowSignRaw: SIGN_MINUS, flowRaw: 250 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.flowRate).toBe(-2.5)
    })

    it('rejects unknown weight sign 0x00', () => {
      const packet = buildSyntheticPacket({ weightSignRaw: 0x00 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown weight sign')
    })

    it('rejects unknown weight sign 0x01', () => {
      const packet = buildSyntheticPacket({ weightSignRaw: 0x01 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown weight sign')
    })

    it('rejects unknown flow sign 0x00', () => {
      const packet = buildSyntheticPacket({ flowSignRaw: 0x00 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown flow sign')
    })

    it('rejects unknown flow sign 0xFF', () => {
      const packet = buildSyntheticPacket({ flowSignRaw: 0xff })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(false)
      if (result.ok === false) expect(result.error).toContain('Unknown flow sign')
    })
  })

  describe('range boundaries', () => {
    it('handles zero weight', () => {
      const packet = buildSyntheticPacket({ weightRaw: 0 })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.weight).toBe(0)
    })

    it('handles maximum 24-bit weight', () => {
      const packet = buildSyntheticPacket({ weightRaw: 0xffffff })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.weight).toBe(167772.15)
    })

    it('handles maximum 16-bit flow', () => {
      const packet = buildSyntheticPacket({ flowRaw: 0xffff })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.flowRate).toBe(655.35)
    })

    it('handles maximum milliseconds', () => {
      const packet = buildSyntheticPacket({ milliseconds: 0xffffff })
      const result = decodeBookooMini(packet)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.reading.milliseconds).toBe(0xffffff)
    })

    it('handles 0% and 100% power', () => {
      const low = buildSyntheticPacket({ powerPercent: 0 })
      const high = buildSyntheticPacket({ powerPercent: 100 })
      expect(decodeBookooMini(low).ok).toBe(true)
      expect(decodeBookooMini(high).ok).toBe(true)
    })
  })

  it('does not convert unknown optional status values into facts', () => {
    const packet = buildSyntheticPacket({ powerPercent: 255, beepLevel: 255, flowSmoothing: 2 })
    expect(decodeBookooMini(packet)).toMatchObject({
      ok: true, reading: { unit: 'g', powerPercent: null, beepLevel: null, flowSmoothing: null },
    })
  })

  it('also accepts a reference packet in an offset view, without reading surrounding bytes', () => {
    const packet = Uint8Array.from([3, 0x0b, 1, 2, 3, 1, 43, 0, 7, 12, 45, 0, 250, 87, 2, 88, 2, 1, 0, 0xf0])
    const buffer = new Uint8Array(24)
    buffer.set(packet, 2)
    expect(decodeBookooMini(buffer.subarray(2, 22))).toMatchObject({ ok: true, reading: { weight: 18.04, flowRate: -2.5 } })
  })

  describe('synthetic fixture builder', () => {
    it('buildSyntheticPacket produces valid packets', () => {
      const packet = buildSyntheticPacket({ milliseconds: 5000, weightRaw: 25000 })
      expect(packet.length).toBe(BOOKOO_MINI_PACKET_LENGTH)
      expect(packet[0]).toBe(BOOKOO_MINI_HEADER_1)
      expect(packet[1]).toBe(BOOKOO_MINI_HEADER_2)
      expect(decodeBookooMini(packet).ok).toBe(true)
    })

    it('builds the literal independently published fixture byte-for-byte', () => {
      const packet = buildSyntheticPacket({ milliseconds: 66051, weightRaw: 1804, flowSignRaw: 45, flowRaw: 250, powerPercent: 87, standbyRaw: 600, beepLevel: 2, flowSmoothing: 1 })
      expect([...packet]).toEqual([3, 0x0b, 1, 2, 3, 1, 43, 0, 7, 12, 45, 0, 250, 87, 2, 88, 2, 1, 0, 0xf0])
    })
  })
})
