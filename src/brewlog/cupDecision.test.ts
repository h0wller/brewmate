import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { DECISION_CLEARED_VALUE, decisionKey, isLinkedGrindTrial, makeTrial, linkSource, readDecision, saveDecision, switchTrialField, trialSource, unfinishedTrials, proposeTasteTrial } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'

const cup: BrewLog = {
  id: 'one', createdAt: 123, startedAt: 123, durationS: 90, title: 'Стартовый V60 · 15 г',
  doseG: 15, waterG: 250, tempC: 94, method: 'v60', steps: [{ duration: 90, pourTo: 250 }],
}
const plan = repeatPlanFromLog(cup)!
const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  })
})
afterEach(() => { vi.unstubAllGlobals() })

it('keeps decisions local and refuses stale and unknown choices', () => {
  expect(saveDecision(cup, null, 'Доработать')).toBe(true)
  expect(saveDecision(cup, null, 'Повторить')).toBe(false)
  expect(readDecision({ ...cup, createdAt: 456 })).toBeNull()
  expect(saveDecision(cup, 'Доработать', null)).toBe(true)
  expect(readDecision(cup)).toBeNull()
  expect(data.get(decisionKey(cup))).toBe(DECISION_CLEARED_VALUE)
  saveDecision(cup, null, 'Не повторять')
  const [key] = data.keys()
  data.set(key, 'future')
  expect(readDecision(cup)).toBeUndefined()
  expect(saveDecision(cup, null, 'Повторить')).toBe(false)
  expect(data.get(key)).toBe('future')
})

it('clearing is a single write: a failed write keeps the original decision', () => {
  expect(saveDecision(cup, null, 'Повторить')).toBe(true)
  const key = decisionKey(cup)
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: () => { throw new Error('quota') },
    removeItem: (k: string) => data.delete(k),
  })
  expect(saveDecision(cup, 'Повторить', null)).toBe(false)
  expect(data.get(key)).toBe('Повторить')
  expect(readDecision(cup)).toBe('Повторить')
})

it('rejects blocked and silently ignored writes', () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  expect(saveDecision(cup, null, 'Повторить')).toBe(false)
  expect(linkSource('recipe', cup)).toBe(false)
  vi.stubGlobal('localStorage', undefined)
  expect(readDecision(cup)).toBeUndefined()
  expect(linkSource('recipe', cup)).toBe(false)
})

it.each([0, -1, 15, Infinity, NaN])('refuses unusable dose %s', dose => {
  expect(makeTrial(plan, dose, 'new', 300, 'doseG')).toBeUndefined()
})

it('compares by local source identity and never infers taste or measurements', () => {
  expect(makeTrial(plan, 16, 'new', 300, 'doseG')).toEqual({
    ...plan, id: 'new', title: 'Проба · Стартовый V60', doseG: 16, createdAt: 300,
  })
  const second = { ...cup, id: 'two', recipeId: 'new' }
  const unlink = linkSource('new', cup)
  expect(unlink).toBeTypeOf('function')
  expect(linkSource('new', second)).toBe(false)
  expect(trialSource(second, [second, cup])).toBe(cup)
  expect(trialSource(second, [second, cup, cup])).toBeUndefined()
  expect(trialSource(second, [second, { ...cup, createdAt: 777 }])).toBeUndefined()
  if (unlink) unlink()
  expect(trialSource(second, [second, cup])).toBeUndefined()
})

it('resumes only the original unfinished dose trial, never a completed or edited plan', () => {
  const trial = makeTrial(plan, 16, 'new', 300, 'doseG')!
  expect(unfinishedTrials(cup, [trial], [cup])).toEqual([])
  linkSource(trial.id, cup)
  expect(unfinishedTrials(cup, [trial], [cup])).toEqual([trial])
  expect(unfinishedTrials({ ...cup, createdAt: 999 }, [trial], [cup])).toEqual([])
  expect(unfinishedTrials(cup, [trial, trial], [cup])).toEqual([])
  expect(unfinishedTrials(cup, [{ ...trial, waterG: 300 }], [cup])).toEqual([])
  expect(unfinishedTrials(cup, [trial], [cup, { ...cup, id: 'second', recipeId: trial.id }])).toEqual([])
})

