import {useEffect,useState} from 'react'
import {readEspressoShots,ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import type {EspressoShotV1} from './shotJournal'
export type EspressoJournalState={shots:EspressoShotV1[];unreadable:boolean}
function read():EspressoJournalState{
  if(typeof window==='undefined')return {shots:[],unreadable:false}
  try{return {shots:readEspressoShots(),unreadable:false}}
  catch{return {shots:[],unreadable:true}}
}
export function useEspressoJournal(){
  const [state,setState]=useState(read)
  useEffect(()=>{
    const refresh=()=>setState(read())
    const changed=(event:StorageEvent)=>{if(event.key===null||event.key===ESPRESSO_SHOTS_KEY)refresh()}
    window.addEventListener('storage',changed);window.addEventListener('focus',refresh)
    return ()=>{window.removeEventListener('storage',changed);window.removeEventListener('focus',refresh)}
  },[])
  return state
}
