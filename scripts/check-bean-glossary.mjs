import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { LIMIT, parseGlossary } from '../src/beans/glossaryFormat.ts'

const file = 'bean-glossary.json'
const reviewPath = 'docs/product/bean-glossary-review.json'

function readSnapshot(bytes) {
  if (bytes.length > LIMIT) throw new Error(`${file} превышает ${LIMIT} байт`)
  return parseGlossary(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
}

function check(base) {
  const sha = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', base + '^{commit}'], { encoding: 'utf8' }).trim()
  const before = readSnapshot(execFileSync('git', ['show', sha + ':' + file]))
  const after = readSnapshot(readFileSync(file))
  const removed = [...before.entries.keys()].filter(id => !after.entries.has(id))
  const changes = [...after.entries.values()].filter(row => !isDeepStrictEqual(row, before.entries.get(row.id)))
  const problems = []
  console.log(`Справочник · база ${sha.slice(0, 12)} · ревизия ${before.revision} → ${after.revision}`)
  if (after.revision < before.revision) problems.push('Откат ревизии запрещён.')
  if ((removed.length || changes.length) && after.revision === before.revision) {
    problems.push('Содержимое изменилось без повышения revision.')
  }
  if (removed.length) problems.push(`Удалены ID, обязательные для офлайн-обновления: ${removed.join(', ')}`)
  if (!changes.length && !removed.length) console.log('Изменений записей нет.')
  const review = changes.length && existsSync(reviewPath) ? JSON.parse(readFileSync(reviewPath, 'utf8')) : null
  for (const row of changes) {
    const old = before.entries.get(row.id)
    console.log(`${old ? 'Изменена' : 'Добавлена'} · ${row.id}`)
    const previous = old && old.source !== row.source ? old.source + ' → ' : ''
    console.log(`  Источник · ${previous}${row.source}`)
    const note = review?.revision === after.revision && review.notes?.[row.id]
    if (typeof note !== 'string' || !note.trim() || note.length > 400 || /\p{Cc}/u.test(note)) {
      problems.push(`${row.id} · укажите условия или ограничения в ${reviewPath} для ревизии ${after.revision}.`)
    } else console.log(`  Границы вывода · ${note.trim()}`)
  }
  if (problems.length) throw new Error(problems.join('\n'))
}

try {
  check(process.argv[2] ?? 'origin/main')
} catch (error) {
  console.error('Проверка справочника отклонена:', error.message)
  process.exitCode = 1
}
