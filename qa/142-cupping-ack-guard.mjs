import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const source = 'src/SyncSettings.tsx'
const test = 'qa/142-cupping-late-ack.pw.ts'
const gitHash = path => execFileSync('git', ['hash-object', path], { encoding: 'utf8' }).trim()
assert.equal(gitHash(source), '7c2f9733fcbf56c84624908ebceda4109e42206d')
assert.equal(gitHash(test), 'c6d7b1881457c3c43692f55281329e76b51c5c57')
function once(input, from, to) {
  assert.equal(input.split(from).length, 2, 'unexpected patch anchor')
  return input.replace(from, to)
}
let code = readFileSync(source, 'utf8')
code = once(code, 'import { emptyData, mergeData, sanitizeData }', 'import { emptyData, mergeData, sanitizeData, stableJson }')
code = once(code, `      const readLocal = () => {
        assertMergeReady()
        return readLocalSyncData(local)
      }`, `      // QA-only hypothesis: conservative refusal, never overwrite changed cupping bytes.
      let expected: { sessions: string | null; deleted: string | null } | undefined
      const checkCuppingSnapshot = () => {
        const snapshot = {
          sessions: localStorage.getItem('brewmate.cupping.v1'),
          deleted: localStorage.getItem('brewmate.deleted.v1'),
        }
        const rows: unknown = JSON.parse(snapshot.sessions ?? '[]')
        if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string' || !row.id) ||
            new Set(rows.map(row => row.id)).size !== rows.length ||
            stableJson(rows) !== stableJson(local.sessions)) {
          throw new Error('Каппинги изменились или не читаются. Обновите данные и повторите синхронизацию.')
        }
        if (expected && (expected.sessions !== snapshot.sessions || expected.deleted !== snapshot.deleted)) {
          throw new Error('Локальные данные изменились. Обновите данные и повторите синхронизацию.')
        }
        expected ??= snapshot
      }
      const readLocal = () => {
        assertMergeReady()
        checkCuppingSnapshot()
        return readLocalSyncData(local)
      }`)
code = once(code, `          assertMergeReady()
          return applyLocalData(merged)`, `          assertMergeReady()
          checkCuppingSnapshot()
          return applyLocalData(merged)`)
writeFileSync(source, code)
let cases = readFileSync(test, 'utf8')
cases = once(cases, '    const after = await snapshot(page)', `    const after = await snapshot(page)
    if (operation === 'control') {
      expect(message).toMatch(/Готово: данные синхронизированы/)
    } else {
      expect(message).toMatch(/Серверная синхронизация завершена, но локальное применение остановлено/)
      expect(after.rawSessions).toBe(committed.rawSessions)
      expect(after.rawDeleted).toBe(committed.rawDeleted)
    }`)
writeFileSync(test, cases)
for (const path of [source, test]) {
  console.log('QA_GUARD_PATCHED', path, gitHash(path), createHash('sha256').update(readFileSync(path)).digest('hex'))
}
