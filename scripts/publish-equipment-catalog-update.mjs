#!/usr/bin/env node
/* Публикация обновления каталога оборудования CoffeeJSON отдельным Draft PR.

   Запускается workflow .github/workflows/equipment-catalog-update.yml после
   scripts/import-coffeejson-gear.mjs --equipment: импортёр меняет seed и пишет
   отчёт только при изменениях. Здесь seed коммитится в ветку
   bot/equipment-catalog-<версия>-<отпечаток>, затем создаётся Draft PR; в main не пишется.

   Безопасный повтор: если ветка уже есть на origin, она переиспользуется только
   когда от общей базы она меняет лишь seed, main этот seed не менял, а seed
   ветки совпадает с ожидаемым. Иначе скрипт падает и не трогает ветку. */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const DEFAULT_SEED = resolve(root, 'src/equipment/coffeejsonSeed.json')
const DEFAULT_REPORT = resolve(root, 'equipment-catalog-report.md')
const VERSION = /^\d{4}-\d{2}-\d{2}$/
const MAIN_REF = 'refs/heads/main'

function defaultRun(repoRoot) {
  return (cmd, args) => {
    const result = spawnSync(cmd, args, { cwd: repoRoot, encoding: 'utf8' })
    if (result.error) throw result.error
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || '').trim()
      throw new Error(`${cmd} ${args.join(' ')} завершился с кодом ${result.status}: ${detail}`)
    }
    return result.stdout
  }
}

export function publishEquipmentCatalogUpdate({
  repoRoot = root,
  seedPath = DEFAULT_SEED,
  reportPath = DEFAULT_REPORT,
  env = process.env,
  run = defaultRun(repoRoot),
} = {}) {
  const ref = env.GITHUB_REF
  if (ref && ref !== MAIN_REF) {
    return { status: 'skipped-ref', message: `Публикация только из ${MAIN_REF} (GITHUB_REF=${ref}); пропущено.` }
  }
  if (!existsSync(reportPath)) {
    return { status: 'unchanged', message: 'Каталог оборудования не изменился: отчёт и PR не создаются.' }
  }
  const seedRel = relative(repoRoot, seedPath).split(sep).join('/')
  if (!run('git', ['status', '--porcelain', '--', seedRel]).trim()) {
    return { status: 'unchanged', message: 'Seed не изменился: PR не создаётся.' }
  }
  const localSeed = JSON.parse(readFileSync(seedPath, 'utf8'))
  if (!localSeed || typeof localSeed.sourceVersion !== 'string' || !VERSION.test(localSeed.sourceVersion)) {
    throw new Error('в seed некорректная sourceVersion')
  }
  const version = localSeed.sourceVersion
  // The upstream date is not a unique identifier for different seed contents.
  const fingerprint = createHash('sha256').update(JSON.stringify(localSeed)).digest('hex').slice(0, 16)
  const branch = `bot/equipment-catalog-${version}-${fingerprint}`
  const title = `chore(equipment): CoffeeJSON catalog ${version}`
  const prs = JSON.parse(run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number']) || '[]')
  if (!Array.isArray(prs)) throw new Error('gh pr list вернул неожиданный ответ')
  if (prs.length > 0) {
    return { status: 'pr-exists', branch, message: `PR для ${branch} уже существует; оставляю на ревью.` }
  }
  const remoteBranch = run('git', ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]).trim()
  let reused = false
  if (remoteBranch) {
    const remoteRef = `refs/remotes/origin/${branch}`
    run('git', ['fetch', 'origin', `+refs/heads/${branch}:${remoteRef}`])
    const base = run('git', ['merge-base', 'HEAD', remoteRef]).trim()
    if (!base) throw new Error(`не найдена общая база ветки ${branch} с HEAD; не перезаписываю, нужно ручное ревью`)
    const branchChanges = run('git', ['diff', '--name-only', base, remoteRef]).split(/\r?\n/).filter(Boolean)
    if (branchChanges.length !== 1 || branchChanges[0] !== seedRel) {
      throw new Error(`ветка ${branch} уже существует на origin и содержит посторонние изменения от общей базы (${branchChanges.join(', ') || 'нет изменений'}); не перезаписываю, нужно ручное ревью`)
    }
    const mainChanges = run('git', ['diff', '--name-only', base, 'HEAD']).split(/\r?\n/).filter(Boolean)
    if (mainChanges.includes(seedRel)) {
      throw new Error(`main изменил seed после создания ветки ${branch}; не перезаписываю, нужно ручное ревью`)
    }
    let branchSeed
    try {
      branchSeed = JSON.parse(run('git', ['show', `${remoteRef}:${seedRel}`]))
    } catch (error) {
      throw new Error(`ветка ${branch} уже существует на origin, но её seed не читается: ${error.message}`)
    }
    if (!isDeepStrictEqual(branchSeed, localSeed)) {
      throw new Error(`ветка ${branch} уже существует на origin с другим seed; не перезаписываю, нужно ручное ревью`)
    }
    reused = true
  } else {
    run('git', ['checkout', '-b', branch])
    run('git', ['add', '--', seedRel])
    run('git', ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-m', title])
    run('git', ['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`])
  }
  run('gh', ['pr', 'create', '--draft', '--base', 'main', '--head', branch, '--title', title, '--body-file', reportPath])
  return {
    status: 'pr-created',
    branch,
    reused,
    message: reused ? `Draft PR для существующей ветки ${branch} открыт.` : `Ветка ${branch} отправлена, Draft PR открыт.`,
  }
}

function parseArgs(args) {
  let seedPath = DEFAULT_SEED
  let reportPath = DEFAULT_REPORT
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--seed') seedPath = resolve(args[++i])
    else if (arg === '--report') reportPath = resolve(args[++i])
    else throw new Error(`неизвестный аргумент: ${arg}`)
  }
  return { seedPath, reportPath }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { seedPath, reportPath } = parseArgs(process.argv.slice(2))
    const result = publishEquipmentCatalogUpdate({ seedPath, reportPath })
    console.log(result.message)
  } catch (error) {
    console.error(`Ошибка публикации каталога оборудования: ${error.message}`)
    process.exitCode = 1
  }
}
