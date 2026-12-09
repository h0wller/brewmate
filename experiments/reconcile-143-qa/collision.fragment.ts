
test('characterize cross-type tombstone collision in actual backup import (#133)', async ({ browser }) => {
  // Source contains a real cup ID and independent live recipe. Destination
  // deliberately contains a different entity type with that same ID.
  const source = await contextFor(browser, {
    [mapping.recipes]: JSON.stringify([recipe]),
    [mapping.logs]: JSON.stringify([cup]),
    [mapping.extractionRecords]: JSON.stringify([observation]),
    [mapping.deleted]: JSON.stringify({ 'qa130-retired': 42 }),
  })
  const collision = { ...bean, id: cup.id, name: 'QA independent bean with colliding ID', createdAt: 31, updatedAt: 32 }
  const newer = { ...bean, id: 'qa130-retired', name: 'QA newer revision control', createdAt: 43, updatedAt: 44 }
  const unrelated = { ...bean, id: 'qa133-unrelated', name: 'QA unrelated bean', createdAt: 50, updatedAt: 51 }
  const destinationBeans = [unrelated, newer, collision]
  const dest = await contextFor(browser, { [mapping.beans]: JSON.stringify(destinationBeans) })
  try {
    await settings(source.page)
    const old = await download(source.page, /Скачать копию$/)
    const oldData = JSON.parse(old.bytes.toString('utf8'))
    expect(oldData.logs).toEqual([cup])
    expect(oldData.extractionRecords).toEqual([observation])
    expect(oldData.recipes).toEqual([recipe])
    await source.page.goto(origin + '/#/journal/' + cup.id)
    await expect(source.page.getByRole('heading', { name: cup.title })).toBeVisible()
    await source.page.getByRole('button', { name: 'Удалить запись', exact: true }).click()
    await expect(source.page).toHaveURL(/#\/journal$/)
    const sourceAfter = await raw(source.page)
    expect(JSON.parse(sourceAfter[mapping.logs]!)).toEqual([])
    expect(JSON.parse(sourceAfter[mapping.extractionRecords]!)).toEqual([])
    const confirmed = JSON.parse(sourceAfter[mapping.deleted]!)
    expect(confirmed[cup.id]).toBeGreaterThan(collision.updatedAt)
    expect(confirmed['qa130-retired']).toBe(42)
    await settings(source.page)
    const file = await download(source.page, /Скачать копию$/)
    const payload = JSON.parse(file.bytes.toString('utf8'))
    expect(payload).toMatchObject({ app: 'brewmate', version: 1, recipes: [recipe], logs: [], extractionRecords: [], deleted: confirmed })
    expect(payload.beans).toEqual([])
    await settings(dest.page)
    const before = await raw(dest.page)
    expect(JSON.parse(before[mapping.beans]!)).toEqual(destinationBeans)
    expect(JSON.parse(before[mapping.deleted] ?? '{}')).toEqual({})
    expect(await dest.page.evaluate(marker => localStorage.getItem(marker), marker)).toBe('yes')
    await upload(dest.page, file)
    await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    const after = await raw(dest.page)
    // Characterization only: current type-agnostic merge silently removes
    // the independent bean, but retains the newer and unrelated controls.
    expect(JSON.parse(after[mapping.beans]!)).toEqual([unrelated, newer])
    expect(JSON.parse(after[mapping.deleted]!)).toEqual(confirmed)
    expect(JSON.parse(after[mapping.recipes]!)).toEqual([recipe])
    expect(JSON.parse(after[mapping.logs] ?? '[]')).toEqual([])
    expect(JSON.parse(after[mapping.extractionRecords] ?? '[]')).toEqual([])
    for (const field of ['sessions', 'grindChecks', 'photoProfiles', 'dialInProfiles'] as const) {
      expect(JSON.parse(after[mapping[field]] ?? '[]')).toEqual([])
    }
    expect(after[mapping.grinderProfile]).toEqual(before[mapping.grinderProfile])
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    expect(await raw(dest.page)).toEqual(after)
    expect(await raw(source.page)).toEqual(sourceAfter)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('OBSERVED_CROSS_TYPE_COLLISION', JSON.stringify({ before: destinationBeans.map(b => b.id), after: JSON.parse(after[mapping.beans]!).map((b: { id: string }) => b.id), deleted: confirmed, message: 'ordinary import success', sourceUnchanged: true }))
    console.log('PASS characterization: a confirmed source cup marker removes an unrelated destination Bean with the same ID; newer and unrelated controls survive')
  } finally { await dest.context.close(); await source.context.close() }
})
