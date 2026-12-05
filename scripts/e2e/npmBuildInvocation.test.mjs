import { describe, expect, it } from 'vitest'
import { npmBuildInvocation } from './npmBuildInvocation.mjs'

describe('npmBuildInvocation', () => {
  it('runs npm.cmd through cmd.exe on Windows', () => {
    expect(npmBuildInvocation('win32', 'C:\\Users\\Test User\\tmp\\v1', 'C:\\Windows\\System32\\cmd.exe', 'C:\\Program Files\\nodejs\\npm.cmd')).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '""C:\\Program Files\\nodejs\\npm.cmd" run build -- --outDir "C:\\Users\\Test User\\tmp\\v1""'],
      windowsVerbatimArguments: true,
    })
  })

  it('executes npm directly on POSIX platforms without a shell', () => {
    expect(npmBuildInvocation('linux', '/tmp/brewmate-pwa/v1')).toEqual({
      command: 'npm',
      args: ['run', 'build', '--', '--outDir', '/tmp/brewmate-pwa/v1'],
    })
  })
})
