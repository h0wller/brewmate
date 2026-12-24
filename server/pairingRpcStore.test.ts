import { describe, expect, it } from 'vitest'
import { PairingQuotaError } from './pairing'
import { createPairingRpcStore } from './pairingRpcStore'
import type { PairingRpcClient, PairingRpcResult } from './pairingRpcStore'
import type { PairingRecord } from './pairing'

const admission = '9'.repeat(32)
const state: PairingRecord = {
  kind: 'brewmate-pairing-v1', hostDigest: 'a'.repeat(64), snapshot: {}, updatedAt: '2026-01-01T00:00:00.000Z',
  createdAt: 1, expiresAt: 2,
}

function client(handler: (name: string, args: Record<string, unknown>) => PairingRpcResult) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const rpc: PairingRpcClient = {
    rpc(name, args) {
      calls.push({ name, args })
      return Promise.resolve(handler(name, args))
    },
  }
  return { client: rpc, calls }
}

describe('pairing RPC store', () => {
  it('maps the read row and normalizes a bigint version', async () => {
    const fake = client(() => ({ data: [{ version: '3', state }], error: null }))
    const store = createPairingRpcStore(fake)
    await expect(store.read('a'.repeat(32))).resolves.toEqual({ version: 3, state })
    expect(fake.calls).toEqual([{ name: 'pairing_read', args: { p_id: 'a'.repeat(32) } }])
  })

  it('returns null for an absent row and rejects a malformed reply', async () => {
    await expect(createPairingRpcStore(client(() => ({ data: [], error: null }))).read('a'.repeat(32)))
      .resolves.toBeNull()
    for (const version of ['x', null, undefined]) {
      await expect(createPairingRpcStore(client(() => ({ data: [{ version, state }], error: null }))).read('a'.repeat(32)))
        .rejects.toThrow(/повреждённая строка/)
    }
    await expect(createPairingRpcStore(client(() => ({ data: null, error: null }))).sweep())
      .rejects.toThrow(/неожиданный ответ/)
  })

  it('passes CAS version through and requires a boolean reply', async () => {
    const fake = client(() => ({ data: true, error: null }))
    const store = createPairingRpcStore(fake)
    await expect(store.create('a'.repeat(32), state, admission)).resolves.toBe(true)
    await expect(store.replace('a'.repeat(32), 7, state)).resolves.toBe(true)
    expect(fake.calls).toEqual([
      { name: 'pairing_create', args: { p_id: 'a'.repeat(32), p_state: state, p_admission: admission } },
      { name: 'pairing_replace', args: { p_id: 'a'.repeat(32), p_version: 7, p_state: state } },
    ])
    await expect(createPairingRpcStore(client(() => ({ data: 'yes', error: null }))).create('a'.repeat(32), state, admission))
      .rejects.toThrow(/неожиданный ответ/)
  })

  it('surfaces database errors with the RPC name and maps the sweep count', async () => {
    await expect(createPairingRpcStore(client(() => ({ data: null, error: { message: 'permission denied' } })))
      .read('a'.repeat(32))).rejects.toThrow('pairing_read: permission denied')
    await expect(createPairingRpcStore(client(() => ({ data: 2, error: null }))).sweep()).resolves.toBe(2)
    await expect(createPairingRpcStore(client(() => ({ data: -1, error: null }))).sweep())
      .rejects.toThrow(/неожиданный ответ/)
  })

  it('maps a database quota denial to PairingQuotaError', async () => {
    const fake = client(() => ({ data: null, error: { message: 'pairing session limit reached', code: '54000' } }))
    await expect(createPairingRpcStore(fake).create('a'.repeat(32), state, admission)).rejects.toBeInstanceOf(PairingQuotaError)
    const tooLarge = client(() => ({ data: null, error: { message: 'pairing snapshot is too large', code: '54000' } }))
    await expect(createPairingRpcStore(tooLarge).create('a'.repeat(32), state, admission)).rejects.not.toBeInstanceOf(PairingQuotaError)
  })
})
