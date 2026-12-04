import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const bridgeGuide = readFileSync(join(root, 'docs/agents/opencode-github-bridge.md'), 'utf8')
const coordinatorInstructions = readFileSync(join(root, '.opencode/agents/coordinator.md'), 'utf8')
const coordinationProtocol = readFileSync(join(root, 'docs/agents/coordination-protocol.md'), 'utf8')

function readAgent(name) {
  return readFileSync(join(root, '.opencode', 'agents', `${name}.md`), 'utf8')
}

function parseV2PermissionRules(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---/m)
  if (!match) throw new Error('Agent frontmatter is missing')
  const lines = match[1].split(/\r?\n/)
  const start = lines.indexOf('permissions:')
  if (start < 0) throw new Error('V2 permissions array is missing')

  const rules = []
  let current
  for (const line of lines.slice(start + 1)) {
    const action = line.match(/^  - action: (.+)$/)
    if (action) {
      if (current) rules.push(current)
      current = { action: action[1] }
      continue
    }
    const field = line.match(/^    (resource|effect): (.+)$/)
    if (field && current) current[field[1]] = field[2].replace(/^"|"$/g, '')
  }
  if (current) rules.push(current)
  return rules
}

const readOnlyActions = [
  'github_get_commit',
  'github_get_file_contents',
  'github_get_latest_release',
  'github_get_release_by_tag',
  'github_get_tag',
  'github_list_branches',
  'github_list_commits',
  'github_list_releases',
  'github_list_tags',
  'github_search_code',
  'github_search_commits',
  'github_search_repositories',
  'github_issue_read',
  'github_list_issues',
  'github_search_issues',
  'github_pull_request_read',
  'github_list_pull_requests',
  'github_search_pull_requests',
  'github_actions_get',
  'github_actions_list',
  'github_get_job_logs',
]

describe('OpenCode GitHub MCP permissions', () => {
  it('parses CRLF agent frontmatter from Windows checkouts', () => {
    const rules = parseV2PermissionRules(
      '---\r\ndescription: x\r\npermissions:\r\n  - action: github_*\r\n    resource: "*"\r\n    effect: deny\r\n---\r\nbody',
    )
    expect(rules).toEqual([{ action: 'github_*', resource: '*', effect: 'deny' }])
  })

  it('selects coordinator as the default primary agent for fresh sessions', () => {
    const config = JSON.parse(readFileSync(join(root, 'opencode.json'), 'utf8'))
    expect(config.default_agent).toBe('coordinator')
  })

  it('forbids GitHub CLI from every agent shell regardless of OS or OpenCode version', () => {
    for (const instructions of [bridgeGuide, coordinatorInstructions, coordinationProtocol]) {
      expect(instructions).toContain('Не запускай `gh` из agent shell на любой ОС и при любой версии OpenCode')
      expect(instructions).toContain('вне agent shell')
      expect(instructions).not.toContain('v2.2.3')
    }
    expect(bridgeGuide).toContain('scanner-opaque PowerShell input')
    expect(coordinatorInstructions).toContain('GitHub MCP как единственный канал GitHub-операций')
  })


  it('does not permit or document any GitHub CLI command from an agent shell', () => {
    const config = JSON.parse(readFileSync(join(root, 'opencode.json'), 'utf8'))
    const cliDenies = [
      { action: 'tool.use', resource: 'shell:gh*', effect: 'deny' },
      { action: 'tool.use', resource: 'shell:*/gh*', effect: 'deny' },
      { action: 'tool.use', resource: 'shell:*gh.exe*', effect: 'deny' },
      { action: 'tool.use', resource: 'shell:*gh.cmd*', effect: 'deny' },
      { action: 'tool.use', resource: 'shell:*gh.bat*', effect: 'deny' },
    ]
    for (const rule of cliDenies) expect(config.policies).toContainEqual(rule)

    for (const instructions of [bridgeGuide, coordinatorInstructions, coordinationProtocol]) {
      expect(instructions).toMatch(/не запуск[а-я]*[^\n]*gh[^\n]*agent shell/i)
      expect(instructions).toMatch(/терминал[^\n]*вне agent shell|вне agent shell[^\n]*терминал/i)
    }
    expect(bridgeGuide).not.toMatch(/минимальн[а-я]* версия[^\n]*v2\.2\.3/i)
  })

  it('does not describe shell approval as sufficient protection for the forbidden GitHub CLI agent-shell route', () => {
    expect(bridgeGuide).not.toMatch(/shell:\* = ask[^\n]*GitHub CLI `gh`[^\n]*закрывает обход/i)
    expect(bridgeGuide).not.toContain('Одобрять GitHub CLI-команды только через `Allow once`')
    expect(bridgeGuide).toContain('не считается доказательством защиты от scanner-opaque PowerShell input')
  })
  it('requires approval for ordinary shell commands from the built-in build agent', () => {
    const config = JSON.parse(readFileSync(join(root, 'opencode.json'), 'utf8'))
    expect(config.permissions).toContainEqual({
      action: 'shell',
      resource: '*',
      effect: 'ask',
    })
  })

  it('globally denies GitHub MCP unless an individual agent has a narrower exception', () => {
    const config = JSON.parse(readFileSync(join(root, 'opencode.json'), 'utf8'))
    expect(config.permissions).toContainEqual({
      action: 'github_*',
      resource: '*',
      effect: 'deny',
    })
  })

  it.each(['architect', 'backend', 'frontend', 'judge'])('%s cannot call any GitHub MCP tool', name => {
    const rules = parseV2PermissionRules(readAgent(name))
    expect(rules).toContainEqual({ action: 'github_*', resource: '*', effect: 'deny' })
    expect(rules.filter(rule => rule.action.startsWith('github_')).every(rule => rule.effect === 'deny')).toBe(true)
  })

  it('coordinator allows only exact read-only tools and keeps unknown GitHub actions approval-gated', () => {
    const rules = parseV2PermissionRules(readAgent('coordinator'))
    expect(rules).toContainEqual({ action: 'github_*', resource: '*', effect: 'ask' })

    const wildcardRules = rules.filter(rule => rule.action.includes('*'))
    expect(wildcardRules).toEqual([{ action: 'github_*', resource: '*', effect: 'ask' }])

    const allowed = rules.filter(rule => rule.action.startsWith('github_') && rule.effect === 'allow').map(rule => rule.action)
    expect(allowed.sort()).toEqual([...readOnlyActions].sort())
  })

  it.each([
    'github_add_issue_comment',
    'github_issue_write',
    'github_sub_issue_write',
    'github_update_issue_comment',
    'github_add_reply_to_pull_request_comment',
    'github_create_pull_request',
    'github_update_pull_request',
    'github_pull_request_review_write',
    'github_add_comment_to_pending_review',
    'github_actions_run_trigger',
    'github_create_branch',
  ])('%s requires approval', action => {
    const rules = parseV2PermissionRules(readAgent('coordinator'))
    expect(rules).toContainEqual({ action, resource: '*', effect: 'ask' })
  })

  it.each([
    'github_update_pull_request_branch',
    'github_create_or_update_file',
    'github_push_files',
    'github_delete_file',
    'github_create_repository',
    'github_delete_repository',
    'github_fork_repository',
    'github_merge_pull_request',
    'github_enable_pull_request_auto_merge',
  ])('%s is hard-denied', action => {
    const rules = parseV2PermissionRules(readAgent('coordinator'))
    expect(rules).toContainEqual({ action, resource: '*', effect: 'deny' })
  })
})
