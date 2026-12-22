import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeStorageError } from './storageError'
import { readConfirmedSection } from './useConfirmedSection'
import { CKEY, loadSessions, saveSessions, assertCuppingWritable } from './storage'
import { assertGrindChecksWritable, GRIND_CHECKS_KEY, saveChecks } from './grind/store'
import { assertPhotoProfilesWritable, PHOTO_GRIND_PROFILES_KEY, savePhotoProfiles } from './grind/store'
import { GRINDER_KEY, loadProfile, saveProfile } from './grinders/profile'
import type { CuppingSession, GrinderProfile } from './types'
import type { GrindCheck, PhotoGrindProfile } from './grind/store'

afterEach(() => vi.unstubAllGlobals())

const session = (id: string): CuppingSession => ({
  id, title: 'Test', form: 'sca', createdAt: 1, lots: [],
})

const profile = (): GrinderProfile => ({ calibration: {} })

const grindCheck = (id: string): GrindCheck => ({
  id, at: 1, setting: 20, size: 'medium', d10: 400, d50: 600, d90: 900, n: 300,
})

const photoProfile = (grinderId: string): PhotoGrindProfile => ({
  grinderId, size: 'medium', setting: 18, measuredSetting: 20, d50: 620, updatedAt: 100, checkId: 'c1',
})

function memStorage(initial: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial))
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  })
  return store
}

describe('защита каппингов от перезаписи повреждённых данных', () => {
  it('saveSessions сохраняет повреждённые байты при невалидном JSON', () => {
    const store = memStorage({ [CKEY]: '{protected-synthetic-json' })
    const errors: string[] = []
    const off = subscribeStorageError(e => errors.push(e.key))
    expect(saveSessions([session('a')])).toBe(false)
    off()
    expect(store.get(CKEY)).toBe('{protected-synthetic-json')
    expect(errors).toEqual([CKEY])
  })

  it('saveSessions сохраняет повреждённые байты при невалидной структуре', () => {
    const store = memStorage({ [CKEY]: '{"not":"array"}' })
    expect(saveSessions([session('a')])).toBe(false)
    expect(store.get(CKEY)).toBe('{"not":"array"}')
  })

  it('saveSessions сохраняет повреждённые байты при элементах без id', () => {
    const store = memStorage({ [CKEY]: '[{"name":"no-id"}]' })
    expect(saveSessions([session('a')])).toBe(false)
    expect(store.get(CKEY)).toBe('[{"name":"no-id"}]')
  })

  it('saveSessions работает при валидных данных', () => {
    const store = memStorage({ [CKEY]: JSON.stringify([session('old')]) })
    expect(saveSessions([session('new')])).toBe(true)
    expect(JSON.parse(store.get(CKEY)!)).toHaveLength(1)
  })

  it('saveSessions работает при пустом хранилище', () => {
    const store = memStorage({})
    expect(saveSessions([session('a')])).toBe(true)
    expect(store.has(CKEY)).toBe(true)
  })

  it('loadSessions не падает на повреждённых данных', () => {
    memStorage({ [CKEY]: '{bad json' })
    expect(loadSessions()).toEqual([])
  })
})

