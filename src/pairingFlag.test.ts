import { afterEach, describe, expect, it, vi } from 'vitest'
import { pairingEnabled } from './pairingFlag'

afterEach(() => vi.unstubAllEnvs())

describe('pairing feature flag', () => {
  it('is disabled unless the build explicitly enables the relay', () => {
    expect(pairingEnabled()).toBe(false)
    vi.stubEnv('VITE_BM_PAIRING', '1')
    expect(pairingEnabled()).toBe(true)
    vi.stubEnv('VITE_BM_PAIRING', '0')
    expect(pairingEnabled()).toBe(false)
  })
})
