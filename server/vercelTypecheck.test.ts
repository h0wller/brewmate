import { resolve } from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'

// Vercel's Node builder reads the root tsconfig, not the referenced server
// project. Model its relevant defaults and typecheck the actual API entrypoint.
test('Vercel root compiler options typecheck the AI function', () => {
  const root = resolve(process.cwd(), 'tsconfig.json')
  const config = ts.readConfigFile(root, ts.sys.readFile)
  expect(config.error).toBeUndefined()
  const parsed = ts.parseJsonConfigFileContent({
    compilerOptions: {
      target: 'ES2021',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: false,
      esModuleInterop: true,
      ...config.config.compilerOptions,
      noEmit: true,
    },
    files: ['api/vision.ts'],
  }, ts.sys, process.cwd(), undefined, root)
  expect(parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
  const program = ts.createProgram(parsed.fileNames, parsed.options)
  const diagnostics = ts.getPreEmitDiagnostics(program).map(d => ({
    code: d.code,
    file: d.file?.fileName,
    message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  }))
  expect(diagnostics).toEqual([])
  expect(parsed.options.strict).toBe(true)
  expect(parsed.options.types).toContain('node')
}, 30_000)
