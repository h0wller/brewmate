import {AIError,parseProxyResponse} from '../ai/client'
import type {AIConfig} from '../ai/client'
import {limitCompanionHistory,toRemoteHistory,MAX_COMPANION_MESSAGE_CHARS} from './chat'
import type {CompanionChatMessage,CompanionUiMessage} from './chat'
export const MAX_COMPANION_REPLY_CHARS=4_000
const MAX_PROVIDER_RESPONSE_CHARS=64_000
const MAX_COMPLETION_TOKENS=2_000
async function readJsonResponse(res:Response):Promise<unknown>{const raw=await res.text();if(raw.length>MAX_PROVIDER_RESPONSE_CHARS)throw new AIError('bad','Ответ AI превысил допустимый размер.');try{return JSON.parse(raw)}catch{throw new AIError('bad','AI вернул некорректный ответ.')}}
export async function askCompanionFree(message:string,context:string,messages:CompanionUiMessage[]):Promise<string>{
 let res:Response
 try{res=await fetch('/api/vision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({task:'chat',message,context:context.slice(0,MAX_COMPANION_MESSAGE_CHARS),history:limitCompanionHistory(toRemoteHistory(messages))})})}catch{throw new AIError('network','Нет связи с сервером. Проверь интернет и попробуй ещё раз.')}
 const body=await readJsonResponse(res).catch(()=>null),result=parseProxyResponse(res.status,body) as {reply?:unknown}
 if(result&&typeof result.reply==='string'&&result.reply.trim()&&result.reply.trim().length<=MAX_COMPANION_REPLY_CHARS)return result.reply.trim()
 throw new AIError('bad','Компаньон вернул пустой или слишком длинный ответ.')
}
export async function askCompanionBYOK(cfg:AIConfig,messages:CompanionChatMessage[]):Promise<string>{
 let res:Response
 try{res=await fetch(cfg.baseUrl.replace(/\/$/,'')+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.apiKey},body:JSON.stringify({model:cfg.model,temperature:0.5,max_tokens:MAX_COMPLETION_TOKENS,messages})})}catch{throw new AIError('network','Нет связи с AI-провайдером. Проверь интернет и попробуй ещё раз.')}
 if(!res.ok){const errorText=await res.text();if(errorText.length>MAX_PROVIDER_RESPONSE_CHARS)throw new AIError('bad','Ответ AI превысил допустимый размер.');throw new Error('AI '+res.status+': '+errorText.slice(0,200))}
 const data=await readJsonResponse(res) as {choices?:{message?:{content?:unknown}}[]},reply=data.choices?.[0]?.message?.content
 if(typeof reply!=='string'||!reply.trim()||reply.trim().length>MAX_COMPANION_REPLY_CHARS)throw new AIError('bad','Ответ AI пустой или превышает лимит 4 000 символов.')
 return reply.trim()
}
