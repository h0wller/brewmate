/** Experimental read-only syntax/ambiguity check. Not a data decoder.
 * Limits apply to each input string (UTF-16 code units, not UTF-8 bytes).
 * An oversized/deep input must remain available for recovery, not be trimmed.
 * Numeric fidelity and PostgreSQL wire compatibility are separate #221 slices.
 */
export const RAW_JSON_MAX_LENGTH = 8 * 1024 * 1024
export const RAW_JSON_MAX_DEPTH = 256

export type RawJsonInspection = 'ok' | 'invalid_json' | 'ambiguous_json' | 'raw_json_limit'

/** Walk the raw grammar before object decoding can erase repeated names.
 * Decode only member-name tokens, so equality is exactly JSON string equality
 * (including escape equivalents), never Unicode normalization or trimming.
 * Each object has its own set; string values are not interpreted as JSON.
 */
export function inspectRawJson(raw: string): RawJsonInspection {
  if (typeof raw !== 'string') return 'invalid_json'
  if (raw.length > RAW_JSON_MAX_LENGTH) return 'raw_json_limit'

  let pos = 0
  let duplicate = false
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
    pos = numberToken.lastIndex
  }

  try {
    value(0)
    space()
    if (pos !== raw.length) return 'invalid_json'
    return duplicate ? 'ambiguous_json' : 'ok'
  } catch (error) {
    return error === 'raw_json_limit' ? 'raw_json_limit' : 'invalid_json'
  }
}

/** Experimental stronger import check. RED baseline: syntax only. */
export type RawJsonFidelityInspection = RawJsonInspection | 'numeric_fidelity'
export function inspectRawJsonFidelity(raw: string): RawJsonFidelityInspection {
  return inspectRawJson(raw)
}
