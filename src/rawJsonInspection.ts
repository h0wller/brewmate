/** Read-only syntax, ambiguity and numeric fidelity check. Not a data decoder.
 * Limits apply to each input string (UTF-16 code units, not UTF-8 bytes).
 * An oversized/deep input must remain available for recovery, not be trimmed.
 * Import has a 50 Mi UTF-16 code-unit bound; actual storage capacity is lower.
 * PostgreSQL wire compatibility is a separate #221 slice.
 */
export const RAW_JSON_MAX_LENGTH = 50 * 1024 * 1024
export const RAW_JSON_MAX_DEPTH = 256
const MAX_NUMBER_TOKEN_LENGTH = 1024

export type RawJsonInspection = 'ok' | 'invalid_json' | 'ambiguous_json' | 'raw_json_limit'
export type RawJsonFidelityInspection = RawJsonInspection | 'numeric_fidelity'

/** Canonical mathematical decimal value, not a binary floating-point value.
 * The caller bounds token length; a huge exponent is never expanded to zeros.
 * Zero has a single magnitude; the fidelity check handles negative zero first.
 */
function canonicalDecimal(token: string): string {
  const match = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(token)
  if (!match) throw 'invalid_json'
  const [, sign, whole, fraction = '', exponent = '0'] = match
  const digits = (whole + fraction).replace(/^0+/, '')
  if (digits.length === 0) return '0'
  const significant = digits.replace(/0+$/, '')
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length)
  return sign + significant + 'e' + scale.toString()
}

/** Test decimal-value roundtrip through the current JS number/JSON encoder.
 * Does not establish exact binary representation or safe integer arithmetic.
 */
function retainsDecimalValue(token: string): boolean {
  const number = Number(token)
  if (!Number.isFinite(number) || Object.is(number, -0)) return false
  const serialized = JSON.stringify(number)
  return token === serialized || canonicalDecimal(token) === canonicalDecimal(serialized)
}

/** Walk the raw grammar before object decoding can erase repeated names.
 * Decode only member-name tokens, so equality is exactly JSON string equality
 * (including escape equivalents), never Unicode normalization or trimming.
 * Each object has its own set; string values are not interpreted as JSON.
 */
export function inspectRawJson(raw: string): RawJsonInspection {
  return walkRawJson(raw)
}

/** Stronger experimental import diagnostic. Existing syntax-only callers
 * retain their behavior. The result never contains user tokens or values.
 */
export function inspectRawJsonFidelity(raw: string): RawJsonFidelityInspection {
  return walkRawJson(raw, true)
}

function walkRawJson(raw: string): RawJsonInspection
function walkRawJson(raw: string, checkNumbers: true): RawJsonFidelityInspection
function walkRawJson(raw: string, checkNumbers = false): RawJsonFidelityInspection {
  if (typeof raw !== 'string') return 'invalid_json'
  if (raw.length > RAW_JSON_MAX_LENGTH) return 'raw_json_limit'

  let pos = 0
  let duplicate = false
  let numericLoss = false
  const numberToken = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
  const invalid = (): never => { throw 'invalid_json' }

  function space() {
    while (pos < raw.length) {
      const c = raw.charCodeAt(pos)
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break
      pos++
    }
  }

  function take(expected: string): boolean {
    space()
    if (raw[pos] !== expected) return false
    pos++
    return true
  }

  function requireChar(expected: string) {
    if (!take(expected)) invalid()
  }

  // Scan strings iteratively, including huge opaque values; no recursive
  // regular expression over the whole string. Only keys need to be decoded.
  function stringToken(): string {
    if (raw[pos] !== '"') invalid()
    const start = pos++
    while (pos < raw.length) {
      const c = raw.charCodeAt(pos++)
      if (c === 0x22) return raw.slice(start, pos)
      if (c < 0x20) invalid()
      if (c === 0x5c) {
        const escape = raw[pos++]
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(raw.slice(pos, pos + 4))) invalid()
          pos += 4
        } else if (escape === undefined || !'"\\/bfnrt'.includes(escape)) {
          invalid()
        }
      }
    }
    return invalid()
  }

  function value(depth: number): void {
    if (depth > RAW_JSON_MAX_DEPTH) throw 'raw_json_limit'
    space()
    const c = raw[pos]
    if (c === '{') {
      pos++
      const names = new Set<string>()
      if (take('}')) return
      do {
        space()
        const name = JSON.parse(stringToken()) as string
        if (names.has(name)) duplicate = true
        names.add(name)
        requireChar(':')
        value(depth + 1)
      } while (take(','))
      requireChar('}')
      return
    }
    if (c === '[') {
      pos++
      if (take(']')) return
      do {
        value(depth + 1)
      } while (take(','))
      requireChar(']')
      return
    }
    if (c === '"') {
      stringToken()
      return
    }
    for (const literal of ['true', 'false', 'null']) {
      if (raw.startsWith(literal, pos)) {
        pos += literal.length
        return
      }
    }
    numberToken.lastIndex = pos
    if (!numberToken.test(raw)) invalid()
    const end = numberToken.lastIndex
    if (checkNumbers) {
      if (end - pos > MAX_NUMBER_TOKEN_LENGTH) throw 'raw_json_limit'
      if (!retainsDecimalValue(raw.slice(pos, end))) numericLoss = true
    }
    pos = end
  }

  try {
    value(0)
    space()
    if (pos !== raw.length) return 'invalid_json'
    if (duplicate) return 'ambiguous_json'
    return numericLoss ? 'numeric_fidelity' : 'ok'
  } catch (error) {
    return error === 'raw_json_limit' ? 'raw_json_limit' : 'invalid_json'
  }
}
