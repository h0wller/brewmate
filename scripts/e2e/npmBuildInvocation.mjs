export function npmBuildInvocation(platform, outDir, commandProcessor = 'cmd.exe') {
  if (platform === 'win32') {
    return {
      command: commandProcessor,
      args: ['/d', '/s', '/c', `""npm.cmd" run build -- --outDir "${outDir}""`],
      windowsVerbatimArguments: true,
    }
  }

  return {
    command: 'npm',
    args: ['run', 'build', '--', '--outDir', outDir],
  }
}
