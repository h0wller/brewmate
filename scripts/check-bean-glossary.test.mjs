import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

const cli = fileURLToPath(new URL('./check-bean-glossary.mjs', import.meta.url))
const base = JSON.parse(readFileSync(new URL('../bean-glossary.json', import.meta.url), 'utf8'))
base.revision = 3
const cwd = mkdtempSync(join(tmpdir(), 'bean-glossary-'))
const write = (file, data) => writeFileSync(join(cwd, file), JSON.stringify(data))
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
let target

beforeAll(() => {
  git('init', '-q')
  mkdirSync(join(cwd, 'docs/product'), { recursive: true })
  write('bean-glossary.json', base)
  git('add', 'bean-glossary.json')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'target')
  target = git('rev-parse', 'HEAD')
  // A checker accidentally reading HEAD instead of the target would see a rollback.
  write('bean-glossary.json', { ...base, revision: 9 })
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qam', 'unrelated head')
})
afterAll(() => rmSync(cwd, { force: true, recursive: true }))

function run(change) {
  const update = structuredClone(base)
  update.revision++
  const row = update.entries.find(entry => entry.id === 'variety:bourbon')
  row.text.ru = 'Сведения относятся к растению, вкус конкретной чашки по ним не определяют.'
  const review = { revision: update.revision, notes: { [row.id]: 'Описание растения, без вывода о вкусе партии.' } }
  change({ update, row, review })
  write('bean-glossary.json', update)
  write('docs/product/bean-glossary-review.json', review)
  return spawnSync(process.execPath, ['--experimental-strip-types', cli, target], { cwd, encoding: 'utf8' })
}

it('reports changed sources and additions against the requested Git commit', () => {
  const result = run(({ update, row, review }) => {
    row.source = 'https://pubmed.ncbi.nlm.nih.gov/29433216/'
    update.entries.push({ ...row, id: 'variety:sample' })
    review.notes['variety:sample'] = 'Тестовая запись для проверки отчёта.'
  })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('Изменена · variety:bourbon')
  expect(result.stdout).toContain('varieties/bourbon → https://pubmed.ncbi.nlm.nih.gov/29433216/')
  expect(result.stdout).toContain('Добавлена · variety:sample')
  expect(result.stdout).toContain('Описание растения')
})

it.each([
  ['missing source', ({ row }) => { delete row.source }, 'источник'],
  ['broken translation', ({ row }) => { row.text.en = ' ' }, 'переводы'],
  ['same revision', ({ update, review }) => { review.revision = update.revision = base.revision }, 'без повышения'],
  ['rollback', ({ update }) => { update.revision = base.revision - 1 }, 'Откат'],
  ['empty note', ({ review }) => { review.notes['variety:bourbon'] = ' ' }, 'условия'],
  ['stale note', ({ review }) => { review.revision-- }, 'условия'],
  ['unreviewed addition', ({ update, row }) => { update.entries.push({ ...row, id: 'variety:sample' }) }, 'variety:sample'],
  ['removed entry', ({ update }) => { update.entries = update.entries.filter(row => row.id !== 'origin') }, 'origin'],
])('rejects %s', (_, change, reason) => {
  const result = run(change)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(reason)
})