describe('защита профиля кофемолки от перезаписи повреждённых данных', () => {
  it('saveProfile сохраняет повреждённые байты при невалидном JSON', () => {
    const store = memStorage({ [GRINDER_KEY]: '{protected-synthetic-json' })
    const errors: string[] = []
    const off = subscribeStorageError(e => errors.push(e.key))
    expect(saveProfile(profile())).toBe(false)
    off()
    expect(store.get(GRINDER_KEY)).toBe('{protected-synthetic-json')
    expect(errors).toEqual([GRINDER_KEY])
  })

  it('saveProfile сохраняет повреждённые байты при невалидной структуре (массив)', () => {
    const store = memStorage({ [GRINDER_KEY]: '[1,2,3]' })
    expect(saveProfile(profile())).toBe(false)
    expect(store.get(GRINDER_KEY)).toBe('[1,2,3]')
  })

  it('saveProfile работает при валидных данных', () => {
    const store = memStorage({ [GRINDER_KEY]: JSON.stringify({ calibration: {} }) })
    expect(saveProfile(profile())).toBe(true)
    expect(store.has(GRINDER_KEY)).toBe(true)
  })

  it('saveProfile работает при пустом хранилище', () => {
    const store = memStorage({})
    expect(saveProfile(profile())).toBe(true)
    expect(store.has(GRINDER_KEY)).toBe(true)
  })

  it('saveProfile работает при null в хранилище', () => {
    memStorage({ [GRINDER_KEY]: 'null' })
    expect(saveProfile(profile())).toBe(true)
  })

  it('loadProfile не падает на повреждённых данных', () => {
    memStorage({ [GRINDER_KEY]: '{bad json' })
    expect(loadProfile()).toEqual({ calibration: {} })
  })
})

describe('защита замеров помола от повреждённых записей внутри валидного массива', () => {
  it('saveChecks отказывает при записи без id внутри массива', () => {
    const store = memStorage({ [GRIND_CHECKS_KEY]: JSON.stringify([grindCheck('a'), { broken: 'record' }]) })
    expect(saveChecks([grindCheck('x')])).toBe(false)
    expect(store.get(GRIND_CHECKS_KEY)).toBe(JSON.stringify([grindCheck('a'), { broken: 'record' }]))
  })

  it('saveChecks отказывает при null внутри массива', () => {
    const store = memStorage({ [GRIND_CHECKS_KEY]: JSON.stringify([grindCheck('a'), null]) })
    expect(saveChecks([grindCheck('x')])).toBe(false)
    expect(store.get(GRIND_CHECKS_KEY)).toBe(JSON.stringify([grindCheck('a'), null]))
  })

  it('saveChecks работает при всех валидных записях', () => {
    memStorage({ [GRIND_CHECKS_KEY]: JSON.stringify([grindCheck('a'), grindCheck('b')]) })
    expect(saveChecks([grindCheck('x')])).toBe(true)
  })

  it('assertGrindChecksWritable не падает при валидных данных', () => {
    memStorage({ [GRIND_CHECKS_KEY]: JSON.stringify([grindCheck('a')]) })
    expect(() => assertGrindChecksWritable()).not.toThrow()
  })

  it('assertGrindChecksWritable падает при повреждённых записях', () => {
    memStorage({ [GRIND_CHECKS_KEY]: JSON.stringify([{ broken: true }]) })
    expect(() => assertGrindChecksWritable()).toThrow()
  })
})

describe('защита фото-профилей от повреждённых записей внутри валидного массива', () => {
  it('savePhotoProfiles отказывает при записи без grinderId внутри массива', () => {
    const store = memStorage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photoProfile('g1'), { broken: true }]) })
    expect(savePhotoProfiles([photoProfile('g2')])).toBe(false)
    expect(store.get(PHOTO_GRIND_PROFILES_KEY)).toBe(JSON.stringify([photoProfile('g1'), { broken: true }]))
  })

  it('savePhotoProfiles отказывает при примитиве внутри массива', () => {
    const store = memStorage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photoProfile('g1'), 42]) })
    expect(savePhotoProfiles([photoProfile('g2')])).toBe(false)
    expect(store.get(PHOTO_GRIND_PROFILES_KEY)).toBe(JSON.stringify([photoProfile('g1'), 42]))
  })

  it('savePhotoProfiles работает при всех валидных записях', () => {
    memStorage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photoProfile('g1')]) })
    expect(savePhotoProfiles([photoProfile('g2')])).toBe(true)
  })

  it('assertPhotoProfilesWritable не падает при валидных данных', () => {
    memStorage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photoProfile('g1')]) })
    expect(() => assertPhotoProfilesWritable()).not.toThrow()
  })
})

