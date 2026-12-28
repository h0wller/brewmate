import { afterEach, expect, test, vi } from 'vitest'

const signInWithOAuth = vi.fn()
vi.mock('@supabase/supabase-js', () => ({ createClient:() => ({ auth:{ signInWithOAuth } }) }))
const { beginRoomOAuth, hostAccount } = await import('./hostAuth')
const config = { url:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co', publishableKey:'sb_publishable_TEST_ONLY', selfServiceTelegram:true }
const method = 'sca-104-2024' as const
afterEach(() => vi.unstubAllGlobals())

test('labels an email-less Telegram host and nobody else', () => {
  expect(hostAccount({ id:'1', identities:[{ provider:'custom:telegram' }] })).toEqual({ id:'1', label:'Telegram' })
  expect(hostAccount({ id:'2', identities:[] })).toBeUndefined()
})

test('cancelled or disabled sign-in leaves no pending authorization', async () => {
  const store = new Map<string,string>()
  vi.stubGlobal('sessionStorage', { get length(){return store.size}, key:(index:number)=>[...store.keys()][index]??null,setItem:(k:string,v:string) => store.set(k,v), removeItem:(k:string) => store.delete(k) })
  vi.stubGlobal('location', { origin:'https://brewmate.example', assign:vi.fn() })
  signInWithOAuth.mockResolvedValue({ data:{ url:null }, error:new Error('cancelled') })
  await expect(beginRoomOAuth(config,'custom:telegram',method)).rejects.toThrow()
  await expect(beginRoomOAuth(config,'google',method)).rejects.toThrow()
  expect(signInWithOAuth).toHaveBeenCalledTimes(1)
  expect(store.size).toBe(0)
})
