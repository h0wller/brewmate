
test('preserve beans on failed marker persistence during ordinary backup import (#131)', async ({ browser }) => {
  // Synthetic same-kind deletion history: isolate write failure rather than
  // the already reproduced cross-type collision. Source exports a real backup.
  const victim = { ...bean, id: 'qa131-target', name: 'QA deleted bean', createdAt: 10, updatedAt: 11 }
  const newer = { ...bean, id: 'qa131-newer', name: 'QA newer bean', createdAt: 30, updatedAt: 31 }
  const unrelated = { ...bean, id: 'qa131-independent', name: 'QA independent bean', createdAt: 40, updatedAt: 41 }
  const incomingMarkers = { [victim.id]: 20, [newer.id]: 25 }
  const existingMarkers = { 'qa131-existing-history': 7 }
  const source = await contextFor(browser, {
    [mapping.recipes]: JSON.stringify([recipe]),
    [mapping.deleted]: JSON.stringify(incomingMarkers),
  })
  const dest = await contextFor(browser, {
    [mapping.beans]: JSON.stringify([unrelated, newer, victim]),
    [mapping.deleted]: JSON.stringify(existingMarkers),
  })
  try {
    await settings(source.page)
    const sourceBefore = await raw(source.page)
    const file = await download(source.page, /Скачать копию$/)
    const payload = JSON.parse(file.bytes.toString('utf8'))
    expect(payload).toMatchObject({ app: 'brewmate', version: 1, recipes: [recipe], beans: [], deleted: incomingMarkers })
    await settings(dest.page)
    const before = await raw(dest.page)
    expect(JSON.parse(before[mapping.beans]!)).toEqual([unrelated, newer, victim])
    expect(JSON.parse(before[mapping.deleted]!)).toEqual(existingMarkers)
    // Install after application startup; fail only writes to the real marker key.
    // Native storage is used for every other write.
    await dest.page.evaluate(key => {
      const state = { attempted: [] as string[] }
      Object.defineProperty(window, '__qa131Fault', { value: state })
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (k: string, v: string) {
        if (this === localStorage && k === key) {
          state.attempted.push(v)
          throw new DOMException('QA injected marker write fault', 'QuotaExceededError')
        }
        return original.call(this, k, v)
      }
    }, mapping.deleted)
    await upload(dest.page, file)
    await expect(dest.page.getByText(/Импорт не применён в интерфейсе.*метки удалений/)).toBeVisible()
    await expect(dest.page.getByText(/Импортировано: рецептов/)).toHaveCount(0)
    const attempts = await dest.page.evaluate(() => (window as unknown as { __qa131Fault: { attempted: string[] } }).__qa131Fault.attempted)
    expect(attempts.length).toBeGreaterThan(0)
    expect(JSON.parse(attempts[0])).toEqual({ ...existingMarkers, ...incomingMarkers })
    const after = await raw(dest.page)
    expect(after[mapping.deleted]).toEqual(before[mapping.deleted])
    expect(after[mapping.recipes]).toEqual(before[mapping.recipes])
    // No tombstone-dependent collection can be written after failed marker persistence.
    expect(after[mapping.beans]).toEqual(before[mapping.beans])
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    const reopened = await raw(dest.page)
    expect(reopened[mapping.beans]).toEqual(after[mapping.beans])
    expect(reopened[mapping.deleted]).toEqual(before[mapping.deleted])
    expect(reopened[mapping.recipes]).toEqual(before[mapping.recipes])
    expect(await raw(source.page)).toEqual(sourceBefore)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('PRESERVED_MARKER_WRITE_FAULT', JSON.stringify({ attempts, before, after, reopened }))
    // The new page has native storage again; explicit retry must still apply
    // the original deletion and preserve newer/unrelated controls.
    await upload(dest.page, file)
    await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    const retried = await raw(dest.page)
    expect(JSON.parse(retried[mapping.beans]!)).toEqual([unrelated, newer])
    expect(JSON.parse(retried[mapping.deleted]!)).toEqual({ ...existingMarkers, ...incomingMarkers })
    expect(JSON.parse(retried[mapping.recipes]!)).toEqual([recipe])
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    expect(await raw(dest.page)).toEqual(retried)
    expect(await raw(source.page)).toEqual(sourceBefore)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('PASS marker fault preserves bean bytes; explicit retry commits marker and expected deletion', JSON.stringify(retried))
  } finally { await dest.context.close(); await source.context.close() }
})
