import {describe,expect,it} from 'vitest'
import {canOpenGuidedTrial} from './cupDecision'
describe('local guided trial intent',()=>{
 it('does not need a persisted choice but refuses no-repeat and unreadable',()=>{
  expect([null,'Доработать','Повторить'].map(choice=>canOpenGuidedTrial(choice as Parameters<typeof canOpenGuidedTrial>[0]))).toEqual([true,true,true])
  expect(canOpenGuidedTrial('Не повторять')).toBe(false)
  expect(canOpenGuidedTrial(undefined)).toBe(false)
 })
})
