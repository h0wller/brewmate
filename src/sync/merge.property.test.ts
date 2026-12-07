import fc from 'fast-check'
import { expect, it } from 'vitest'
import type { Recipe } from '../types'
import { emptyData, mergeData } from './merge'

const timestamp = fc.integer({ min: 1, max: 8 })
const optionalTimestamp = fc.option(timestamp, { nil: undefined })
const edit = fc.option(fc.record({ updatedAt: optionalTimestamp }), { nil: undefined })
const entry = fc.record({
  localEdit: edit,
  remoteEdit: edit,
  localDeletion: optionalTimestamp,
  remoteDeletion: optionalTimestamp,
})

it('keeps the newest deletion per recipe and cannot revive an older copy on replay', () => {
  const path = import.meta.env.VITE_FC_PATH
  fc.assert(fc.property(fc.array(entry, { minLength: 1, maxLength: 8 }), entries => {
    const local = emptyData()
    const remote = emptyData()
    const expected = emptyData()

    entries.forEach(({ localEdit, remoteEdit, localDeletion, remoteDeletion }, index) => {
      const id = `recipe-${index}`
      const base = { id, method: 'v60' as const, doseG: 15, waterG: 250, tempC: 92, steps: [], createdAt: 1 }
      const localRecipe: Recipe | undefined = localEdit && { ...base, title: 'local', ...localEdit }
      const remoteRecipe: Recipe | undefined = remoteEdit && { ...base, title: 'remote', ...remoteEdit }
      if (localRecipe) local.recipes.push(localRecipe)
      if (remoteRecipe) remote.recipes.push(remoteRecipe)
      if (localDeletion !== undefined) local.deleted[id] = localDeletion
      if (remoteDeletion !== undefined) remote.deleted[id] = remoteDeletion

      const lastDeletion = Math.max(localDeletion ?? -1, remoteDeletion ?? -1)
      if (lastDeletion >= 0) expected.deleted[id] = lastDeletion
      const localTime = localEdit ? localEdit.updatedAt ?? 0 : -1
      const remoteTime = remoteEdit ? remoteEdit.updatedAt ?? 0 : -1
      const winner = remoteTime > localTime ? remoteRecipe : localRecipe
      if (winner && (winner.updatedAt ?? 0) > lastDeletion) expected.recipes.push(winner)
    })

    const before = structuredClone([local, remote])
    const merged = mergeData(local, remote)
    expect(merged.deleted).toEqual(expected.deleted)
    expect(merged.recipes).toHaveLength(expected.recipes.length)
    expect(merged.recipes).toEqual(expect.arrayContaining(expected.recipes))
    expect(mergeData(mergeData(merged, local), remote)).toEqual(merged)
    expect([local, remote]).toEqual(before)
  }), {
    numRuns: 100,
    seed: Number(import.meta.env.VITE_FC_SEED ?? 138),
    path,
    endOnFailure: path !== undefined,
  })
})
