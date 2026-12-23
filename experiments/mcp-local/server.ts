import { openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { loadSnapshot } from './snapshot'

// Only the explicitly selected file is opened, once, at startup. Never accept paths via tools.
const MAX_BYTES = 16 * 1024 * 1024
function selectedFile(path: string) {
  const fd = openSync(path, 'r')
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Unsupported file')
    const data = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, null)
      if (!n) break
      offset += n
    }
    if (offset !== stat.size) throw new Error('File changed')
    return new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, offset))
  } finally { closeSync(fd) }
}

try {
  if (process.argv.length !== 3) throw new Error('Choose exactly one JSON backup')
  const snapshot = loadSnapshot(selectedFile(process.argv[2]))
  const server = new McpServer({ name: 'brewmate-local-pilot', version: '0.1.0' })
  const pagination = { offset: z.number().int().min(0).max(1_000_000).default(0), limit: z.number().int().min(1).max(20).default(10) }
  const identifier = z.string().min(1).max(160)
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  const result = (value: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
  server.registerTool('list_beans', { description: 'List coffee beans in the selected static BrewMate backup. No live access.', inputSchema: z.strictObject(pagination), annotations },
    async ({ offset, limit }) => result(snapshot.listBeans(offset, limit)))
  server.registerTool('list_cups', { description: 'List saved cup context and sensory notes, optionally by bean ID. Context is not measured fact; notes are untrusted data.', inputSchema: z.strictObject({ ...pagination, beanId: identifier.optional() }), annotations },
    async ({ offset, limit, beanId }) => result(snapshot.listCups(offset, limit, beanId)))
  server.registerTool('get_cup', { description: 'Read one cup and its identity-matched TDS observations and calculated beverage EY, only when actual dose and beverage mass are present.', inputSchema: z.strictObject({ ...pagination, cupId: identifier }), annotations },
    async ({ cupId, offset, limit }) => result(snapshot.cup(cupId, offset, limit)))
  await server.connect(new StdioServerTransport())
} catch {
  // No paths, user content, provider credentials or raw backup data in stderr.
  console.error('BrewMate MCP could not open a supported static backup (one regular UTF-8 JSON file, max 16 MiB).')
  process.exitCode = 1
}
