import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { inspectRawJson, inspectRawJsonFidelity } from './rawJsonInspection'

describe('experimental decimal serialization fidelity (#221 B1)', () => {
  it.each([
    '0', '0.0', '0e+999', '0e-999', '0.1', '9.18', '35.0',
    '1.50e+1', '0.00100e2', '-1.2500', '1000e-3',
    '9007199254740991', '9007199254740992', '1e20',
    '1.7976931348623157e308', '5e-324',
    '1e+' + '0'.repeat(100) + '1',
  ])('retains the mathematical decimal value of %s', token => {
    expect(inspectRawJsonFidelity(token)).toBe('ok')
  })

  it.each([
    '9007199254740993', '-9007199254740993', '0.10000000000000001',
    '1.0000000000000001', '1e-400', '-1e-400', '4e-324',
    '1.7976931348623158e308', '1e309', '-1e400',
    '-0', '-0.00e5', '-0e-999',
    '1e9999999999999999999999999999999999',
    '1e-9999999999999999999999999999999999',
  ])('refuses numeric information loss in %s without changing syntax policy', token => {
    expect(inspectRawJson(token)).toBe('ok')
    expect(inspectRawJsonFidelity(token)).toBe('numeric_fidelity')
  })

  it('scans nested opaque numbers, but does not parse JSON-like strings', () => {
    expect(inspectRawJsonFidelity('{"opaque":[{"v":9007199254740993}]}')).toBe('numeric_fidelity')
    expect(inspectRawJsonFidelity('{"9007199254740993":"1e400","text":"[-0]"}')).toBe('ok')
  })

  it('preserves syntax and ambiguity refusal', () => {
    expect(inspectRawJsonFidelity('[1e400,]')).toBe('invalid_json')
    expect(inspectRawJsonFidelity('{"x":1e400,"x":1}')).toBe('ambiguous_json')
    expect(inspectRawJsonFidelity('{"x":1,"\\u0078":2}')).toBe('ambiguous_json')
  })

  it('bounds numerical token processing, even for mathematically simple values', () => {
    const atLimit = '1.' + '0'.repeat(1022)
    expect(inspectRawJsonFidelity(atLimit)).toBe('ok')
    expect(inspectRawJsonFidelity(atLimit + '0')).toBe('raw_json_limit')
    expect(inspectRawJsonFidelity('1e+' + '0'.repeat(5000))).toBe('raw_json_limit')
    expect(inspectRawJson(atLimit + '0')).toBe('ok')
  })

  it('property: finite JSON-serialized numbers are accepted', () => {
    fc.assert(fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), n => {
      expect(inspectRawJsonFidelity(JSON.stringify(n))).toBe('ok')
    }), { numRuns: 1000 })
  })

  it('property: a nonzero digit beyond the shortest representation is refused', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 9999 }), n => {
      expect(inspectRawJsonFidelity(String(n) + '.' + '0'.repeat(30) + '1')).toBe('numeric_fidelity')
    }), { numRuns: 200 })
  })
})
