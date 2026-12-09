
test('characterize stale tab bean overwrite during independent recipe import (#131)', async ({ browser }) => {
  const oldBean = { ...bean, name: 'QA original bean' }
  const revisedName = 'QA sibling edited bean'
  const source = await contextFor(browser, { [mapping.recipes]: JSON.stringify([recipe]) })
  const dest = await contextFor(browser, { [mapping.beans]: JSON.stringify([oldBean]) })
  try {
    await settings(source.page)
    const sourceBefore = await raw(source.page)
    const file = await download(source.page, /Скачать копию$/)
    expect(JSON.parse(file.bytes.toString('utf8'))).toMatchObject({
      app: 'brewmate', version: 1, recipes: [recipe], beans: [], deleted: {},
    })
    // Older tab stays open with its original App projection.
    await settings(dest.page)
    const before = await raw(dest.page)
    expect(JSON.parse(before[mapping.beans]!)).toEqual([oldBean])
    const sibling = await dest.context.newPage()
    await settings(sibling)
    await sibling.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: /Зерно/ }).click()
    await sibling.getByText(oldBean.name, { exact: true }).click()
    const nameInput = sibling.getByPlaceholder('Эфиопия Иргачефф')
    await expect(nameInput).toHaveValue(oldBean.name)
    await nameInput.fill(revisedName)
    await expect(nameInput).toHaveValue(revisedName)
    await expect.poll(async () => JSON.parse((await raw(dest.page))[mapping.beans]!)[0].name).toBe(revisedName)
    const siblingState = await raw(dest.page)
    const edited = JSON.parse(siblingState[mapping.beans]!)[0]
    expect(edited).toMatchObject({ ...oldBean, name: revisedName, updatedAt: expect.any(Number) })
    expect(edited.updatedAt).toBeGreaterThan(oldBean.updatedAt)
    // No deletion markers or competing bean in this backup.
    await upload(dest.page, file)
    await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    const after = await raw(dest.page)
    expect(JSON.parse(after[mapping.recipes]!)).toEqual([recipe])
    expect(JSON.parse(after[mapping.deleted] ?? '{}')).toEqual({})
    // Characterization: this assertion passes only if old projection won.
    expect(JSON.parse(after[mapping.beans]!)).toEqual([oldBean])
    await expect(nameInput).toHaveValue(revisedName)
    await sibling.close()
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    expect((await raw(dest.page))[mapping.beans]).toEqual(after[mapping.beans])
    expect(await raw(source.page)).toEqual(sourceBefore)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('OBSERVED_STALE_BEAN_IMPORT', JSON.stringify({ before, siblingState, after, reopened: await raw(dest.page), sourceUnchanged: true }))
    console.log('PASS characterization only: unrelated recipe import replaced newer sibling bean with stale render')
  } finally { await dest.context.close(); await source.context.close() }
})
