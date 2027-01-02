import {useState} from 'react'
import {readStoredBeans} from '../../storage'
import {readLocalWaterProfiles} from '../../water/profiles'
import {loadProfile} from '../../grinders/profile'
import {stableJson} from '../../sync/merge'
import {checkedContext,type ShotContext} from './shotContext'

function choices(){
  const lots=readStoredBeans().map(({id,name,createdAt,roastDate})=>({id,name,createdAt,roastDate:roastDate||undefined}))
  const waters=readLocalWaterProfiles().profiles.map(({id,name,gh,alkalinity,tds,unit,ghMgKg,alkalinityMgKg})=>
    ({id,name,gh,alkalinity,tds,unit,ghMgKg,alkalinityMgKg}))
  const {grinder,redClix}=loadProfile()
  return {lots,waters,grind:grinder?{grinder,redClix}:undefined}
}
export function verifySelection(c:ShotContext){
  const now=choices()
  if(c.lot&&!now.lots.some(l=>stableJson(l)===stableJson(c.lot))||
     c.water&&!now.waters.some(w=>stableJson(w)===stableJson(c.water))||
     c.grind&&stableJson(now.grind)!==stableJson({...c.grind,setting:undefined}))
    throw Error('Профиль изменился. Открой форму заново и проверь условия.')
}
const empty={lot:'',water:'',useGrinder:false,setting:'',machine:'',basket:'',temperatureC:'',pressureBar:''}
export function useShotFields(){
  const [profiles]=useState(()=>{try{return choices()}catch{return null}})
  const [draft,set]=useState(empty)
  const c:ShotContext={version:1}
  if(draft.lot)c.lot=profiles?.lots.find(l=>l.id===draft.lot)
  if(draft.water)c.water=profiles?.waters.find(w=>w.id===draft.water)
  if(draft.useGrinder&&profiles?.grind)c.grind={...profiles.grind,setting:draft.setting.trim()||undefined}
  for(const k of ['machine','basket'] as const)if(draft[k].trim())c[k]=draft[k].trim()
  for(const k of ['temperatureC','pressureBar'] as const)if(draft[k].trim()){
    const text=draft[k].trim()
    c[k]=/^\d+(?:[.,]\d{1,3})?$/.test(text)?Number(text.replace(',','.')):NaN
  }
  let context:ShotContext|undefined,invalid=false
  try{if(Object.keys(c).length>1)context=checkedContext(c)}catch{invalid=true}
  return {draft,set,profiles,context,invalid}
}
