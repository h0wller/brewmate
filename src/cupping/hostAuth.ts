import { createClient } from '@supabase/supabase-js'

export type HostAuth = { url: string; publishableKey: string }

let client: ReturnType<typeof createClient> | undefined
let project: string | undefined

// Never reuse journal auth, parse URL tokens or accept an invitation as a login.
export function roomAuth(config: HostAuth) {
  if (!client || project !== config.url) {
    client = createClient(config.url, config.publishableKey, {
      auth: { storageKey: 'bm-room-host:' + config.url, detectSessionInUrl: false },
    })
    project = config.url
  }
  return client.auth
}
