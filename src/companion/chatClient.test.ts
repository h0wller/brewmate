import {afterEach,describe,expect,it,vi} from 'vitest'
import {AIError,type AIConfig} from '../ai/client'
import {buildCompanionMessages} from './chat'
import {askCompanionBYOK,askCompanionFree} from './chatClient'
const cfg:AIConfig={provider:'custom',baseUrl:'https://api.example.test/v1',apiKey:'test-key',model:'test-model'}
afterEach(()=>vi.unstubAllGlobals())
describe('Companion chat transport',()=>{
 it('sends history through free server chat',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{const body=JSON.parse(String(init?.body));expect(body).toMatchObject({task:'chat',message:'А если крупнее?',context:'Рецепт V60',history:[{role:'user',content:'Почему кисло?'}]});return new Response(JSON.stringify({result:{reply:'Попробуй один шаг крупнее.'}}),{status:200})}))
  await expect(askCompanionFree('А если крупнее?','Рецепт V60',[{role:'user',text:'Почему кисло?'}])).resolves.toBe('Попробуй один шаг крупнее.')
 })
 it('sets max_tokens and rejects oversized BYOK reply',async()=>{
  let sent:Record<string,unknown>|undefined
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{sent=JSON.parse(String(init?.body));return new Response(JSON.stringify({choices:[{message:{content:'x'.repeat(4001)}}]}),{status:200})}))
  await expect(askCompanionBYOK(cfg,[{role:'system',content:'system'},{role:'user',content:'question'}])).rejects.toMatchObject({kind:'bad'});expect(sent?.max_tokens).toBe(2000)
 })
 it('rejects empty free reply',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({result:{reply:''}}),{status:200})));await expect(askCompanionFree('Вопрос','',[])).rejects.toBeInstanceOf(AIError)})
 it('never forwards local scenario advice in either transport',async()=>{
  const local='Ручное предсмачивание в этом плане: 35 с.'
  const ui=[{role:'assistant' as const,text:local,localOnly:true},{role:'user' as const,text:'Почему кисло?'}]
  let freeBody:Record<string,unknown>={}
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{freeBody=JSON.parse(String(init?.body));return new Response(JSON.stringify({result:{reply:'ok'}}),{status:200})}))
  await askCompanionFree('Дальше?','',ui)
  expect(JSON.stringify(freeBody)).not.toContain(local);expect(freeBody.history).toEqual([{role:'user',content:'Почему кисло?'}])
  let byokBody=''
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{byokBody=String(init?.body);return new Response(JSON.stringify({choices:[{message:{content:'ok'}}]}),{status:200})}))
  await askCompanionBYOK(cfg,buildCompanionMessages('',ui,'Дальше?'))
  expect(byokBody).not.toContain(local)
  expect(JSON.parse(byokBody).messages.slice(1)).toEqual([{role:'user',content:'Почему кисло?'},{role:'user',content:'Дальше?'}])
 })
})
