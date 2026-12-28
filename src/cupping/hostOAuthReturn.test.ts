import { afterEach,describe,expect,it,vi } from 'vitest'
import { captureHostOAuthReturn, hostOAuthArrival, hostOAuthRedirect, inspectHostOAuthReturn, prepareHostOAuth } from './hostOAuthReturn'
const now=12345678
const draft={method:'sca-104-2024',lots:['Кения'],target:'2',hostTastes:true,participantName:'Ведущий'}
const pending={provider:'google',project:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',startedAt:now,phase:'outbound',draft}
const origin='https://brewmate.example'
const redirect=hostOAuthRedirect(origin)
const inspect=(url:string,p:unknown=pending)=>inspectHostOAuthReturn(new URL(url),p===null?null:JSON.stringify(p),now)
describe('host Google PKCE return boundary',()=>{
  it('uses only fixed app return and one code tied to a recent same-tab pending flow',()=>{
    expect(redirect).toBe(origin+'/?bm_room_host=1')
    expect(inspect(redirect+'&code=one-code')).toEqual({pending,code:'one-code'})
    const telegram={...pending,provider:'custom:telegram'}
    expect(inspect(redirect+'&code=one-code',telegram)).toEqual({pending:telegram,code:'one-code'})
    expect(inspect(redirect+'&code=one-code',{...pending,provider:'unknown'})?.code).toBeUndefined()
    // Legacy pending flows came from the Google-only build.
    expect(inspect(redirect+'&code=one-code',{...pending,provider:undefined})?.pending?.provider).toBe('google')
    expect(inspect(redirect+'&code=one-code',null)?.code).toBeUndefined()
    expect(inspect(redirect+'&code=one-code',{...pending,startedAt:now-16*60_000})?.code).toBeUndefined()
    expect(inspect(redirect+'&code=one-code',{...pending,phase:'returning'})?.code).toBeUndefined()
  })
  it('rejects duplicate/missing codes, errors, URL tokens and guest QR routes',()=>{
    for(const url of [redirect+'&code=a&code=b',redirect+'&error=access_denied',redirect+'&code=one#access_token=secret',redirect+'&code=one&next=https://external.test',origin+'/?bm_room_host=other&code=one']) {
      expect(inspect(url)?.code).toBeUndefined();expect(inspect(url)?.message).toContain('не завершён')
    }
    expect(inspect(origin+'/#/cupping-room/'+'a'.repeat(32))).toBeUndefined()
    expect(inspect(origin+'/?code=one#/cupping-room/'+'a'.repeat(32))).toBeUndefined()
  })
  it('restores only nonsecret draft after cancellation/back/reload, never a code',()=>{
    const returned=inspect(origin+'/#/cupping',{...pending,phase:'returning'})
    expect(returned).toMatchObject({pending:{draft},message:expect.stringContaining('не завершён')})
    expect(returned?.code).toBeUndefined()
    expect(inspect(origin+'/#/cupping')?.pending?.draft).toEqual(draft)
  })
})

describe('same-tab draft storage',()=>{
  afterEach(()=>vi.unstubAllGlobals())
  function storage(){
    const store=new Map<string,string>()
    vi.stubGlobal('sessionStorage',{
      setItem:(k:string,v:string)=>store.set(k,v),
      getItem:(k:string)=>store.get(k)??null,
      removeItem:(k:string)=>store.delete(k),
    })
    vi.stubGlobal('history',{state:null,replaceState:vi.fn()})
    return store
  }
  it('persists only allowlisted fields on both legs and restores the draft',()=>{
    const store=storage()
    const expanded={...draft,method:'sca-104-2024' as const,extra:true}
    prepareHostOAuth(pending.project,'google',expanded)
    const [key,raw]=[...store][0]
    const saved=JSON.parse(raw)
    expect(saved.draft).toEqual(draft)
    store.set(key,JSON.stringify({...saved,extra:true,draft:expanded}))
    vi.stubGlobal('location',{href:redirect+'&code=synthetic'})
    captureHostOAuthReturn()
    expect(JSON.parse(store.get(key)!)).toEqual({...saved,phase:'returning'})
    expect(hostOAuthArrival()?.draft).toEqual(draft)
    vi.stubGlobal('location',{href:origin+'/#/cupping'})
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.waiting).toBe(false)
    expect(store.size).toBe(0)
  })
  it('cleans stale entries on unrelated routes but leaves a live redirect alone',()=>{
    const store=storage()
    vi.stubGlobal('location',{href:origin+'/#/journal'})
    prepareHostOAuth(pending.project,'google',{...draft,method:'sca-104-2024'})
    captureHostOAuthReturn()
    expect(store.size).toBe(1)
    const key=[...store.keys()][0]
    for(const raw of [JSON.stringify({...pending,startedAt:Date.now()-16*60_000}),'invalid']){
      store.set(key,raw)
      captureHostOAuthReturn()
      expect(store.size).toBe(0)
    }
  })
})
