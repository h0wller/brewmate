
describe('marker-dependent collections (#131)', () => {
  it('preserves all four filtered collections on marker write failure and applies on retry', () => {
    const keys = ['brewmate.cupping.v1', 'brewmate.beans.v1', 'brewmate.grindchecks.v1', DIAL_IN_PROFILES_KEY]
    const markerKey = 'brewmate.deleted.v1'
    globalThis.localStorage = fakeStorage(markerKey)
    // applyLocalData receives already merged/filtered data; the raw stored
    // collections contain the corresponding prior rows. Test only write gating.
    for (const [i, key] of keys.entries()) store[key] = JSON.stringify([{ id: 'qa131-' + i, updatedAt: 10, savedAt: 10 }])
    store[markerKey] = '{"old":5}'
    const before = Object.fromEntries(keys.map(key => [key, store[key]]))
    const incoming = { ...emptyData(), deleted: Object.fromEntries(keys.map((_, i) => ['qa131-' + i, 20])) }
    const failed = applyLocalData(incoming)
    expect(failed).toContain('метки удалений')
    expect(store[markerKey]).toBe('{"old":5}')
    expect(Object.fromEntries(keys.map(key => [key, store[key]]))).toEqual(before)
    expect(failed).toEqual(expect.arrayContaining(['каппинги', 'зерно', 'замеры помола', 'dial-in профили']))
    globalThis.localStorage = fakeStorage()
    expect(applyLocalData(incoming)).toEqual([])
    for (const key of keys) expect(JSON.parse(store[key])).toEqual([])
    expect(JSON.parse(store[markerKey])).toEqual({ old: 5, ...incoming.deleted })
  })
})
