import { createClient } from '@supabase/supabase-js'
import { hasHiddenRecipeGrindFields } from '../grinders/grind'
import { buildPayload, hasPrototypeRecordId, mergeData, sanitizeData } from './merge'
import type { AppData } from './merge'
import { safeWrite } from '../storageError'
import { syncFailureMessage } from './uiMessages'

export interface SyncConfig { url: string; anonKey: string; code: string; lastSyncAt?: string }
export type SyncData = AppData

const KEY = 'brewmate.sync.v1'
const MAX_SYNC_ATTEMPTS = 5

/** An empty SELECT also covers rows hidden by access rules; do not infer absence. */
export class SyncJournalUnavailableError extends Error {
  constructor() {
    super('Сервер не вернул журнал по этому коду. Он не найден или недоступен. Проверьте код, адрес сервера и права доступа.')
    this.name = 'SyncJournalUnavailableError'
  }
}

export const loadSyncConfig = (): SyncConfig | null => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { return null }
}

export const saveSyncConfig = (c: SyncConfig): boolean => safeWrite(localStorage, KEY, c)

export type SyncConfigWitness = { raw: string; config: SyncConfig }

/** A single read binds the connection identity and exact persisted bytes.
 * Only cooperating current clients share the journal lock; this is not a
 * localStorage transaction, nor a fence against older code. */
export function readSyncConfigWitness(): SyncConfigWitness | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw === null) return null
    const config: SyncConfig = JSON.parse(raw)
    if (!config || typeof config.url !== 'string' || typeof config.anonKey !== 'string'
      || typeof config.code !== 'string') return null
    return { raw, config }
  } catch { return null }
}

export function sameSyncTarget(a: SyncConfig, b: SyncConfig | null): boolean {
  return b !== null && a.url === b.url && a.anonKey === b.anonKey && a.code === b.code
}

export function requireSyncTarget(expected: SyncConfig): SyncConfigWitness {
  const current = readSyncConfigWitness()
  if (!current || !sameSyncTarget(expected, current.config)) {
    throw new Error('Настройки подключения изменились на устройстве. Проверьте текущий код и повторите обмен.')
  }
  return current
}

/** Caller holds the same lock as the local apply and settings save.
 * Preserve all externally changed bytes, including another timestamp for the
 * same journal. An unchanged witness may be stamped without losing extra fields. */
export function stampSyncConfig(witness: SyncConfigWitness, lastSyncAt: string): {
  status: 'saved' | 'preserved' | 'failed'; config: SyncConfig | null
} {
  const current = readSyncConfigWitness()
  if (!current || current.raw !== witness.raw) return { status: 'preserved', config: current?.config ?? null }
  const config = { ...current.config, lastSyncAt }
  return saveSyncConfig(config) ? { status: 'saved', config } : { status: 'failed', config: current.config }
}

/* BM-XXXX-XXXX-XXXX: 12 символов из 32 → 60 бит случайности (crypto, а не Math.random) */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const genCode = () => {
  const s = Array.from(crypto.getRandomValues(new Uint8Array(12)), x => CODE_ALPHABET[x % 32]).join('')
  return `BM-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`
}

export interface SyncSnapshot {
  data: unknown
  updatedAt: string | null
}

export interface SyncWrite {
  id: string
  data: Record<string, unknown>
  updated_at: string
}

export interface SyncStoreError {
  code?: string
  message: string
}

export interface SyncStore {
  read(): Promise<SyncSnapshot | null>
  insert(row: SyncWrite): Promise<{ inserted: boolean; error?: SyncStoreError }>
  update(row: SyncWrite, expectedUpdatedAt: string | null): Promise<{ updated: boolean; error?: SyncStoreError }>
}

function nextUpdatedAt(current: string | null, now: number): string {
  if (!Number.isFinite(now)) throw new Error('push: некорректное локальное время')
  const currentMs = current === null ? Number.NEGATIVE_INFINITY : Date.parse(current)
  if (current !== null && !Number.isFinite(currentMs)) {
    throw new Error('pull: сервер вернул некорректный updated_at')
  }
  return new Date(Math.max(now, currentMs + 1)).toISOString()
}

/**
 * Merge and persist one local snapshot using optimistic concurrency.
 *
 * updated_at is used only as a row version token. A stale UPDATE never falls
 * back to unconditional upsert: the latest server payload is fetched and
 * merged again before another attempt.
 */
