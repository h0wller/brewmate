import {useEffect,useState} from 'react'
import {ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import {verifySelection} from './useShotFields'
import type {ShotContext} from './shotContext'
import {reuseBlocked,selectShotReuse,type NumericalTrial,type ReuseSelection} from './shotReuse'
import {GRINDER_KEY} from '../../grinders/profile'
import {WATER_KEY} from '../../water/profiles'

type Answer='pending'|'confirmed'|'skip'
type Snapshot={trial:NumericalTrial;context?:ShotContext;raw:string|null|undefined;selection:ReuseSelection;answer:Answer}
const relevantKeys=new Set([ESPRESSO_SHOTS_KEY,GRINDER_KEY,WATER_KEY,'brewmate.beans.v1'])
const changed=()=>reuseBlocked('Журнал эспрессо или условия изменились. Разбери чашку заново; пока не меняй выход.')

function probe(trial:NumericalTrial,context?:ShotContext):Snapshot{
  let raw:string|null|undefined
  let selection:ReuseSelection
  try{
    raw=localStorage.getItem(ESPRESSO_SHOTS_KEY)
    if(context)verifySelection(context)
    selection=selectShotReuse(raw,trial,context,Date.now())
  }catch{selection=changed()}
  return {trial,context,raw,selection,answer:'pending'}
}
function same(a:Snapshot,b:Snapshot){return a.raw===b.raw&&JSON.stringify(a.selection)===JSON.stringify(b.selection)}
function refresh(previous:Snapshot,force=false):Snapshot{
  const next=probe(previous.trial,previous.context)
  if(previous.selection.kind==='blocked')return previous // new explicit analysis required
  if(same(previous,next)&&!force)return previous
  if(previous.selection.kind==='candidate'&&next.selection.kind==='none')return {...next,selection:changed()}
  // A new saved outcome from another workflow must not silently replace
  // advice/linked comparison already in progress.
  if(previous.selection.kind==='none'&&next.selection.kind==='candidate')return {...next,selection:changed()}
  return next
}

export function useShotReuse(){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null)
  useEffect(()=>{
    const onStorage=(event:StorageEvent)=>{if(event.storageArea===localStorage&&(event.key===null||relevantKeys.has(event.key)))setSnapshot(previous=>previous?refresh(previous,true):previous)}
    const onFocus=()=>setSnapshot(previous=>previous?refresh(previous):previous)
    const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)setSnapshot(previous=>previous?refresh(previous,true):previous)}
    window.addEventListener('storage',onStorage);window.addEventListener('focus',onFocus);window.addEventListener('pageshow',onPageShow)
    return ()=>{window.removeEventListener('storage',onStorage);window.removeEventListener('focus',onFocus);window.removeEventListener('pageshow',onPageShow)}
  },[])
  function analyze(trial:NumericalTrial,context?:ShotContext){setSnapshot(probe(trial,context))}
  function clear(){setSnapshot(null)}
  // Same-tab explicit ordinary shot save has no storage event.
  function refreshCurrent(){setSnapshot(previous=>previous?refresh(previous):previous)}
  function answer(value:'confirmed'|'skip'){
    // Re-read storage and live selected profiles on the exact action, not
    // just on the render that displayed the historical cue.
    setSnapshot(previous=>{
      if(!previous||previous.selection.kind!=='candidate')return previous
      const next=refresh(previous)
      return next===previous?{...previous,answer:value}:next
    })
  }
  return {snapshot,analyze,clear,answer,refreshCurrent}
}
