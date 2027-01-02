import {createContext} from 'react'
import type {ShotContext} from './shotContext'
import type {PairGoal,PreserveChoice} from './goalPair'

// In-memory navigation only. No trialOf, history state or journal fields.
export type RepeatPlan={
  dose:string;output:string;context:ShotContext;goal:PairGoal;preserve:PreserveChoice
  verify:()=>void
}
export const RepeatNavigation=createContext<{plan:RepeatPlan|null;open:(plan:RepeatPlan)=>void}|null>(null)
