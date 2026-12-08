// Run after npm ci and npx playwright install chromium.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const modules = new Set(['/protected-stage-idb.mjs', '/protected-stage-idb-check.mjs', '/protected-stage-idb-outbox.mjs'])
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><meta charset="utf-8"><title>B2a isolated test</title>')
    } else if (modules.has(req.url)) {
      const body = await readFile(new URL('.' + req.url, import.meta.url))
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
      res.end(body)
    } else {
      res.writeHead(404)
      res.end()
    }
  } catch {
    res.writeHead(500)
    res.end()
  }
})
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  const results = await page.evaluate(async () => {
    const { runChecks } = await import('/protected-stage-idb-check.mjs')
    return await runChecks()
  })
  console.log('Chromium ' + browser.version())
  for (const result of results) console.log('PASS: ' + result)
  console.log('PASS: B2a/B2b3b/I1 ' + results.length + ' checks')
} finally {
  if (browser) await browser.close()
  await new Promise(resolve => server.close(resolve))
}
