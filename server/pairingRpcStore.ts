import { createClient } from '@supabase/supabase-js'
import type { PairingStore } from './pairing.js'
import { PairingAdmissionError, PairingQuotaError } from './pairing.js'

/* PairingStore поверх существующего PostgreSQL/Supabase через SECURITY DEFINER RPC.
   Тот же протокол и тот же PairingService, что у файлового пилота: меняется только
   хранилище. CAS выполняет один UPDATE ... WHERE version = p_version в базе,
   поэтому он атомарен между независимыми процессами.

   Клиент создаётся только на сервере: публичный anon/publishable ключ и серверный
   RPC-токен; service_role не нужен. В браузер этот модуль не попадает: прямой доступ
   anon/authenticated к таблице закрыт, четыре SECURITY DEFINER RPC доступны роли anon
   только с digest серверного токена. */

export type PairingRpcResult = { data: unknown; error: { message: string; code?: string } | null }
export type PairingRpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<PairingRpcResult>
}

/** Неизвестная ошибка RPC с сохранённым SQLSTATE для mappings на уровне store. */
export class PairingRpcError extends Error {
  readonly pgCode?: string
  constructor(message: string, pgCode?: string) {
    super(message)
    this.pgCode = pgCode
  }
}

export type PairingRpcStore = PairingStore & { sweep(): Promise<number> }

export function createPairingRpcStore({ client, prefix = 'pairing_', token }: {
  client: PairingRpcClient
  /** Префикс имён RPC: публичная поверхность развёртывания может быть bm_pairing_v1_. */
  prefix?: string
  /** Серверный RPC-токен; SQL проверяет его digest и не требует других секретов. */
  token?: string
}): PairingRpcStore {
  const rpc = async (action: string, args: Record<string, unknown>): Promise<unknown> => {
    const name = prefix + action
    const { data, error } = await client.rpc(name, token === undefined ? args : { ...args, p_token: token })
    if (error) {
      if (error.code === '54000' && /limit reached/i.test(error.message)) {
        throw new PairingQuotaError(name + ': ' + error.message)
      }
      if (error.code === '42501' && /admission required/i.test(error.message)) {
        throw new PairingAdmissionError('admission-required')
      }
      if (error.code === '42501' && /admission already used/i.test(error.message)) {
        throw new PairingAdmissionError('admission-used')
      }
      throw new PairingRpcError(name + ': ' + error.message, error.code)
    }
    return data
  }
  const booleanReply = (name: string, data: unknown): boolean => {
    if (typeof data !== 'boolean') throw new Error(name + ': неожиданный ответ базы')
    return data
  }

  return {
    async read(id) {
      const data = await rpc('read', { p_id: id })
      const rows = Array.isArray(data) ? data : data ? [data] : []
      const row = rows[0] as { version?: unknown; state?: unknown } | undefined
      if (!row) return null
      if (typeof row.version !== 'number' && typeof row.version !== 'string') {
        throw new Error('pairing_read: повреждённая строка')
      }
      const version = Number(row.version)
      if (!Number.isSafeInteger(version) || version < 0 || !row.state || typeof row.state !== 'object') {
        throw new Error('pairing_read: повреждённая строка')
      }
      return { version, state: row.state }
    },
    async create(id, state, admission) {
      try {
        return booleanReply('pairing_create', await rpc('create', { p_id: id, p_state: state, p_admission: admission }))
      } catch (error) {
        if (error instanceof PairingQuotaError || error instanceof PairingAdmissionError) throw error
        // Чужая или изменённая сессия не раскрывается: общий конфликт без деталей.
        if (error instanceof PairingRpcError && error.pgCode === '23505') return false
        throw error
      }
    },
    async replace(id, version, state) {
      return booleanReply('pairing_replace', await rpc('replace', { p_id: id, p_version: version, p_state: state }))
    },
    async sweep() {
      const data = await rpc('sweep', {})
      if (typeof data !== 'number' && typeof data !== 'string') throw new Error('pairing_sweep: неожиданный ответ базы')
      const removed = Number(data)
      if (!Number.isSafeInteger(removed) || removed < 0) throw new Error('pairing_sweep: неожиданный ответ базы')
      return removed
    },
  }
}

/* Клиент и ключ читаются только на сервере из окружения; в клиентский код они не попадают. */
export function pairingRpcClientFromEnv(env: Record<string, string | undefined> = process.env): PairingRpcClient {
  const url = env.PAIRING_SUPABASE_URL
  const key = env.PAIRING_SUPABASE_KEY
  if (!url || !key) throw new Error('Нужны PAIRING_SUPABASE_URL и PAIRING_SUPABASE_KEY.')
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  return { rpc: (name, args) => client.rpc(name, args) as PromiseLike<PairingRpcResult> }
}
