import { describe, expect, it } from 'vitest'
import { syncCompletion, syncConfigSaveWarning, syncFailureMessage } from './uiMessages'

describe('syncConfigSaveWarning', () => {
  it('does not show a warning when the config was persisted', () => {
    expect(syncConfigSaveWarning(true)).toBe('')
  })

  it('warns when server sync succeeded but local config persistence failed', () => {
    expect(syncConfigSaveWarning(false)).toContain('Настройки подключения на устройстве не сохранились')
  })
})

describe('syncCompletion', () => {
  const success = '✅ Готово: данные синхронизированы с сервером и сохранены на устройстве.'
  const configWarning = 'Настройки подключения на устройстве не сохранились.'

  it('reports cloud success with a local write failure without a false full success', () => {
    const result = syncCompletion(['рецепты', 'журнал'], true)
    expect(result.apply).toBe(false)
    expect(result.message).toContain('Серверная синхронизация завершена, но локально не сохранены')
    expect(result.message).toContain('рецепты, журнал')
    expect(result.message).not.toContain(success)
    expect(result.message).not.toContain('✅')
  })

  it('reports ordinary success when the config was saved', () => {
    const result = syncCompletion([], true)
    expect(result.apply).toBe(true)
    expect(result.message).toBe(success)
    expect(result.message).not.toContain(configWarning)
  })

  it('keeps success but warns when local config persistence failed', () => {
    const result = syncCompletion([], false)
    expect(result.apply).toBe(true)
    expect(result.message).toContain(success)
    expect(result.message).toContain(configWarning)
  })

  it('does not warn for an empty failed list', () => {
    const result = syncCompletion([], true)
    expect(result.message).not.toContain('⚠️')
    expect(result.message).not.toContain('локально не сохранены')
  })
})

describe('syncFailureMessage', () => {
  const cases: { label: string; code?: string; message: string; pattern: RegExp }[] = [
    {
      label: 'legacy client upgrade',
      code: 'P0001',
      message: 'SYNC_CLIENT_UPGRADE_REQUIRED: reload BrewMate before syncing',
      pattern: /обнов/i,
    },
    { label: 'CAS conflict', code: 'P0001', message: 'SYNC_CAS_CONFLICT: the version changed', pattern: /другом устройстве|повтор/i },
    { label: 'missing token', code: 'P0001', message: 'SYNC_CAS_TOKEN_REQUIRED: update BrewMate', pattern: /обнов|верси/i },
    { label: 'invalid token', code: 'P0001', message: 'SYNC_CAS_TOKEN_INVALID: invalid', pattern: /верси|обнов/i },
    { label: 'wrong method', code: 'P0001', message: 'SYNC_CAS_METHOD_REQUIRED: use PATCH', pattern: /обнов|верси/i },
    { label: 'headers invalid', code: 'P0001', message: 'SYNC_CAS_HEADERS_INVALID: invalid', pattern: /запрос|повтор/i },
    { label: 'permission denied', code: '42501', message: 'permission denied for table sync', pattern: /права|прав/i },
    { label: 'unknown error', code: 'XX000', message: 'internal error', pattern: /синхрониз/i },
  ]

  for (const item of cases) {
    it('returns a Russian message for ' + item.label, () => {
      const text = syncFailureMessage({ code: item.code, message: item.message })
      expect(text).toMatch(item.pattern)
      expect(text).not.toContain('SYNC_')
      expect(text).not.toContain('permission denied')
      expect(text).not.toContain('table sync')
    })
  }
})
