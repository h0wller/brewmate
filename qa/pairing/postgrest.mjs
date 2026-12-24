// QA stand: standalone PostgREST serves the root, while supabase-js and callers
// may pass a Supabase-style URL ending in /rest/v1. Strip it so both clients hit
// the same real endpoint instead of failing on a wrong path.
export const postgrestRoot = url => String(url).replace(/\/rest\/v1\/?$/, '')

export async function rpc(url, token, name, args) {
  const response = await fetch(postgrestRoot(url) + '/rpc/' + name, {
    method: 'POST',
    headers: { apikey: token, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  if (!response.ok) throw new Error(name + ': ' + response.status + ' ' + await response.text())
  return response.json()
}
