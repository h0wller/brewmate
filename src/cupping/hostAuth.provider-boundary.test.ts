import { expect,test,vi } from 'vitest'
const exchangeCodeForSession=vi.fn()
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({auth:{exchangeCodeForSession}})}))
test('Telegram disabled during the pending redirect cannot exchange its code while Google remains available',async()=>{
  const {captureHostOAuthReturn,hostOAuthArrival}=await import('./hostOAuthReturn')
  const {finishRoomOAuth}=await import('./hostAuth')
  const project='https://aaaaaaaaaaaaaaaaaaaa.supabase.co'
  const draft={method:'sca-104-2024',lots:['Кения'],target:'2',hostTastes:true,participantName:'Ведущий'}
  const store=new Map([['bm-room-host-oauth-pending',JSON.stringify({project,provider:'custom:telegram',startedAt:Date.now(),phase:'outbound',draft})]])
  vi.stubGlobal('sessionStorage',{get length(){return store.size},key:(index:number)=>[...store.keys()][index]??null,getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v),removeItem:(k:string)=>store.delete(k)})
  vi.stubGlobal('location',{href:'https://brewmate.example/?bm_room_host=1&code=synthetic-code'})
  vi.stubGlobal('history',{state:null,replaceState:vi.fn()})
  try {
    exchangeCodeForSession.mockResolvedValue({data:{session:{user:{id:'1',identities:[{provider:'custom:telegram'}]}}},error:null})
    captureHostOAuthReturn()
    expect(hostOAuthArrival()?.draft).toEqual(draft)
    await expect(finishRoomOAuth({url:project,publishableKey:'sb_publishable_TEST_ONLY',selfServiceTelegram:false,selfServiceGoogle:true})).resolves.toBeUndefined()
    expect(exchangeCodeForSession).not.toHaveBeenCalled()
    expect(store.size).toBe(0)
  } finally {vi.unstubAllGlobals()}
})
