import { describe, expect, it, vi } from 'vitest'
import { runSync } from './runSync'
import { applyLocalData } from './applyLocal'
import { emptyData, type AppData } from './merge'
import { assertLocalJournalWritable } from '../storage'
import { GRIND_CHECKS_KEY, GRIND_CHECKS_PROTECTED } from '../grind/store'

const success = '✅ Готово: данные синхронизированы с сервером и сохранены на устройстве.'
const localFailureWarning = 'Серверная синхронизация завершена, но локально не сохранены'
const configWarning = 'Настройки подключения на устройстве не сохранились.'

describe('runSync', () => {
  it('reports cloud success with a local failure when the protected state changes while the server is delayed', async () => {
    let protectedWritable = true
    let resolveFetch!: (value: { n: number }) => void
    const fetchMerged = vi.fn(() => new Promise<{ n: number }>(resolve => { resolveFetch = resolve }))
    const applyLocal = vi.fn(() => protectedWritable ? [] : ['журнал'])
    const onMerged = vi.fn()
    const saveConfig = vi.fn(() => true)

    const pending = runSync({ fetchMerged, applyLocal, saveConfig, onMerged })
    expect(fetchMerged).toHaveBeenCalledTimes(1)

    // The server is still in flight: local protected state becomes unwritable.
    protectedWritable = false
    resolveFetch({ n: 1 })

    const result = await pending

    expect(fetchMerged).toHaveBeenCalledTimes(1)
    expect(applyLocal).toHaveBeenCalledWith({ n: 1 })
    expect(result.apply).toBe(false)
    expect(result.message).toContain(localFailureWarning)
    expect(result.message).toContain('журнал')
    expect(result.message).not.toContain('✅')
    expect(onMerged).not.toHaveBeenCalled()
    expect(saveConfig).not.toHaveBeenCalled()
  })

  it('reports ordinary success and applies the merged data', async () => {
    const merged = { n: 2 }
    const result = await runSync({
      fetchMerged: async () => merged,
      applyLocal: () => [],
      saveConfig: () => true,
      onMerged: vi.fn(),
    })

    expect(result.apply).toBe(true)
    expect(result.message).toBe(success)
    expect(result.message).not.toContain('⚠️')
  })

  it('calls onMerged once with the merged data on success', async () => {
    const merged = { n: 3 }
    const onMerged = vi.fn()
    await runSync({
      fetchMerged: async () => merged,
      applyLocal: () => [],
      saveConfig: () => true,
      onMerged,
    })

    expect(onMerged).toHaveBeenCalledTimes(1)
    expect(onMerged).toHaveBeenCalledWith(merged)
  })

  it('keeps success but warns when the config write fails', async () => {
    const onMerged = vi.fn()
    const result = await runSync({
      fetchMerged: async () => ({ n: 4 }),
      applyLocal: () => [],
      saveConfig: () => false,
      onMerged,
    })

    expect(result.apply).toBe(true)
    expect(result.message).toContain(success)
    expect(result.message).toContain(configWarning)
    expect(onMerged).toHaveBeenCalledTimes(1)
  })

  it('propagates a server failure without touching local state', async () => {
    const error = new Error('network down')
    const applyLocal = vi.fn(() => [])
    const onMerged = vi.fn()
    const saveConfig = vi.fn(() => true)

    const pending = runSync({
      fetchMerged: () => Promise.reject(error),
      applyLocal,
      saveConfig,
      onMerged,
    })

    await expect(pending).rejects.toBe(error)
    expect(applyLocal).not.toHaveBeenCalled()
    expect(onMerged).not.toHaveBeenCalled()
    expect(saveConfig).not.toHaveBeenCalled()
  })

  it('applies the merged data before writing the config, and only on success', async () => {
    const order: string[] = []
    await runSync({
      fetchMerged: async () => ({ n: 5 }),
      applyLocal: () => [],
      saveConfig: () => { order.push('saveConfig'); return true },
      onMerged: () => { order.push('onMerged') },
    })
    expect(order).toEqual(['onMerged', 'saveConfig'])

    order.length = 0
    const onMerged = vi.fn(() => { order.push('onMerged') })
    const saveConfig = vi.fn(() => { order.push('saveConfig'); return true })
    await runSync({
      fetchMerged: async () => ({ n: 6 }),
      applyLocal: () => ['журнал'],
      saveConfig,
      onMerged,
    })
    expect(order).toEqual([])
    expect(onMerged).not.toHaveBeenCalled()
    expect(saveConfig).not.toHaveBeenCalled()
  })

  it('distinguishes confirmed cloud commit from a real late opaque journal rejection', async () => {
    const key = 'brewmate.logs.v1'
    const store: Record<string, string> = { [key]: '[]', 'brewmate.deleted.v1': '{}' }
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, value: string) => { store[k] = value },
    })
    try {
      assertLocalJournalWritable()
      let resolveFetch!: (value: AppData) => void
      const fetchMerged = vi.fn(() => new Promise<AppData>(resolve => { resolveFetch = resolve }))
      const onMerged = vi.fn()
      const saveConfig = vi.fn(() => true)
      const pending = runSync({ fetchMerged, applyLocal: applyLocalData, onMerged, saveConfig })

      // Another writer introduces opaque evidence after preflight but before the server confirms.
      store[key] = JSON.stringify([{
        id: 'opaque-local', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
        tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
        curve: [{ t: 0, g: 0 }, { t: null, g: 240, evidence: { version: 2, kind: 'future', proof: 'opaque-local' } }],
      }])
      const before = { ...store }
      resolveFetch(emptyData())
      const result = await pending

      expect(result.apply).toBe(false)
      expect(result.message).toContain('⚠️ Серверная синхронизация завершена, но локальное применение остановлено:')
      expect(result.message).toContain('provenance неизвестной версии')
      expect(result.message).not.toContain('✅')
      expect(store).toEqual(before)
      expect(fetchMerged).toHaveBeenCalledTimes(1)
      expect(onMerged).not.toHaveBeenCalled()
      expect(saveConfig).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves every local key if unknown grinder quality arrives before confirmed cloud apply', async () => {
    const store: Record<string,string> = { 'brewmate.logs.v1':'[]', 'brewmate.deleted.v1':'{}', [GRIND_CHECKS_KEY]:'[]' }
    const writes=vi.fn((key:string,value:string)=>{store[key]=value})
    vi.stubGlobal('localStorage',{getItem:(key:string)=>store[key]??null,setItem:writes})
    try {
      let resolveFetch!: (value:AppData)=>void
      const fetchMerged=vi.fn(()=>new Promise<AppData>(resolve=>{resolveFetch=resolve}))
      const onMerged=vi.fn(),saveConfig=vi.fn(()=>true)
      const pending=runSync({fetchMerged,applyLocal:applyLocalData,onMerged,saveConfig})
      store[GRIND_CHECKS_KEY]=JSON.stringify([{id:'future',at:1,setting:20,size:'medium',d10:100,d50:500,d90:900,n:300,source:'photo',flags:['clumps','future_flag']}],null,2)
      const before={...store}
      resolveFetch(emptyData())
      const result=await pending
      expect(result.apply).toBe(false)
      expect(result.message).toContain('Серверная синхронизация завершена, но локальное применение остановлено:')
      expect(result.message).toContain(GRIND_CHECKS_PROTECTED)
      expect(writes).not.toHaveBeenCalled()
      expect(store).toEqual(before)
      expect(fetchMerged).toHaveBeenCalledTimes(1)
      expect(onMerged).not.toHaveBeenCalled()
      expect(saveConfig).not.toHaveBeenCalled()
    } finally {vi.unstubAllGlobals()}
  })
  it('reports a local application exception after cloud success without retrying', async () => {
    const fetchMerged = vi.fn(async () => ({ n: 7 }))
    const saveConfig = vi.fn(() => true)
    const result = await runSync({
      fetchMerged, applyLocal: () => [],
      onMerged: () => { throw new Error('local projection failed') },
      saveConfig,
    })
    expect(result.apply).toBe(false)
    expect(result.message).toContain('Серверная синхронизация завершена, но локальное применение остановлено:')
    expect(result.message).toContain('local projection failed')
    expect(fetchMerged).toHaveBeenCalledTimes(1)
    expect(saveConfig).not.toHaveBeenCalled()
  })

  it('keeps data success with a config warning if reading or writing config throws', async () => {
    const onMerged = vi.fn()
    const result = await runSync({
      fetchMerged: async () => ({ n: 8 }), applyLocal: () => [], onMerged,
      saveConfig: () => { throw new Error('config unavailable') },
    })
    expect(result.apply).toBe(true)
    expect(result.message).toContain(success)
    expect(result.message).toContain(configWarning)
    expect(onMerged).toHaveBeenCalledTimes(1)
  })
})
