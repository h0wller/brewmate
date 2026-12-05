export function npmBuildInvocation(platform, outDir, commandProcessor = 'cmd.exe', npmCommand = 'npm.cmd') {
  if (platform === 'win32') {
    return {
      command: commandProcessor,
      args: ['/d', '/s', '/c', `""${npmCommand}" run build -- --outDir "${outDir}""`],
      windowsVerbatimArguments: true,
    }
  }

  return {
    command: 'npm',
    args: ['run', 'build', '--', '--outDir', outDir],
  }
}
