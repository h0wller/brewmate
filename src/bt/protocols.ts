import type { ScaleDriver } from './driver'

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const reading = (rawG: number, unit = 'г', stable = false) => ({ rawG, unit, stable })
const xor = (b: Uint8Array) => b.reduce((sum, byte) => sum ^ byte, 0)

const bookoo: ScaleDriver = {
  id: 'bookoo', label: 'BOOKOO Mini / Ultra',
  match: name => /bookoo.*(scale|mini|ultra)/i.test(name),
  profiles: [{ service: '0ffe', notify: 'ff11', write: 'ff12' }],
  tare: () => [3, 10, 1, 0, 0, 8],
  parse(uuid, b) {
    if (uuid !== 'ff11' || b.length !== 20 || b[0] !== 3 || b[1] !== 11 || xor(b)) return null
    if (![1, 2].includes(b[5]) || ![43, 45].includes(b[6])) return null
    // Ultra reports grams on the wire even when its display is set to oz.
    return reading((b[7] * 65536 + view(b).getUint16(8)) / (b[6] === 45 ? -100 : 100))
  },
}

const microbalance: ScaleDriver = {
  id: 'microbalance', label: 'DiFluid Microbalance',
  match: name => /microbalance/i.test(name),
  profiles: [{ service: '00ee', notify: 'aa01' }],
  parse(uuid, b) {
    if (uuid !== 'aa01' || b.length !== 19 || b[0] !== 223 || b[1] !== 223 ||
        b[2] !== 3 || b[3] !== 0 || b[4] !== 13 || b[17] > 2) return null
    if (b.subarray(0, 18).reduce((a, x) => a + x, 0) % 256 !== b[18]) return null
    return reading(view(b).getInt32(5) / (b[17] === 1 ? 1000 : 10), ['г', 'oz', 'gering'][b[17]])
  },
}

const decent: ScaleDriver = {
  id: 'decent', label: 'Decent Scale', reportsStability: true,
  match: name => /^decent.*scale/i.test(name),
  profiles: [{ service: 'fff0', notify: 'fff4', write: '36f5' }],
  handshake: () => [3, 10, 1, 1, 0, 0, 9],
  heartbeat: [3, 10, 3, 255, 255, 0, 10],
  parse(uuid, b) {
    if (uuid !== 'fff4' || ![7, 10].includes(b.length) || b[0] !== 3 ||
        ![0xca, 0xce].includes(b[1]) || xor(b)) return null
    return reading(view(b).getInt16(2) / 10, 'г', b[1] === 0xce)
  },
}

const jimmy: ScaleDriver = {
  id: 'jimmy', label: 'Hiroia Jimmy',
  match: name => /^hiroia/i.test(name),
  profiles: [{
    service: '06c31822-8682-4744-9211-febc93e3bece',
    notify: '06c31824-8682-4744-9211-febc93e3bece',
    write: '06c31823-8682-4744-9211-febc93e3bece',
  }],
  tare: () => [7, 0],
  parse(uuid, b) {
    if (uuid !== '1824' || b.length < 7 || b[0] > 14 || !(b[0] & 7) ||
        ![0, 255].includes(b[6])) return null
    const weight = view(b).getUint16(4, true) - (b[6] === 255 ? 65536 : 0)
    return b[0] > 8 ? reading(weight / 1000, 'oz') : reading(weight / 10)
  },
}

const dual: ScaleDriver = {
  confirmGrams: true,
  id: 'dual', label: 'Timemore Dual · платформа 1',
  match: name => /timemore scale/i.test(name),
  profiles: [{ service: '181d', notify: '2a9d', write: '553f4e49-bf21-4468-9c6c-0e4fb5b17697' }],
  tare: () => [0],
  parse: (uuid, b) => uuid === '2a9d' && b.length >= 7 ? reading(view(b).getInt16(1, true) / 10) : null,
}

const standard: ScaleDriver = {
  id: 'wss', label: 'Bluetooth Weight Scale (SIG)',
  profiles: [{ service: '181d', notify: '2a9d' }],
  parse(uuid, b) {
    const flags = b[0]
    const length = 3 + (flags & 2 ? 7 : 0) + (flags & 4 ? 1 : 0) + (flags & 8 ? 4 : 0)
    if (uuid !== '2a9d' || flags > 15 || b.length !== length) return null
    const weight = view(b).getUint16(1, true)
    if (weight === 65535) return null
    return flags & 1 ? reading(weight / 100, 'lb') : reading(weight * 5)
  },
}

