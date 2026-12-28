import { createClient } from '@supabase/supabase-js'
import { clearHostOAuth, hostOAuthRedirect, prepareHostOAuth, takeHostOAuthCode, type HostOAuthDraft } from './hostOAuthReturn'

export type HostAuth = { url: string; publishableKey: string; selfServiceGoogle?: boolean }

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


export async function beginRoomGoogle(config:HostAuth,draft:HostOAuthDraft) {
  if (config.selfServiceGoogle !== true) throw new Error('Google unavailable.')
  prepareHostOAuth(config.url,draft)
  try {
    const {data,error} = await roomAuth(config).signInWithOAuth({
      provider:'google',options:{redirectTo:hostOAuthRedirect(location.origin),skipBrowserRedirect:true},
    })
    if (error || !data.url) throw new Error('OAuth unavailable.')
    const url = new URL(data.url)
    if (url.origin !== new URL(config.url).origin || url.pathname !== '/auth/v1/authorize' ||
        url.searchParams.get('provider') !== 'google' || url.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256' ||
        !url.searchParams.get('code_challenge')) throw new Error('Invalid PKCE authorization URL.')
    location.assign(url.href)
  } catch(error) { clearHostOAuth(); throw error }
}

let callback:Promise<string|undefined>|undefined
// One exchange even with React StrictMode effect replay. Consuming the code
// precedes the asynchronous exchange; reload cannot reuse it from the URL.
export function finishRoomGoogle(config:HostAuth) {
  if (callback) return callback
  const code = takeHostOAuthCode(config.url)
  if (!code || config.selfServiceGoogle !== true) {clearHostOAuth();return Promise.resolve(undefined)}
  callback = (async()=>{
    try {
      const {data,error} = await roomAuth(config).exchangeCodeForSession(code)
      if (!error && data.session?.user.email) {clearHostOAuth();return data.session.user.email}
      // Preserve the nonsecret returning draft until the next reload/retry.
      // A navigation-aborted token request may reject before the new page boots.
      // The code was already consumed in memory and scrubbed from URL.
      return undefined
    } catch { return undefined }
  })()
  return callback
}
