import { describe, expect, it } from 'vitest'
import { syncConfigSaveWarning } from './uiMessages'

describe('syncConfigSaveWarning', () => {
  it('does not show a warning when the config was persisted', () => {
    expect(syncConfigSaveWarning(true)).toBe('')
  })

  it('warns when server sync succeeded but local config persistence failed', () => {
    expect(syncConfigSaveWarning(false)).toContain('Настройки подключения на устройстве не сохранились')
  })
})
