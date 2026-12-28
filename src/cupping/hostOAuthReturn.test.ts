import { afterEach,describe,expect,it,vi } from 'vitest'
import { captureHostOAuthReturn, hostOAuthArrival, hostOAuthRedirect, inspectHostOAuthReturn, prepareHostOAuth, takeHostOAuthCode } from './hostOAuthReturn'
const now=12345678
const draft={method:'sca-104-2024',lots:['Кения'],target:'2',hostTastes:true,participantName:'Ведущий'}
const pending={provider:'google',project:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',startedAt:now,phase:'outbound',method:draft.method}
const legacyPending={...pending,draft}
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
    expect(inspect(redirect+'&code=one-code',{...legacyPending,provider:undefined})?.pending?.provider).toBe('google')
    expect(inspect(redirect+'&code=one-code',null)?.code).toBeUndefined()
    expect(inspect(redirect+'&code=one-code',{...pending,startedAt:now-16*60_000})?.code).toBeUndefined()
    expect(inspect(redirect+'&code=one-code',{...pending,phase:'returning'})?.code).toBeUndefined()
    expect(inspect(redirect+'&code=one-code',{...pending,project:'https://example.test/private/path'})?.code).toBeUndefined()
    expect(inspect(redirect+'&code=one-code',{...pending,method:'sca-2004'})?.code).toBeUndefined()
  })
  it('rejects duplicate/missing codes, errors, URL tokens and guest QR routes',()=>{
    for(const url of [redirect+'&code=a&code=b',redirect+'&error=access_denied',redirect+'&code=one#access_token=secret',redirect+'&code=one&next=https://external.test',origin+'/?bm_room_host=other&code=one']) {
      expect(inspect(url)?.code).toBeUndefined();expect(inspect(url)?.message).toContain('не завершён')
    }
    expect(inspect(origin+'/#/cupping-room/'+'a'.repeat(32))).toBeUndefined()
    expect(inspect(origin+'/?code=one#/cupping-room/'+'a'.repeat(32))).toBeUndefined()
  })
  it('restores only method on new reload and legacy draft from existing valid memory, never a code',()=>{
    const returned=inspect(origin+'/#/cupping',{...legacyPending,phase:'returning'})
    expect(returned).toMatchObject({pending:{method:draft.method,previousDraft:true},draft,message:expect.stringContaining('не завершён')})
    expect(returned?.code).toBeUndefined()
    expect(inspect(origin+'/#/cupping')?.pending?.method).toEqual(draft.method)
    expect(inspect(origin+'/#/cupping')?.draft).toBeUndefined()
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
  it('migrates only validated legacy draft fields for same-page recovery',()=>{
    const store=storage()
    const expanded={...draft,method:'sca-104-2024' as const,extra:true}
    prepareHostOAuth(pending.project,'google','sca-104-2024')
    const [key,raw]=[...store][0]
    const saved=JSON.parse(raw)
    expect(saved).not.toHaveProperty('draft')
    store.set(key,JSON.stringify({...saved,extra:true,draft:expanded}))
    vi.stubGlobal('location',{href:redirect+'&code=synthetic'})
    captureHostOAuthReturn()
    expect(JSON.parse(store.get(key)!)).toMatchObject({method:saved.method,provider:saved.provider,phase:'returning',previousDraft:true})
    expect(JSON.parse(store.get(key)!)).not.toHaveProperty('project')
    expect(hostOAuthArrival()?.draft).toEqual(draft)
    vi.stubGlobal('location',{href:origin+'/#/cupping'})
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.waiting).toBe(false)
    expect(store.size).toBe(0)
  })
  it('cleans stale entries on unrelated routes but leaves a live redirect alone',()=>{
    const store=storage()
    vi.stubGlobal('location',{href:origin+'/#/journal'})
    prepareHostOAuth(pending.project,'google','sca-104-2024')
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


describe('auth-first storage contract',()=>{
  afterEach(()=>vi.unstubAllGlobals())
  it('stores no room draft on the outbound or returning leg',()=>{
    const store=new Map<string,string>()
    vi.stubGlobal('sessionStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v),removeItem:(k:string)=>store.delete(k)})
    vi.stubGlobal('history',{state:null,replaceState:vi.fn()})
    const method='sca-104-2024'
    prepareHostOAuth(pending.project,'google',method)
    const [key,raw]=[...store][0]
    expect(JSON.parse(raw)).toMatchObject({method,provider:'google',phase:'outbound'})
    expect(JSON.parse(raw)).not.toHaveProperty('draft')
    vi.stubGlobal('location',{href:redirect+'&code=synthetic'})
    captureHostOAuthReturn()
    expect(JSON.parse(store.get(key)!)).toMatchObject({method,phase:'returning'})
    expect(JSON.parse(store.get(key)!)).not.toHaveProperty('draft')
    expect(JSON.parse(store.get(key)!)).not.toHaveProperty('project')
    expect(hostOAuthArrival()).toMatchObject({method,waiting:true})
  })
  it('migrates valid legacy draft into memory only, and reports possible loss on reload',()=>{
    const store=new Map([['bm-room-host-oauth-pending',JSON.stringify({...legacyPending,startedAt:Date.now()})]])
    vi.stubGlobal('sessionStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v),removeItem:(k:string)=>store.delete(k)})
    vi.stubGlobal('history',{state:null,replaceState:vi.fn()})
    vi.stubGlobal('location',{href:redirect+'&code=synthetic'})
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.draft).toEqual(draft)
    expect([...store.values()].join('')).not.toContain('Кения')
    expect([...store.values()].join('')).not.toContain('Ведущий')
    vi.stubGlobal('location',{href:origin+'/#/cupping'})
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.draft).toBeUndefined()
    expect(hostOAuthArrival()?.message).toContain('заново')
  })
})

describe('one-shot and legacy migration boundaries',()=>{
  afterEach(()=>vi.unstubAllGlobals())
  const key='bm-room-host-oauth-pending'
  function stub(storage:Map<string,string>,url:string){
    vi.stubGlobal('sessionStorage',{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)})
    vi.stubGlobal('history',{state:null,replaceState:vi.fn()})
    vi.stubGlobal('location',{href:url})
  }
  it('consumes only the exact project once while the returning marker has no project',()=>{
    const store=new Map<string,string>()
    stub(store,redirect+'&code=synthetic')
    prepareHostOAuth(pending.project,'google','sca-103-2024')
    captureHostOAuthReturn()
    expect(takeHostOAuthCode(pending.project)).toEqual({code:'synthetic',provider:'google'})
    expect(takeHostOAuthCode(pending.project)).toBeUndefined()
    expect(JSON.parse(store.get(key)!)).not.toHaveProperty('project')
    prepareHostOAuth(pending.project,'google','sca-103-2024')
    captureHostOAuthReturn()
    expect(takeHostOAuthCode('https://bbbbbbbbbbbbbbbbbbbb.supabase.co')).toBeUndefined()
    expect(takeHostOAuthCode(pending.project)).toBeUndefined()
  })
  it('cleans legacy free text on unrelated routes and keeps one same-document recovery',()=>{
    const store=new Map([[key,JSON.stringify({...legacyPending,startedAt:Date.now()})]])
    stub(store,origin+'/#/journal')
    captureHostOAuthReturn()
    expect(hostOAuthArrival()).toMatchObject({method:'sca-104-2024',draft,waiting:false,message:expect.stringContaining('не завершён')})
    expect(JSON.parse(store.get(key)!)).toMatchObject({method:'sca-104-2024',phase:'returning',previousDraft:true})
    expect(JSON.parse(store.get(key)!)).not.toHaveProperty('draft')
    expect(JSON.parse(store.get(key)!)).not.toHaveProperty('project')
    stub(store,origin+'/#/journal')
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.draft).toBeUndefined()
    expect(hostOAuthArrival()?.message).toContain('заново')
    stub(store,origin+'/#/cupping')
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.message).toContain('заново')
    expect(store.has(key)).toBe(false)
  })
  it('cleans expired legacy draft, explains its loss and never exchanges',()=>{
    const store=new Map([[key,JSON.stringify(legacyPending)]])
    stub(store,redirect+'&code=synthetic')
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.message).toContain('заново')
    expect(hostOAuthArrival()?.draft).toBeUndefined()
    expect(takeHostOAuthCode(pending.project)).toBeUndefined()
    expect(store.has(key)).toBe(false)
  })
})
