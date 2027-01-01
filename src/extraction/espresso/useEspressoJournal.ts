import {useEffect,useState} from 'react'
import {ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import {readJournal} from './shotJournal'
export type EspressoJournalState=ReturnType<typeof useEspressoJournal>
type Snapshot=ReturnType<typeof readJournal>&{unreadable:boolean;checkedAt:number}
function read():Snapshot{
  const checkedAt=Date.now()
  if(typeof window==='undefined')return {shots:[],outcomes:[],goalObservations:[],grindObservations:[],unreadable:false,checkedAt}
  try{return {...readJournal(localStorage.getItem(ESPRESSO_SHOTS_KEY)),unreadable:false,checkedAt}}
  catch{return {shots:[],outcomes:[],goalObservations:[],grindObservations:[],unreadable:true,checkedAt}}
}
export function useEspressoJournal(){
  const [state,setState]=useState(read)
  useEffect(()=>{
    const refresh=()=>setState(read())
    const changed=(event:StorageEvent)=>{if(event.key===null||event.key===ESPRESSO_SHOTS_KEY)refresh()}
    window.addEventListener('storage',changed);window.addEventListener('focus',refresh)
    return ()=>{window.removeEventListener('storage',changed);window.removeEventListener('focus',refresh)}
  },[])
  return {...state,refresh:()=>setState(read())}
}