function crc16(bytes: Uint8Array) {
  let crc = 65535
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0)
  }
  return crc
}

const timemore: ScaleDriver = {
  confirmGrams: true,
  id: 'timemore', label: 'Timemore Basic 3 / Dot (г)',
  match: name => /basic3|tes017|timemore.*dot/i.test(name),
  profiles: [{ service: 'fff0', notify: 'fff1', write: 'fff2' }],
  tare() {
    const command = [0xa5, 0x5a, 3, 13, 0, 0]
    const crc = crc16(new Uint8Array(command))
    return [...command, crc >> 8, crc & 255]
  },
  parse(uuid, b) {
    if (uuid !== 'fff1' || b.length < 16 || b[0] !== 0xa5 || b[1] !== 0x5a ||
        ![1, 2].includes(b[2]) || b[3] !== 1) return null
    const end = 6 + view(b).getUint16(4)
    if (end < 14 || end + 2 > b.length || crc16(b.subarray(0, end)) !== view(b).getUint16(end)) return null
    return reading(view(b).getInt32(6) / 10)
  },
}

const acaia: ScaleDriver = {
  confirmGrams: true,
  id: 'acaia', label: 'Acaia Lunar / Pearl / Pyxis (г)',
  match: name => /^(acaia|lunar|pearl|pyxis|proch)/i.test(name),
  profiles: [{
    service: '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    notify: '49535343-1e4d-4bd9-ba61-23c647249616',
    write: '49535343-8841-43f4-a8d4-ecbe34729bb3',
  }, { service: '1820', notify: '2a80', write: '2a80' }],
  handshake: () => [0xef, 0xdd, 11, ...new TextEncoder().encode('012345678901234'), 154, 109],
  configure: [0xef, 0xdd, 12, 9, 0, 1, 1, 2, 2, 1, 3, 4, 17, 6],
  heartbeat: [0xef, 0xdd, 0, 2, 0, 2, 0],
  tare: () => [0xef, 0xdd, 4, ...Array(17).fill(0)],
  parse(uuid, b) {
    if (!['5343', '2a80'].includes(uuid) || b[0] !== 0xef || b[1] !== 0xdd ||
        b[2] !== 12 || ![5, 11].includes(b[4])) return null
    const offset = b[4] === 5 ? 5 : 8
    const end = 3 + b[3]
    if (end < offset + 6 || end + 2 > b.length || b[offset + 4] > 4) return null
    const sums = [0, 0]
    for (let i = 3; i < end; i++) sums[(i - 3) % 2] += b[i]
    if (sums[0] % 256 !== b[end] || sums[1] % 256 !== b[end + 1]) return null
    const value = view(b).getUint32(offset, true) / 10 ** b[offset + 4]
    return reading(b[offset + 5] & 2 ? -value : value)
  },
}

const felicita: ScaleDriver = {
  id: 'felicita', label: 'Felicita',
  match: name => /^felicita/i.test(name),
  profiles: [{ service: 'ffe0', notify: 'ffe1', write: 'ffe1' }],
  tare: () => [0x54],
  parse(uuid, b) {
    if (uuid !== 'ffe1' || b.length !== 18 || b[0] !== 1 || b[1] !== 2 ||
        ![32, 43, 45].includes(b[2])) return null
    const digits = String.fromCharCode(...b.subarray(3, 9)).trim()
    const unit = String.fromCharCode(b[9], b[10]).replaceAll('\0', '').trim()
    if (!/^[0-9]+$/.test(digits) || !['g', 'oz'].includes(unit)) return null
    return reading(Number(digits) / (b[2] === 45 ? -100 : 100), unit === 'g' ? 'г' : unit)
  },
}

const precisa: ScaleDriver = {
  id: 'precisa', label: 'Eureka Precisa (г)', confirmGrams: true,
  match: name => /^(CFS-9002|LSJ-001)$/i.test(name),
  profiles: [{ service: 'fff0', notify: 'fff1', write: 'fff2' }],
  tare: () => [0xaa, 2, 0x31, 0x31],
  parse(uuid, b) {
    if (uuid !== 'fff1' || b.length !== 11 || b[0] !== 0xaa || b[6] > 1) return null
    return reading(view(b).getUint16(7, true) / (b[6] ? -10 : 10))
  },
}

export const coffeeScales = [
  acaia, bookoo, decent, microbalance, precisa, felicita, jimmy, timemore, dual, standard,
]