it.each([0, -1, 94, 100.1, Infinity, NaN])('rejects invalid or unchanged temperature %s', value => {
  expect(makeTrial(plan, value, 'new', 300, 'tempC')).toBeUndefined()
})

it('resumes only a temperature change on V60', () => {
  expect(makeTrial({ ...plan, method: 'french' }, 95, 'new', 300, 'tempC')).toBeUndefined()
  const trial = makeTrial(plan, 100, 'new', 300, 'tempC')!
  expect(trial).toEqual({ ...plan, id: 'new', createdAt: 300, title: 'Проба · Стартовый V60', tempC: 100 })
  linkSource(trial.id, cup)
  expect(unfinishedTrials(cup, [trial], [cup])).toEqual([trial])
  expect(unfinishedTrials(cup, [{ ...trial, doseG: 16 }], [cup])).toEqual([])
})

it('links a saved repeat for comparison without treating an edited repeat as a trial', () => {
  const recipe = { ...plan, id: 'repeat', createdAt: 555, tempC: 95 }
  const next = { ...cup, id: 'next', recipeId: recipe.id }
  const unlink = linkSource(recipe.id, cup, 'repeat')
  expect(unfinishedTrials(cup, [recipe], [cup])).toEqual([])
  expect(trialSource(next, [cup, next])).toBe(cup)
  expect(trialSource(next, [{ ...cup, createdAt: 777 }, next])).toBeUndefined()
  if (unlink) unlink()
  expect(trialSource(next, [cup, next])).toBeUndefined()
})

const grinder = { id: 'comandante-c40', label: 'Профиль A', profileId: '01234567-1234-4321-8123-456789abcdef' }
const ground = { ...cup, beanId: 'lot', grind: { grinder, setting: '24 клика' } }
const groundPlan = repeatPlanFromLog(ground)!

it('changes only a saved setting and rejects mixed or completed trials on resume', () => {
  const trial = makeTrial(groundPlan, ' 25 кликов ', 'new', 300, 'grind', grinder)!
  expect(trial).toEqual({ ...groundPlan, id: 'new', createdAt: 300, title: 'Проба · Стартовый V60', grindTrial: true,
    grind: { ...groundPlan.grind, setting: '25 кликов' } })
  expect(groundPlan.grind?.setting).toBe('24 клика')
  linkSource(trial.id, ground)
  expect(unfinishedTrials(ground, [trial], [ground], grinder)).toEqual([trial])
  expect(unfinishedTrials(ground, [trial], [ground], { id: 'timemore-c3', label: grinder.label })).toEqual([])
  expect(unfinishedTrials(ground, [trial], [ground, { ...cup, recipeId: trial.id }], grinder)).toEqual([])
  for (const patch of [{ doseG: 17 }, { tempC: 95 }, { grind: { ...trial.grind, size: 'fine' as const } },
    { grind: { ...trial.grind, grinder: { id: 'timemore-c3' } } }]) {
    expect(unfinishedTrials(ground, [{ ...trial, ...patch }], [ground], grinder)).toEqual([])
  }
})

it('keeps new and legacy grind trials guarded if the source is missing, without blocking ordinary repeats', () => {
  const trial = makeTrial(groundPlan, '25 кликов', 'guarded', 300, 'grind', grinder)!
  expect(isLinkedGrindTrial(trial, [])).toBe(true)
  const { grindTrial, ...legacy } = trial
  expect(grindTrial).toBe(true)
  linkSource(legacy.id, ground)
  expect(isLinkedGrindTrial(legacy, [])).toBe(true)
  const dose = makeTrial(groundPlan, 16, 'dose', 300, 'doseG')!
  linkSource(dose.id, ground)
  expect(isLinkedGrindTrial(dose, [ground])).toBe(false)
  const repeat = { ...trial, grindTrial: undefined, id: 'repeat' }
  linkSource(repeat.id, ground, 'repeat')
  expect(isLinkedGrindTrial(repeat, [])).toBe(false)
})