export async function syncWithStore(
  code: string,
  local: SyncData,
  store: SyncStore,
  now: () => number = Date.now,
  allowCreate = false,
): Promise<SyncData> {
  if (hasHiddenRecipeGrindFields(local)) throw new Error('В локальных рецептах есть несовместимые данные помола. Обмен остановлен до записи.')
  if (hasPrototypeRecordId(local)) throw new Error('В локальных данных есть несовместимый идентификатор. Обмен остановлен до записи.')
  let firstInsertConflict = false
  let canInsert = allowCreate

  for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt += 1) {
    const remote = await store.read()
    if (remote && hasHiddenRecipeGrindFields(remote.data)) throw new Error('На сервере есть несовместимые данные помола рецепта. Обмен остановлен до записи. Обновите приложение на совместимую версию.')
    if (remote && hasPrototypeRecordId(remote.data)) throw new Error('На сервере есть несовместимый идентификатор. Обмен остановлен до записи.')
    if (remote) canInsert = false // an existing row must never be recreated by this operation
    if (!remote && !canInsert) {
      if (firstInsertConflict) throw new Error('Создание журнала отклонено: сервер не подтвердил доступ к строке по этому коду. Проверьте код и права SELECT, затем повторите обмен.')
      throw new SyncJournalUnavailableError()
    }
    const merged = remote ? mergeData(local, sanitizeData(remote.data)) : local
    const write: SyncWrite = {
      id: code,
      data: buildPayload(remote?.data, merged),
      updated_at: nextUpdatedAt(remote?.updatedAt ?? null, now()),
    }

    if (!remote) {
      // A single explicit user decision permits at most one INSERT attempt.
      // A racing 23505 re-reads the winner and proceeds only via CAS update.
      canInsert = false
      const result = await store.insert(write)
      if (result.error) {
        if (result.error.code === '23505') {
          firstInsertConflict = true
          continue
        }
        throw new Error(syncFailureMessage(result.error))
      }
      if (result.inserted) return merged
      throw new Error('push: Supabase не подтвердил создание строки синхронизации')
    }

    const result = await store.update(write, remote.updatedAt)
    if (result.error) {
      /* A server-side CAS conflict means another writer advanced the version
         between our read and write. Re-read and merge again, still bounded by
         MAX_SYNC_ATTEMPTS. */
      if (result.error.message.startsWith('SYNC_CAS_CONFLICT')) continue
      throw new Error(syncFailureMessage(result.error))
    }
    if (result.updated) return merged

    /* An empty UPDATE may mean either a stale version or an RLS/permission no-op.
       Re-read once: retry only when the row version actually changed or disappeared. */
    const latest = await store.read()
    if (!latest || latest.updatedAt !== remote.updatedAt) continue

    throw new Error(
      'push: Supabase не обновил строку при неизменной версии. Проверьте права UPDATE и SELECT в RLS.',
    )
  }

  if (firstInsertConflict) {
    throw new Error(
      'push: запись синхронизации постоянно создаётся или обновляется другим устройством. Проверьте доступ SELECT и повторите синхронизацию.',
    )
  }
  throw new Error('push: конфликт синхронизации — данные менялись параллельно. Повторите попытку.')
}

export async function syncAll(cfg: SyncConfig, local: SyncData, allowCreate = false, beforeWrite?: () => void): Promise<SyncData> {
  if (typeof cfg.code !== 'string' || !cfg.code.trim()) throw new Error('Введите код подключения.')
  const sb = createClient(cfg.url, cfg.anonKey, {
    global: { headers: { 'x-sync-code': cfg.code } },
  })

  const store: SyncStore = {
    async read() {
      const { data, error } = await sb
        .from('sync')
        .select('data, updated_at')
        .eq('id', cfg.code)
        .maybeSingle()
      if (error) throw new Error(syncFailureMessage(error))
      if (!data) return null

      const updatedAt: unknown = data.updated_at
      if (updatedAt !== null && typeof updatedAt !== 'string') {
        throw new Error('pull: в строке sync отсутствует корректный updated_at')
      }
      return { data: data.data, updatedAt: updatedAt as string | null }
    },

    async insert(row) {
      beforeWrite?.()
      const { data, error } = await sb
        .from('sync')
        .insert(row)
        .select('id')
        .maybeSingle()
      if (error) return { inserted: false, error: { code: error.code, message: error.message } }
      return { inserted: Boolean(data) }
    },

    async update(row, expectedUpdatedAt) {
      beforeWrite?.()
      let query = sb
        .from('sync')
        .update({ data: row.data, updated_at: row.updated_at })
        .eq('id', cfg.code)
      query = expectedUpdatedAt === null
        ? query.is('updated_at', null)
        : query.eq('updated_at', expectedUpdatedAt)
      /*
       * The database compatibility trigger verifies this token against OLD.updated_at.
       * Keep it on this PATCH only; GET and first-time INSERT do not carry a CAS token.
       * The sentinel represents legacy rows whose updated_at is NULL.
       */
      const expectedVersion = expectedUpdatedAt ?? '__NULL__'
      const { data, error } = await query
        .setHeader('x-sync-expected-updated-at', expectedVersion)
        .select('id')
        .maybeSingle()
      if (error) return { updated: false, error: { code: error.code, message: error.message } }
      return { updated: Boolean(data) }
    },
  }

  return syncWithStore(cfg.code, local, store, Date.now, allowCreate)
}
