import type { LobbyStore } from './cuppingLobby.js'

type RpcCall = (action: 'read' | 'create' | 'replace', args: Record<string, unknown>) => Promise<unknown>

/**
 * The staged #284 RPC stores opaque JSON and exposes versioned replacement.
 * The caller owns isolated-environment authorization and the RPC's private token.
 * The old pilot record is never written by the lobby command service.
 */
export function lobbyRpcStore(call: RpcCall): LobbyStore {
  return {
    async read(id) {
      const result = await call('read', {p_id:id})
      if (result === null) return null
      if (!result || typeof result !== 'object' || !('state' in result) ||
          !('version' in result) || typeof result.version !== 'number' ||
          !Number.isSafeInteger(result.version) || result.version < 0) throw new Error('Invalid lobby storage response.')
      return { version:result.version, state:result.state }
    },
    async create(id, state, organizerProof) {
      const result = await call('create', {p_id:id, p_state:state, ...(organizerProof ? {p_grant_digest:organizerProof} : {})})
      if (typeof result !== 'boolean') throw new Error('Invalid lobby storage response.')
      return result
    },
    async replace(id, version, state) {
      const result = await call('replace', {p_id:id, p_state:state, p_version:version})
      if (typeof result !== 'boolean') throw new Error('Invalid lobby storage response.')
      return result
    },
  }
}