it('requires a distinct setting, V60 and matching known grinder IDs', () => {
  for (const value of [' ', '24 КЛИКА', '24   клика', '1'.repeat(201), 25]) {
    expect(makeTrial(groundPlan, value, 'new', 1, 'grind', grinder)).toBeUndefined()
  }
  for (const current of [undefined, { id: 'timemore-c3', label: grinder.label }]) {
    expect(makeTrial(groundPlan, '25', 'new', 1, 'grind', current)).toBeUndefined()
  }
  for (const id of ['custom', 'unregistered']) {
    const grind = { grinder: { id }, setting: '24' }
    expect(makeTrial({ ...plan, grind }, '25', 'new', 1, 'grind', { id })).toBeUndefined()
  }
  for (const invalid of [plan, { ...groundPlan, method: 'french' }, { ...plan, grind: { grinder } }]) {
    expect(makeTrial(invalid, '25', 'new', 1, 'grind', grinder)).toBeUndefined()
  }
})

it('does not create or resume a grind trial on another profile of the same model', () => {
  const trial = makeTrial(groundPlan, '25 кликов', 'new', 300, 'grind', grinder)!
  linkSource(trial.id, ground)
  for (const label of ['Профиль B', 'Comandante C40', undefined]) {
    const current = { id: grinder.id, label }
    expect(makeTrial(groundPlan, '25 кликов', 'other', 301, 'grind', current)).toBeUndefined()
    expect(unfinishedTrials(ground, [trial], [ground], current)).toEqual([])
    if (label !== 'Профиль B') {
      const unknown = { ...groundPlan, grind: { ...ground.grind, grinder: current } }
      expect(makeTrial(unknown, '25 кликов', 'other', 301, 'grind', current)).toBeUndefined()
    }
  }
  expect(unfinishedTrials(ground, [trial], [ground], { ...grinder })).toEqual([trial])
})

it('rejects reused profile names and historical labels without a profile identity only for grind trials', () => {
  const other = { ...grinder, profileId: '01234567-1234-4321-8123-456789abcdee' }
  const trial = makeTrial(groundPlan, '25', 'new', 300, 'grind', grinder)!
  linkSource(trial.id, ground)
  expect(makeTrial(groundPlan, '25', 'new', 300, 'grind', other)).toBeUndefined()
  expect(unfinishedTrials(ground, [trial], [ground], other)).toEqual([])
  const legacy = repeatPlanFromLog({ ...ground, grind: { ...ground.grind, grinder: { id: grinder.id, label: grinder.label } } })!
  expect(legacy.grind?.setting).toBe('24 клика')
  expect(makeTrial(legacy, '25', 'new', 300, 'grind', grinder)).toBeUndefined()
  expect(makeTrial(legacy, 17, 'new', 300, 'doseG', grinder)).toBeDefined()
})

it('creates and resumes a water trial without changing the rest of the plan', () => {
  const original = { ...cup, waterSnapshot: { name: 'Фильтр', gh: 0 } }
  const picked = { name: 'Смесь', gh: 0, id: 'profile', source: 'Приватная заметка' }
  const snapshot = { name: 'Смесь', gh: 0 }
  expect(makeTrial(plan, original.waterSnapshot, 'same', 300, 'waterPlan', undefined, original.waterSnapshot)).toBeUndefined()
  const trial = makeTrial(plan, picked, 'water', 300, 'waterPlan', undefined, original.waterSnapshot)!
  expect(trial).toEqual({ ...plan, title: 'Проба · Стартовый V60', id: 'water', createdAt: 300, waterPlan: snapshot, waterTrialTarget: snapshot })
  linkSource(trial.id, original)
  expect(unfinishedTrials(original, [trial], [original])).toEqual([trial])
  expect(unfinishedTrials(original, [{ ...trial, waterG: 260 }], [original])).toEqual([])
  expect(unfinishedTrials(original, [{ ...trial, waterPlan: { name: 'Другая вода' } }], [original])).toEqual([])
})

