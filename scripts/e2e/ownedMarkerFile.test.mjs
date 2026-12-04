import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOwnedMarkerFile } from './ownedMarkerFile.mjs'

let tempDir

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('createOwnedMarkerFile', () => {
  it('does not delete a pre-existing file when exclusive creation fails', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'brewmate-marker-test-'))
    const markerPath = join(tempDir, 'marker.js')
    writeFileSync(markerPath, 'user-owned content')

    const marker = createOwnedMarkerFile(markerPath)
    expect(() => marker.write('generated content')).toThrow()
    marker.cleanup()

    expect(existsSync(markerPath)).toBe(true)
    expect(readFileSync(markerPath, 'utf8')).toBe('user-owned content')
  })

  it('rewrites and cleans up a marker created by this instance', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'brewmate-marker-test-'))
    const markerPath = join(tempDir, 'marker.js')
    const marker = createOwnedMarkerFile(markerPath)

    marker.write('v1')
    marker.write('v2')

    expect(readFileSync(markerPath, 'utf8')).toBe('v2')
    marker.cleanup()
    expect(existsSync(markerPath)).toBe(false)
  })
})
