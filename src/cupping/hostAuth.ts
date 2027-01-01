import { createClient } from '@supabase/supabase-js'
import { clearHostOAuth, hostOAuthRedirect, prepareHostOAuth, takeHostOAuthCode, type HostProvider } from './hostOAuthReturn'

export type HostAuth = { url: string; publishableKey: string; selfServiceGoogle?: boolean; selfServiceTelegram?: boolean }
export type { HostProvider } from './hostOAuthReturn'
export const hostProviderAvailable = (config:HostAuth,provider:HostProvider) => (provider === 'google' ? config.selfServiceGoogle : config.selfServiceTelegram) === true

/** Display only; the room server verifies the identity itself. */
export function hostAccount(user:{id:string;email?:string;identities?:{provider:string}[]}|undefined) {
  const label = user?.email || (user?.identities?.some(i => i.provider === 'custom:telegram') ? 'Telegram' : '')
  return user && label ? {id:user.id,label} : undefined
}

let client: ReturnType<typeof createClient> | undefined
let project: string | undefined

// Never reuse journal auth, parse URL tokens or accept an invitation as a login.
export function roomAuth(config: HostAuth) {
  if (!client || project !== config.url) {
    client = createClient(config.url, config.publishableKey, {
      auth: { storageKey: 'bm-room-host:' + config.url, detectSessionInUrl: false, flowType:'pkce' },
    })
    project = config.url
  }
  return client.auth
}


export async function beginRoomOAuth(config:HostAuth,provider:HostProvider,method:'sca-103-2024'|'sca-104-2024') {
  if (!hostProviderAvailable(config,provider)) throw new Error('Provider unavailable.')
  prepareHostOAuth(config.url,provider,method)
  try {
    const {data,error} = await roomAuth(config).signInWithOAuth({
      provider,options:{redirectTo:hostOAuthRedirect(location.origin),skipBrowserRedirect:true},
    })
    if (error || !data.url) throw new Error('OAuth unavailable.')
    const url = new URL(data.url)
    if (url.origin !== new URL(config.url).origin || url.pathname !== '/auth/v1/authorize' ||
        url.searchParams.get('provider') !== provider || url.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256' ||
        !url.searchParams.get('code_challenge')) throw new Error('Invalid PKCE authorization URL.')
    location.assign(url.href)
  } catch(error) { clearHostOAuth(); throw error }
}

let callback:Promise<ReturnType<typeof hostAccount>>|undefined
// One exchange even with React StrictMode effect replay. Consuming the code
// precedes the asynchronous exchange; reload cannot reuse it from the URL.
export function finishRoomOAuth(config:HostAuth) {
  if (callback) return callback
  const pending = takeHostOAuthCode(config.url)
  if (!pending || !hostProviderAvailable(config,pending.provider)) {clearHostOAuth();return Promise.resolve(undefined)}
  callback = (async()=>{
    try {
      const {data,error} = await roomAuth(config).exchangeCodeForSession(pending.code)
      const account = error ? undefined : hostAccount(data.session?.user)
      if (account) {clearHostOAuth();return account}
      // Preserve only the nonpersonal returning context until the next reload/retry.
      // A navigation-aborted token request may reject before the new page boots.
      // The code was already consumed in memory and scrubbed from URL.
      return undefined
    } catch { return undefined }
  })()
  return callback
}
