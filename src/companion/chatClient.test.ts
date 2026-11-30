import {afterEach,describe,expect,it,vi} from 'vitest'
import {AIError,type AIConfig} from '../ai/client'
import {askCompanionBYOK,askCompanionFree} from './chatClient'
const cfg:AIConfig={provider:'custom',baseUrl:'https://api.example.test/v1',apiKey:'test-key',model:'test-model'}
afterEach(()=>vi.unstubAllGlobals())
describe('Companion chat transport',()=>{
 it('sends history through free server chat',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{const body=JSON.parse(String(init?.body));expect(body).toMatchObject({task:'chat',message:'А если крупнее?',context:'Рецепт V60',history:[{role:'user',content:'Почему кисло?'}]});return new Response(JSON.stringify({result:{reply:'Попробуй один шаг крупнее.'}}),{status:200})}))
  await expect(askCompanionFree('А если крупнее?','Рецепт V60',[{role:'user',content:'Почему кисло?'}])).resolves.toBe('Попробуй один шаг крупнее.')
 })
 it('sets max_tokens and rejects oversized BYOK reply',async()=>{
  let sent:Record<string,unknown>|undefined
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{sent=JSON.parse(String(init?.body));return new Response(JSON.stringify({choices:[{message:{content:'x'.repeat(4001)}}]}),{status:200})}))
  await expect(askCompanionBYOK(cfg,[{role:'system',content:'system'},{role:'user',content:'question'}])).rejects.toMatchObject({kind:'bad'});expect(sent?.max_tokens).toBe(2000)
 })
 it('rejects empty free reply',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({result:{reply:''}}),{status:200})));await expect(askCompanionFree('Вопрос','',[])).rejects.toBeInstanceOf(AIError)})
})
