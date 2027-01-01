import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const source = fileURLToPath(new URL('../src/', import.meta.url))
const moduleExtension = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/i

function moduleCollisions(paths) {
  const stems = new Map()
  for (const path of paths) {
    if (!moduleExtension.test(path)) continue
    const key = path.replace(moduleExtension, '').toLowerCase()
    const files = stems.get(key) ?? []
    files.push(path)
    stems.set(key, files)
  }
  return [...stems.values()].filter(files => files.length > 1)
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.isFile() ? [relative(source, path).split(sep).join('/')] : []
  })
}

it('rejects module stems that become ambiguous on case-insensitive file systems', () => {
  expect(moduleCollisions(['espresso/GrindRepeat.tsx', 'espresso/grindRepeat.ts'])).toEqual([
    ['espresso/GrindRepeat.tsx', 'espresso/grindRepeat.ts'],
  ])
  expect(moduleCollisions(['espresso/GrindRepeatPanel.tsx', 'espresso/grindRepeat.ts'])).toEqual([])
})

it('source module names are unique even without case or file extension', () => {
  expect(moduleCollisions(sourceFiles(source))).toEqual([])
})
