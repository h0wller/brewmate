import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const path = 'src/App.tsx'
const raw = await readFile(path)
const blob = createHash('sha1').update('blob ' + raw.length + '\0').update(raw).digest('hex')
assert.equal(blob, '175e3a83f7e58fe72bbc2fe841935526d8ce20de', 'exact pinned App source required')
let code = raw.toString('utf8')
for (const [from, to] of [
  [
    "import { useEffect, useRef, useState } from 'react'",
    "import { lazy, Suspense, useEffect, useRef, useState } from 'react'"
  ],
  [
    "import { VisionBench } from './VisionBench'",
    "import { ErrorBoundary } from './ErrorBoundary'"
  ],
  [
    "/* Запись по ссылке не найдена (удалена или ссылка устарела) */",
    "const VisionBench = lazy(() => import('./VisionBench').then(module => ({ default: module.VisionBench })))\n\n/* Запись по ссылке не найдена (удалена или ссылка устарела) */"
  ],
  [
    "case 'bench': return <VisionBench />",
    "case 'bench': return (\n        <ErrorBoundary>\n          <Suspense fallback={<p role=\"status\">Загрузка AI Test Bench…</p>}>\n            <VisionBench />\n          </Suspense>\n        </ErrorBoundary>\n      )"
  ]
]) {
  assert.equal(code.split(from).length, 2, 'expected exactly one source anchor')
  code = code.replace(from, to)
}
await writeFile(path, code)
