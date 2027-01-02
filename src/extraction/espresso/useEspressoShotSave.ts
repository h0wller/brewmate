import {useShotFields,verifySelection} from './useShotFields'
import {useRef,useState} from 'react'
import {uid} from '../../storage'
import {prepareShot,type EspressoShotV1} from './shotJournal'
import {ESPRESSO_SHOTS_KEY,saveEspressoShot} from './shotJournalStorage'

type Facts={dose:string;beverage:string;seconds:string;tds:string}
type Draft={key:string;shot:EspressoShotV1}
type State={key:string;shot?:EspressoShotV1;error?:string}
/** The ID and recordedAt belong to the explicit save intent; exact retries
 * keep both. Changing a factual value creates a new intent only on Save. */
export function useEspressoShotSave(facts:Facts,trialOf?:EspressoShotV1['trialOf']){
  const fields=useShotFields()
  let key:string|null=null
  try{if(!fields.invalid)key=JSON.stringify(prepareShot(facts,'draft',0,trialOf,fields.context))}catch{/* incomplete facts */}
  const intent=useRef<Draft|null>(null)
  const pending=useRef(false)
  const [busy,setBusy]=useState(false)
  const [state,setState]=useState<State|null>(null)
  const current=state?.key===key?state:null
  async function save(verifyPlan?:()=>void){
    if(key===null||pending.current||current?.shot)return
    pending.current=true;setBusy(true)
    try{
      const draft=intent.current?.key===key?intent.current:{key,shot:prepareShot(facts,uid(),Date.now(),trialOf,fields.context)}
      intent.current=draft
      const expectedRaw=localStorage.getItem(ESPRESSO_SHOTS_KEY)
      await saveEspressoShot(draft.shot,expectedRaw,()=>{verifyPlan?.();if(fields.context)verifySelection(fields.context)})
      setState({key,shot:draft.shot})
    }catch(error){setState({key,error:error instanceof Error?error.message:'Сохранение не подтверждено.'})}
    finally{pending.current=false;setBusy(false)}
  }
  return {fields,canSave:key!==null,busy,saved:current?.shot??null,error:current?.error??null,save}
}