const immersion: BrewLog = {
  ...cup, method: 'hario-switch', title: 'Switch', tempC: 92, grind: { size: 'medium' },
  waterPlan: { name: 'Фильтр', gh: 0 },
  steps: [
    { duration: 30, pourTo: 50, valve: 'closed' },
    { duration: 90, pourTo: 250, valve: 'closed' },
    { duration: 60, pourTo: 250, valve: 'open', note: 'Дать стечь' },
  ],
}
const original = repeatPlanFromLog(immersion)!

it('scales a Switch dose at the original ratio, retaining the 2:00 valve opening and the source', () => {
  const before = structuredClone(immersion)
  const trial = makeTrial(original, 23, 'large', 1, 'doseG')!
  expect(trial).toMatchObject({
    doseG: 23, waterG: 383, tempC: 92, grind: { size: 'medium' }, waterPlan: immersion.waterPlan,
    steps: immersion.steps.map((step, i) => ({ ...step, pourTo: i ? 383 : 77 })),
  })
  expect(switchTrialField(original, repeatPlanFromLog(trial)!)).toBe('doseG')
  expect(immersion).toEqual(before)
  expect(original).toEqual(repeatPlanFromLog(before))
  expect(makeTrial(original, 0.001, 'tiny', 1, 'doseG')).toBeUndefined()
})

it('changes Switch ratio by water only and excludes a second plan change on resume or comparison', () => {
  const ratio = makeTrial(original, 300, 'ratio', 1, 'waterG')!
  expect(ratio).toMatchObject({ doseG: 15, waterG: 300, tempC: 92 })
  expect(ratio.steps.map(step => step.pourTo)).toEqual([60,300,300])
  expect(switchTrialField(original, repeatPlanFromLog(ratio)!)).toBe('waterG')
  expect(makeTrial(plan, 300, 'v60', 1, 'waterG')).toBeUndefined()
  const scaled = makeTrial(original, 23, 'scaled', 1, 'doseG')!
  linkSource(ratio.id, immersion)
  linkSource(scaled.id, immersion)
  expect(unfinishedTrials(immersion, [ratio, scaled], [immersion])).toEqual([ratio, scaled])
  for (const patch of [
    { waterG: 390 }, { tempC: 95 }, { grind: { size: 'fine' as const } },
    { waterPlan: { name: 'Одна' } }, { beanId: 'other' },
    ...[{ valve: 'closed' as const }, { duration: 80 }, { note: 'Другая инструкция' }]
      .map(change => ({ steps: scaled.steps.map((step,i) => i === 2 ? { ...step, ...change } : step) })),
  ]) {
    const edited = { ...scaled, ...patch }
    expect(switchTrialField(original, repeatPlanFromLog(edited)!)).toBeUndefined()
    expect(unfinishedTrials(immersion, [edited], [immersion])).toEqual([])
  }
})

it('records a typed Switch setting without inventing a grinder or bypassing a saved profile', () => {
  const trial = makeTrial(original, ' 3.2 ', 'setting', 2, 'grind', grinder)!
  expect(trial.grind).toEqual({ size: 'medium', setting: '3.2' })
  expect(switchTrialField(original, repeatPlanFromLog(trial)!)).toBe('grind')
  expect(isLinkedGrindTrial(trial, [immersion])).toBe(false)
  const profiled = { ...original, grind: { size: 'medium' as const, grinder, setting: '3.2' } }
  expect(makeTrial(profiled, '3,2', 'same', 2, 'grind', grinder)).toBeUndefined()
  expect(makeTrial(profiled, '4', 'different', 2, 'grind', { ...grinder, profileId: undefined })).toBeUndefined()
  const guarded = makeTrial(profiled, '4', 'guarded', 2, 'grind', grinder)!
  expect(isLinkedGrindTrial(guarded, [])).toBe(true)
  expect(switchTrialField(profiled, repeatPlanFromLog(guarded)!)).toBe('grind')
})

