import { createClient } from '@supabase/supabase-js'
import { buildPayload, emptyData, mergeData, sanitizeData } from './merge'
import type { AppData, LocalSyncData } from './merge'
import { mergeExtractionRecords } from '../extraction/records'
import type { ExtractionRecord } from '../extraction/records'
import { stageExtractionRecords } from '../storage'
import { safeWrite } from '../storageError'
import { syncFailureMessage } from './uiMessages'
import { withJournalMutation } from '../journalMutation'
import { EXPERIMENT_SYNC_DISABLED, isExperimentalLocalOnly } from '../experimentalMode'

export interface SyncConfig { url: string; anonKey: string; code: string }
export type SyncData = AppData

const KEY = 'brewmate.sync.v1'
const MAX_SYNC_ATTEMPTS = 5

export const loadSyncConfig = (): SyncConfig | null => {
  if (isExperimentalLocalOnly()) return null
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { return null }
}

export const saveSyncConfig = (c: SyncConfig): boolean =>
  !isExperimentalLocalOnly() && safeWrite(localStorage, KEY, c)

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
  localSnapshot: LocalSyncData | (() => LocalSyncData),
  store: SyncStore,
  now: () => number = Date.now,
  preserveBeforePrune?: (records: ExtractionRecord[], sources: AppData[]) => boolean,
  withLocalMutation?: <T>(operation: () => T) => Promise<T>,
): Promise<SyncData> {
  let firstInsertConflict = false

  for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt += 1) {
    const remote = await store.read()
    const prepareWrite = () => {
      // The local anchor must never become part of the sync payload.
      const { stagedExtraction, ...local } = typeof localSnapshot === 'function' ? localSnapshot() : localSnapshot
      const incoming = remote ? sanitizeData(remote.data) : emptyData()
      const merged = remote || local.extractionRecords !== undefined ? mergeData(local, incoming, stagedExtraction) : local
      let outgoing = merged
      if (merged.extractionRecords) {
        const parents = new Set(merged.logs.map(log => log.id))
        const alreadyRemote = new Set(incoming.extractionRecords?.map(record => record.id))
        // Do not publish a local recovery copy without its verified cup.
        // A tombstone without a matching parent witness must not authorize deletion
        // or publish a local orphan as a new cloud observation.
        outgoing = { ...merged, extractionRecords: merged.extractionRecords.filter(record =>
          parents.has(record.logId) || alreadyRemote.has(record.id) ||
          (!stagedExtraction?.has(record.id) && !Object.hasOwn(merged.deleted, record.logId)),
        ) }
      }
      const write: SyncWrite = {
        id: code,
        data: buildPayload(remote?.data, outgoing),
        updated_at: nextUpdatedAt(remote?.updatedAt ?? null, now()),
      }
      if (preserveBeforePrune) {
        const union = mergeExtractionRecords(local.extractionRecords, incoming.extractionRecords, [], {})
        if (union) {
          const remaining = new Set(merged.extractionRecords?.map(record => record.id))
          const endangered = union.filter(record => !remaining.has(record.id))
          if (endangered.length) {
            // A newer cup can survive locally while PATCH is pending. Do not remove
            // the cloud copy until the endangered observations are durable locally.
            if (!preserveBeforePrune(endangered, [local, incoming])) {
              throw new Error('Синхронизация остановлена: не удалось сохранить исходные измерения перед обновлением сервера.')
            }
          }
        }
      }

      return { write, outgoing }
    }
    const { write, outgoing } = withLocalMutation ? await withLocalMutation(prepareWrite) : prepareWrite()

    if (!remote) {
      const result = await store.insert(write)
      if (result.error) {
        if (result.error.code === '23505') {
          firstInsertConflict = true
          continue
        }
        throw new Error(syncFailureMessage(result.error))
      }
      if (result.inserted) return outgoing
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
    if (result.updated) return outgoing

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

export async function syncAll(cfg: SyncConfig, local: LocalSyncData | (() => LocalSyncData)): Promise<SyncData> {
  if (isExperimentalLocalOnly()) throw new Error(EXPERIMENT_SYNC_DISABLED)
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
      const { data, error } = await sb
        .from('sync')
        .insert(row)
        .select('id')
        .maybeSingle()
      if (error) return { inserted: false, error: { code: error.code, message: error.message } }
      return { inserted: Boolean(data) }
    },

    async update(row, expectedUpdatedAt) {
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

  return syncWithStore(cfg.code, local, store, Date.now, stageExtractionRecords, withJournalMutation)
}