describe('последовательные сохранения без перезагрузки', () => {
  it('два последовательных saveSessions работают (baseline обновляется)', () => {
    const store = memStorage({})
    expect(saveSessions([session('a')])).toBe(true)
    const firstRaw = store.get(CKEY)
    expect(firstRaw).toBeTruthy()
    expect(saveSessions([session('a'), session('b')])).toBe(true)
    const secondRaw = store.get(CKEY)
    expect(secondRaw).toBeTruthy()
    expect(secondRaw).not.toBe(firstRaw)
    expect(JSON.parse(secondRaw!)).toHaveLength(2)
  })

  it('два последовательных saveChecks работают', () => {
    const store = memStorage({})
    expect(saveChecks([grindCheck('a')])).toBe(true)
    expect(saveChecks([grindCheck('a'), grindCheck('b')])).toBe(true)
    expect(JSON.parse(store.get(GRIND_CHECKS_KEY)!)).toHaveLength(2)
  })

  it('два последовательных saveProfile работают', () => {
    const store = memStorage({})
    expect(saveProfile(profile())).toBe(true)
    expect(saveProfile({ ...profile(), redClix: true })).toBe(true)
    expect(JSON.parse(store.get(GRINDER_KEY)!).redClix).toBe(true)
  })
})

describe('журнал: существующий recovery не ухудшен', () => {
  it('readProtectedJournal сохраняет повреждённые байты журнала', async () => {
    const { readProtectedJournal } = await import('./storage')
    memStorage({ 'brewmate.logs.v1': '{corrupted-journal' })
    expect(readProtectedJournal()).toBe('{corrupted-journal')
  })

  it('assertLocalJournalWritable падает при повреждённом журнале', async () => {
    const { assertLocalJournalWritable } = await import('./storage')
    memStorage({ 'brewmate.logs.v1': '{corrupted-journal' })
    expect(() => assertLocalJournalWritable()).toThrow()
  })

  it('saveLogs отказывает при повреждённом журнале', async () => {
    const { saveLogs } = await import('./storage')
    const store = memStorage({ 'brewmate.logs.v1': '{corrupted-journal' })
    expect(saveLogs([])).toBe(false)
    expect(store.get('brewmate.logs.v1')).toBe('{corrupted-journal')
  })

  it('saveLogs работает при валидном журнале', async () => {
    const { saveLogs } = await import('./storage')
    memStorage({ 'brewmate.logs.v1': '[]' })
    expect(saveLogs([])).toBe(true)
  })
})

describe('read snapshot from the same observation', () => {
  it('initial read never writes and captures exact bytes', () => {
    const raw = JSON.stringify([session('a')]); const store = memStorage({[CKEY]:raw})
    const snap = readConfirmedSection(CKEY, loadSessions, assertCuppingWritable)
    expect(snap.raw).toBe(raw);expect(snap.value).toEqual([session('a')]);expect(store.get(CKEY)).toBe(raw)
  })
  it('refuses baseline when storage changes between raw and projection reads', () => {
    const store = memStorage({[CKEY]:JSON.stringify([session('a')])})
    const snap = readConfirmedSection(CKEY, () => {store.set(CKEY,JSON.stringify([session('b')]));return loadSessions()},assertCuppingWritable)
    expect(snap.raw).toBeUndefined();expect(snap.failure).toBeInstanceOf(Error)
    expect(JSON.parse(store.get(CKEY)!)).toEqual([session('b')])
  })
  it('valid JSON with malformed grind check fields is protected, even with id', () => {
    const raw = '[{"id":"present","d50":"damaged"}]';const store=memStorage({[GRIND_CHECKS_KEY]:raw})
    expect(saveChecks([grindCheck('x')])).toBe(false);expect(store.get(GRIND_CHECKS_KEY)).toBe(raw)
  })
  it('unreadable storage must not be interpreted as missing', () => {
    const setItem=vi.fn();vi.stubGlobal('localStorage',{getItem:()=>{throw new Error('inaccessible')},setItem})
    expect(saveSessions([session('x')])).toBe(false);expect(setItem).not.toHaveBeenCalled()
  })
})
