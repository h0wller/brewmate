import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { publishEquipmentCatalogUpdate } from './publish-equipment-catalog-update.mjs'

const SEED_REL = 'src/equipment/coffeejsonSeed.json'
const OLD_SEED = { sourceVersion: '2026-12-07', scales: [{ id: 'acaia-lunar', label: 'Acaia Lunar' }] }
const NEW_SEED = {
  sourceVersion: '2026-12-15',
  scales: [{ id: 'acaia-lunar', label: 'Acaia Lunar' }, { id: 'new-scale', label: 'New Scale' }],
}
const NEW_BRANCH = 'bot/equipment-catalog-2026-12-15-' + createHash('sha256')
  .update(JSON.stringify(NEW_SEED)).digest('hex').slice(0, 16)
const seedText = value => JSON.stringify(value, null, 2) + '\n'
const dirs = []

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr || result.stdout}`)
  return result.stdout.trim()
}

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'brewmate-publish-'))
  dirs.push(base)
  const repo = join(base, 'repo')
  const origin = join(base, 'origin.git')
  mkdirSync(join(repo, 'src/equipment'), { recursive: true })
  writeFileSync(join(repo, SEED_REL), seedText(OLD_SEED))
  writeFileSync(join(repo, 'README.md'), '# repo\n')
  git(base, 'init', '--bare', origin)
  git(repo, 'init', '-b', 'main')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'add', '--', '.')
  git(repo, 'commit', '-m', 'init')
  git(repo, 'remote', 'add', 'origin', origin)
  git(repo, 'push', '-u', 'origin', 'main')
  /* состояние после scripts/import-coffeejson-gear.mjs --equipment */
  writeFileSync(join(repo, SEED_REL), seedText(NEW_SEED))
  const reportPath = join(repo, 'equipment-catalog-report.md')
  writeFileSync(reportPath, '## Обновление\n')
  return { repo, seedPath: join(repo, SEED_REL), reportPath }
}

function makeGh({ create = () => 'https://example.test/pr/1' } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'pr' && args[1] === 'list') return '[]'
    if (args[0] === 'pr' && args[1] === 'create') return create(args)
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  return { gh, calls }
}

function makeRunner(repo, gh) {
  const gitCalls = []
  return {
    gitCalls,
    run(cmd, args) {
      if (cmd === 'gh') return gh(args)
      if (cmd !== 'git') throw new Error(`unexpected command ${cmd}`)
      gitCalls.push(args)
      return git(repo, ...args)
    },
  }
}

const remoteBranch = (repo, branch) =>
  git(repo, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s+/)[0]

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('создаёт ветку и Draft PR при изменении seed', () => {
  const { repo, seedPath, reportPath } = setup()
  const { gh, calls } = makeGh()
  const runner = makeRunner(repo, gh)
  const result = publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: runner.run,
  })
  expect(result).toMatchObject({ status: 'pr-created', reused: false, branch: NEW_BRANCH })
  const branch = result.branch
  expect(remoteBranch(repo, branch)).toMatch(/^[0-9a-f]{40}$/)
  const remoteRef = `refs/remotes/origin/${branch}`
  git(repo, 'fetch', 'origin', `refs/heads/${branch}:${remoteRef}`)
  expect(git(repo, 'diff', '--name-only', 'main', remoteRef)).toBe(SEED_REL)
  expect(JSON.parse(git(repo, 'show', `${remoteRef}:${SEED_REL}`))).toEqual(NEW_SEED)
  const create = calls.filter(args => args[0] === 'pr' && args[1] === 'create')
  expect(create).toHaveLength(1)
  expect(create[0]).toContain('--draft')
  expect(create[0]).toContain(branch)
  expect(create[0]).toContain(reportPath)
})

it('после сбоя gh pr create повторно открывает PR из проверенной ветки, не переписывая её', () => {
  const { repo, seedPath, reportPath } = setup()
  let failCreate = true
  const { gh, calls } = makeGh({
    create: () => {
      if (failCreate) throw new Error('gh pr create: HTTP 500')
      return 'https://example.test/pr/1'
    },
  })
  const first = makeRunner(repo, gh)
  expect(() => publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: first.run,
  })).toThrow(/HTTP 500/)
  const branch = NEW_BRANCH
  const shaAfterPush = remoteBranch(repo, branch)
  expect(shaAfterPush).toMatch(/^[0-9a-f]{40}$/)
  expect(first.gitCalls.some(args => args.includes('push'))).toBe(true)

  /* следующий запуск workflow: чистый checkout main и импортёр снова пишет seed и отчёт */
  git(repo, 'checkout', 'main')
  writeFileSync(seedPath, seedText(NEW_SEED))
  writeFileSync(reportPath, '## Обновление\n')
  failCreate = false
  const second = makeRunner(repo, gh)
  const result = publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: second.run,
  })
  expect(result).toMatchObject({ status: 'pr-created', reused: true, branch })
  expect(second.gitCalls.some(args => args.includes('push'))).toBe(false)
  expect(remoteBranch(repo, branch)).toBe(shaAfterPush)
  expect(calls.filter(args => args[0] === 'pr' && args[1] === 'create')).toHaveLength(2)
})

it('после сбоя gh pr create и нового коммита в main без изменения seed переиспользует ветку без push', () => {
  const { repo, seedPath, reportPath } = setup()
  let failCreate = true
  const { gh, calls } = makeGh({
    create: () => {
      if (failCreate) throw new Error('gh pr create: HTTP 500')
      return 'https://example.test/pr/1'
    },
  })
  const first = makeRunner(repo, gh)
  expect(() => publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: first.run,
  })).toThrow(/HTTP 500/)
  const branch = NEW_BRANCH
  const shaAfterPush = remoteBranch(repo, branch)

  git(repo, 'checkout', 'main')
  writeFileSync(join(repo, 'docs-note.txt'), 'main moved\n')
  git(repo, 'add', '--', 'docs-note.txt')
  git(repo, 'commit', '-m', 'main: unrelated change')
  git(repo, 'push', 'origin', 'main')
  writeFileSync(seedPath, seedText(NEW_SEED))
  writeFileSync(reportPath, '## Обновление\n')

  failCreate = false
  const second = makeRunner(repo, gh)
  const result = publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: second.run,
  })
  expect(result).toMatchObject({ status: 'pr-created', reused: true, branch })
  expect(second.gitCalls.some(args => args.includes('push'))).toBe(false)
  expect(remoteBranch(repo, branch)).toBe(shaAfterPush)
  expect(calls.filter(args => args[0] === 'pr' && args[1] === 'create')).toHaveLength(2)
  const remoteRef = `refs/remotes/origin/${branch}`
  git(repo, 'fetch', 'origin', `refs/heads/${branch}:${remoteRef}`)
  expect(JSON.parse(git(repo, 'show', `${remoteRef}:${SEED_REL}`))).toEqual(NEW_SEED)
})

it('не переиспользует ветку, если main изменил seed после её создания', () => {
  const { repo, seedPath, reportPath } = setup()
  let failCreate = true
  const { gh, calls } = makeGh({
    create: () => {
      if (failCreate) throw new Error('gh pr create: HTTP 500')
      return 'https://example.test/pr/1'
    },
  })
  const first = makeRunner(repo, gh)
  expect(() => publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: first.run,
  })).toThrow(/HTTP 500/)
  const branch = NEW_BRANCH
  const shaAfterPush = remoteBranch(repo, branch)

  git(repo, 'checkout', 'main')
  writeFileSync(seedPath, seedText({ sourceVersion: '2026-12-16', scales: [{ id: 'main-scale', label: 'Main Scale' }] }))
  git(repo, 'add', '--', SEED_REL)
  git(repo, 'commit', '-m', 'main: change seed')
  git(repo, 'push', 'origin', 'main')
  writeFileSync(seedPath, seedText(NEW_SEED))
  writeFileSync(reportPath, '## Обновление\n')

  failCreate = false
  const second = makeRunner(repo, gh)
  expect(() => publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: second.run,
  })).toThrow(/main изменил seed/)
  expect(second.gitCalls.some(args => args.includes('push'))).toBe(false)
  expect(remoteBranch(repo, branch)).toBe(shaAfterPush)
  expect(calls.filter(args => args[0] === 'pr' && args[1] === 'create')).toHaveLength(1)
})

function foreignBranchUntouched(variant) {
  const { repo, seedPath, reportPath } = setup()
  const branch = NEW_BRANCH
  git(repo, 'checkout', '--', SEED_REL)
  git(repo, 'checkout', '-b', branch)
  if (variant === 'extra-file') {
    writeFileSync(seedPath, seedText(NEW_SEED))
    writeFileSync(join(repo, 'unexpected.txt'), 'foreign\n')
    git(repo, 'add', '--', SEED_REL, 'unexpected.txt')
  } else {
    writeFileSync(seedPath, seedText({ sourceVersion: '2026-12-15', scales: [{ id: 'other', label: 'Other' }] }))
    git(repo, 'add', '--', SEED_REL)
  }
  git(repo, 'commit', '-m', 'foreign')
  git(repo, 'push', 'origin', branch)
  git(repo, 'checkout', 'main')
  writeFileSync(seedPath, seedText(NEW_SEED))
  writeFileSync(reportPath, '## Обновление\n')
  const before = remoteBranch(repo, branch)
  const { gh, calls } = makeGh()
  const runner = makeRunner(repo, gh)
  expect(() => publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: runner.run,
  })).toThrow(/не перезаписываю/)
  expect(remoteBranch(repo, branch)).toBe(before)
  expect(runner.gitCalls.some(args => args.includes('push'))).toBe(false)
  expect(calls.some(args => args[0] === 'pr' && args[1] === 'create')).toBe(false)
}

it('не трогает существующую ветку с посторонним файлом', () => {
  foreignBranchUntouched('extra-file')
})

it('не трогает существующую ветку с другим seed', () => {
  foreignBranchUntouched('other-seed')
})

it('не скрывает изменившийся каталог, если версия источника осталась прежней', () => {
  const { repo, seedPath, reportPath } = setup()
  const opened = new Set()
  const gh = args => {
    const branch = args[args.indexOf('--head') + 1]
    if (args[1] === 'list') return opened.has(branch) ? '[{"number":1}]' : '[]'
    if (args[1] === 'create') {
      opened.add(branch)
      return 'https://example.test/pr/' + opened.size
    }
    throw new Error('unexpected gh ' + args.join(' '))
  }
  const runner = makeRunner(repo, gh)
  const publish = () => publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath, env: { GITHUB_REF: 'refs/heads/main' }, run: runner.run,
  })
  const first = publish()
  expect(first.status).toBe('pr-created')
  const firstHead = remoteBranch(repo, first.branch)
  git(repo, 'checkout', 'main')
  writeFileSync(seedPath, seedText(NEW_SEED))
  expect(publish()).toMatchObject({ status: 'pr-exists', branch: first.branch })
  const revised = { ...NEW_SEED, scales: [...NEW_SEED.scales, { id: 'another-scale', label: 'Another Scale' }] }
  writeFileSync(seedPath, seedText(revised))
  const second = publish()
  expect(second.status).toBe('pr-created')
  expect(second.branch).not.toBe(first.branch)
  expect(opened.size).toBe(2)
  expect(remoteBranch(repo, first.branch)).toBe(firstHead)
  const remoteRef = `refs/remotes/origin/${second.branch}`
  git(repo, 'fetch', 'origin', `refs/heads/${second.branch}:${remoteRef}`)
  expect(JSON.parse(git(repo, 'show', `${remoteRef}:${SEED_REL}`))).toEqual(revised)
})

it('ничего не публикует при ручном запуске не из main', () => {
  const { repo, seedPath, reportPath } = setup()
  let called = false
  const result = publishEquipmentCatalogUpdate({
    repoRoot: repo, seedPath, reportPath,
    env: { GITHUB_REF: 'refs/heads/feature/manual' },
    run: () => { called = true; throw new Error('не должно вызываться') },
  })
  expect(result.status).toBe('skipped-ref')
  expect(called).toBe(false)
  expect(git(repo, 'branch', '--list', NEW_BRANCH)).toBe('')
  expect(remoteBranch(repo, NEW_BRANCH)).toBe('')
})
