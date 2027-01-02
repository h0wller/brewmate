import { describe, expect, it } from 'vitest'
import { nativePwaPort, parsePwaPort, pwaOrigin, serverPwaPort } from './pwaPort.mjs'

describe('PWA E2E port selection', () => {
  it('preserves the default and uses explicit decimal ports', () => {
    expect(nativePwaPort(undefined)).toBe(4173)
    expect(serverPwaPort([])).toBe(4173)
    expect(serverPwaPort(['--port=4591'])).toBe(4591)
    expect(pwaOrigin(nativePwaPort('4592'))).toBe('http://127.0.0.1:4592')
    expect(parsePwaPort('65535')).toBe(65535)
  })
  it.each(['', ' ', '0', '1023', '06535', '65536', '1e4', '4591; echo x', '+4591', '4591\n'])('rejects invalid port %j', value => {
    expect(() => nativePwaPort(value)).toThrow('Invalid PWA E2E port')
    expect(() => serverPwaPort([`--port=${value}`])).toThrow('Invalid PWA E2E port')
  })
  it('protects the old runner port and rejects unsupported server arguments', () => {
    expect(() => nativePwaPort('4174')).toThrow('reserved')
    expect(() => serverPwaPort(['--port', '4591'])).toThrow('Expected only')
    expect(() => serverPwaPort(['--port=4591', '--port=4592'])).toThrow('Expected only')
  })
})
