import { describe, expect, it } from 'vitest'
import { PROMPT_WATER, buildPackagePrompt } from './prompt'

describe('water context in package prompt', () => {
  it('describes legacy selections as TDS ranges rather than soft or hard water', () => {
    expect(PROMPT_WATER.soft).toContain('TDS')
    expect(PROMPT_WATER.balanced).toContain('TDS')
    expect(PROMPT_WATER.hard).toContain('TDS')
    expect(PROMPT_WATER.soft.toLowerCase()).not.toContain('мягкая')
    expect(PROMPT_WATER.hard.toLowerCase()).not.toContain('жёсткая')
    expect(PROMPT_WATER.balanced).not.toContain('SCA')
  })

  it('does not ask the model to infer hardness, alkalinity or recipe changes from TDS', () => {
    const prompt = buildPackagePrompt('V60', { water: 'hard' })

    expect(prompt).toContain('GH')
    expect(prompt).toContain('KH')
    expect(prompt).toContain('TDS')
    expect(prompt).toContain('не определяет')
    expect(prompt).not.toContain('учти это в температуре и экстракции')
  })
})
