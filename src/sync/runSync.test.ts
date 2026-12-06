import { describe, expect, it, vi } from 'vitest'
import { runSync } from './runSync'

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
})