it('turns a clear strength request into one feasible trial without touching other fields', () => {
  const v60 = proposeTasteTrial(plan, { liked: ['flavor'], improve: 'too-strong' })
  expect(v60).toMatchObject({ kind: 'trial', field: 'doseG', value: 14.3 })
  if (v60.kind === 'trial') {
    expect(v60.next).toContain('14.3')
    expect(v60.unchanged).toContain('вода 250 г')
    expect(v60.unchanged).toContain('помол')
    expect(v60.capacity).toBeUndefined()
  }

  const switchPlan = repeatPlanFromLog({
    ...cup, id: 'switch', method: 'hario-switch', doseG: 15, waterG: 250,
    steps: [{ duration: 120, pourTo: 250, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' }],
  })!
  const stronger = proposeTasteTrial(switchPlan, { liked: [], improve: 'too-weak' })
  expect(stronger).toMatchObject({ kind: 'trial', field: 'waterG', value: 238 })
  if (stronger.kind === 'trial') expect(stronger.unchanged).toContain('доза 15 г')
})

it('asks about acidity and avoids inventing a bitter fix', () => {
  const sour = proposeTasteTrial(plan, { liked: [], improve: 'sour' })
  expect(sour).toMatchObject({ kind: 'question' })
  expect(JSON.stringify(sour)).not.toMatch(/\d+\s*(°C|г|клик)/)
  expect(proposeTasteTrial(plan, { liked: [], improve: 'sour', clarify: 'soft' })).toMatchObject({ kind: 'none' })
  expect(proposeTasteTrial(plan, { liked: [], improve: 'bitter' })).toMatchObject({ kind: 'none' })
  expect(proposeTasteTrial(plan, { liked: [], improve: 'bitter', clarify: 'harsh' })).toMatchObject({ kind: 'none' })
})

it('never offers a prohibited Switch temperature change', () => {
  const switchPlan = repeatPlanFromLog({
    ...cup, id: 'switch', method: 'hario-switch', doseG: 15, waterG: 250,
    steps: [{ duration: 120, pourTo: 250, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' }],
  })!
  expect(proposeTasteTrial(switchPlan, { liked: [], improve: 'sour', clarify: 'sharp' })).toMatchObject({ kind: 'none' })
})

it('blocks 383 → 402 g when the actual maximum closed pour is unknown', () => {
  const fullImmersion = repeatPlanFromLog({
    ...cup, id: 'switch-383', method: 'hario-switch', doseG: 23, waterG: 383,
    steps: [{ duration: 120, pourTo: 383, valve: 'closed' }, { duration: 60, pourTo: 383, valve: 'open' }],
  })!
  const proposal = proposeTasteTrial(fullImmersion, { liked: [], improve: 'too-strong' })
  expect(proposal).toMatchObject({ kind: 'none', title: 'Не предлагаю увеличивать залив' })
  if (proposal.kind === 'none') expect(proposal.reason).toContain('383 → 402 г')
})

it('allows a larger total when the plan shows no increase in the largest closed pour', () => {
  const open = repeatPlanFromLog({
    ...cup, id: 'switch-open', method: 'hario-switch', doseG: 15, waterG: 250,
    steps: [{ duration: 60, pourTo: 250, valve: 'open' }],
  })!
  expect(proposeTasteTrial(open, { liked: [], improve: 'too-strong' }))
    .toMatchObject({ kind: 'trial', field: 'waterG', value: 263 })
})

it('does not offer a larger closed pour when the plan cannot prove its capacity', () => {
  const unknown = repeatPlanFromLog({
    ...cup, id: 'switch-unknown', method: 'hario-switch', doseG: 15, waterG: 250,
    steps: [{ duration: 120, pourTo: 250 }, { duration: 60, pourTo: 250 }],
  })!
  expect(proposeTasteTrial(unknown, { liked: [], improve: 'too-strong' })).toMatchObject({
    kind: 'none', title: 'Не предлагаю увеличивать залив',
  })
})

it('offers a single manually chosen coarser setting for dry astringency, not a diagnosis', () => {
  const grinder = { id: 'timemore-c3-esp', label: 'Timemore C3 ESP Pro', profileId: '01234567-1234-4321-8123-456789abcdef' }
  const original = repeatPlanFromLog({
    ...cup, method: 'hario-switch', doseG: 12, waterG: 200, tempC: 92,
    grind: { grinder, setting: '48 кликов', size: 'medium' },
    steps: [{ duration: 150, pourTo: 200, valve: 'closed' }, { duration: 30, pourTo: 200, valve: 'open' }],
  })!
  const proposal = proposeTasteTrial(original, { liked: ['sweetness', 'fruit'], improve: 'astringent' }, grinder)
  expect(proposal).toMatchObject({ kind: 'manual-grind', field: 'grind', was: '48 кликов' })
  expect(proposal).not.toHaveProperty('value')
  expect(proposal).toMatchObject({ compare: expect.stringMatching(/вяжет.*сладость.*фрукт/i) })
  const next = makeTrial(original, '50 кликов', 'trial', 200, 'grind', grinder)!
  expect(next).toMatchObject({ doseG: 12, waterG: 200, tempC: 92, steps: original.steps, grind: { ...original.grind, setting: '50 кликов' } })
  expect(switchTrialField(original, repeatPlanFromLog(next)!)).toBe('grind')
  expect(proposeTasteTrial(original, { liked: [], improve: 'astringent' }, { ...grinder, profileId: undefined })).toMatchObject({ kind: 'none', needsGrinder: true })
})

it('allows a hand-entered Switch setting, but never invents comparable V60 clicks', () => {
  const grind = { setting: '48 кликов' }
  const manual = { ...plan, method: 'hario-switch' as const, grind }
  expect(proposeTasteTrial(manual, { liked: [], improve: 'astringent' })).toMatchObject({ kind: 'manual-grind', was: '48 кликов' })
  expect(proposeTasteTrial({ ...plan, grind }, { liked: [], improve: 'astringent' })).toMatchObject({ kind: 'none', needsGrinder: true })
  expect(proposeTasteTrial({ ...manual, grind: undefined }, { liked: [], improve: 'astringent' })).toMatchObject({ kind: 'none', needsGrinder: true })
})

it('does not equate low sweetness with strength or dry astringency with bitter taste', () => {
  expect(proposeTasteTrial(plan, { liked: [], improve: 'low-sweetness' })).toMatchObject({
    kind: 'none', title: 'Проверить сладость при остывании',
  })
  const bitter = proposeTasteTrial(plan, { liked: [], improve: 'bitter' })
  expect(bitter).toMatchObject({ kind: 'none', title: 'Числовой совет по горечи не даю' })
})

it('offers a conditional single grind experiment without treating taste or total time as a measurement', () => {
  for (const method of ['v60', 'hario-switch']) {
    for (const [improve, direction] of [['sour', 'мельче'], ['bitter', 'крупнее']] as const) {
      const result = proposeTasteTrial({ ...plan, method }, { liked: [], improve, clarify: improve === 'sour' ? 'sharp' : undefined })
      expect(result.kind).toBe('none')
      if (result.kind !== 'none') throw new Error('No automatic trial from taste alone')
      expect(result.reason).toContain(direction)
      expect(result.reason).toMatch(improve === 'sour' ? /быстр/ : /медлен/)
      expect(result.reason).not.toMatch(/\d|клик|делени/)
      if (method === 'hario-switch') expect(result.reason).toMatch(/открытия клапана.*выдержк/)
    }
  }
  expect(proposeTasteTrial(plan, { liked: [], improve: 'sour', clarify: 'soft' })).not.toHaveProperty('reason', expect.stringContaining('мельче'))
})
