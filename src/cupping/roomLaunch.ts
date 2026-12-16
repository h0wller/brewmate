/** The lab entry is enabled only by build-time configuration, never URL or storage. */
export function cuppingRoomLaunch(
  configured: unknown, options: { dev: boolean; mode: string; appOrigin: string },
): string | undefined {
  if ((!options.dev && options.mode !== 'cupping-staging') || typeof configured !== 'string') return
  try {
    const url = new URL(configured)
    if (url.origin !== configured || url.origin === options.appOrigin) return
    const localDev = options.dev && url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    if (url.protocol !== 'https:' && !localDev) return
    return url.origin + '/#host'
  } catch {
    return
  }
}
