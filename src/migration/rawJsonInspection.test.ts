import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { inspectRawJson, RAW_JSON_MAX_DEPTH, RAW_JSON_MAX_LENGTH } from './rawJsonInspection'

describe('raw JSON grammar and bounded ambiguity inspection', () => {
  it.each(['null', 'true', 'false', '0', '-0', '1e400', '1e-400', '0.1',
    ' \r\n\t [1,{"x":"\\u0000"}] ', '"\\uD800"', '{}', '[]',
    '{"x":1,"nested":{"x":2}}', '[{"x":1},{"x":2}]',
  ])('accepts valid syntax without deciding numeric or domain policy: %s', raw => {
    expect(inspectRawJson(raw)).toBe('ok')
  })

  it.each(['', ' ', '01', '-01', '1.', '.1', '1e', '1e+', '+1',
    'true false', '[1,]', '{"x":1,}', '{"x" 1}', '{"x":}', '["a" "b"]',
    '"\\u123"', '"\\uXXXX"', '"\\v"', '"unterminated', '"a\nb"', '\ufeff{}',
    '{"x":1,"x":2,}', 'null{}',
  ])('refuses malformed grammar: %j', raw => {
    expect(inspectRawJson(raw)).toBe('invalid_json')
  })

  it('distinguishes escaped equivalent names from canonically distinct names', () => {
    expect(inspectRawJson('{"a":1,"\\u0061":2}')).toBe('ambiguous_json')
    expect(inspectRawJson('{"é":1,"e\\u0301":2}')).toBe('ok')
  })

  it('bounds root-zero nesting without recursing past the limit', () => {
    const nested = (n: number) => '['.repeat(n) + '0' + ']'.repeat(n)
    expect(inspectRawJson(nested(RAW_JSON_MAX_DEPTH))).toBe('ok')
    expect(inspectRawJson(nested(RAW_JSON_MAX_DEPTH + 1))).toBe('raw_json_limit')
    expect(inspectRawJson(nested(10_000))).toBe('raw_json_limit')
  })

  it('bounds raw length before inspection; does not truncate', () => {
    const raw = '"' + 'x'.repeat(RAW_JSON_MAX_LENGTH - 2) + '"'
    expect(inspectRawJson(raw)).toBe('ok')
    expect(inspectRawJson(raw + ' ')).toBe('raw_json_limit')
  })

  it('property: serialized ordinary JSON is accepted', () => {
    fc.assert(fc.property(fc.json(), raw => {
      expect(inspectRawJson(raw)).toBe('ok')
    }), { numRuns: 300 })
  })
})
