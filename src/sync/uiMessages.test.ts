import { describe, expect, it } from 'vitest'
import { syncConfigSaveWarning, syncFailureMessage } from './uiMessages'

describe('syncConfigSaveWarning', () => {
  it('does not show a warning when the config was persisted', () => {
    expect(syncConfigSaveWarning(true)).toBe('')
  })

  it('warns when server sync succeeded but local config persistence failed', () => {
    expect(syncConfigSaveWarning(false)).toContain('Настройки подключения на устройстве не сохранились')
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
