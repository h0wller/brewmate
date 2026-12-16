import { describe, expect, it } from 'vitest'
import { cuppingRoomLaunch } from './roomLaunch'

const dev = { dev: true, mode: 'development', appOrigin: 'http://127.0.0.1:4173' }
const staging = { dev: false, mode: 'cupping-staging', appOrigin: 'https://app.example.test' }

describe('isolated cupping room entry', () => {
  it('only enables configured HTTPS staging or dedicated loopback dev origins', () => {
    expect(cuppingRoomLaunch('https://room.example.test', staging)).toBe('https://room.example.test/#host')
    expect(cuppingRoomLaunch('http://127.0.0.1:4137', dev)).toBe('http://127.0.0.1:4137/#host')
    expect(cuppingRoomLaunch('https://room.example.test', { ...staging, mode: 'production' })).toBeUndefined()
    expect(cuppingRoomLaunch('http://127.0.0.1:4137', staging)).toBeUndefined()
  })

  it('rejects arbitrary input, the app origin, and HTTP LAN or lookalike origins', () => {
    for (const bad of [undefined, '/rooms', 'https://room.example.test/', 'https://room.example.test?create',
      'https://room.example.test#room', 'https://someone@room.example.test', 'http://localhost.example.test',
      'http://192.168.1.3:4137', dev.appOrigin, 'javascript:alert(1)']) {
      expect(cuppingRoomLaunch(bad, dev)).toBeUndefined()
    }
  })
})
