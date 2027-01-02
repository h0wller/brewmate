import { describe, expect, it } from 'vitest'
import { proposeInCupTasteTrial, type TasteAnswers } from './cupDecision'

const answer = (improve?: TasteAnswers['improve'], clarify?: TasteAnswers['clarify']): TasteAnswers =>
  ({ liked: [], improve, clarify })

describe('optional current cup taste experiment', () => {
  it('requires a current cup even when excess intensity is explicit', () => {
    const strong=Object.freeze(answer('too-strong'))
    expect(proposeInCupTasteTrial(strong)).toEqual({kind:'confirm-cup'})
    expect(proposeInCupTasteTrial(strong, false, false)).toEqual({kind:'confirm-cup'})
    expect(proposeInCupTasteTrial(strong, undefined, true)).toMatchObject({kind:'in-cup',beverageG:100,addedWaterG:5})
    expect(strong).toEqual(answer('too-strong'))
  })
  it('requires explicit overall intensity, never infers it from individual sensory words', () => {
    for (const answers of [answer('sour','sharp'),answer('low-sweetness'),answer('bitter','harsh')]) {
      expect(proposeInCupTasteTrial(answers)).toEqual({kind:'confirm-intensity'})
      expect(proposeInCupTasteTrial(answers,false,true)).toEqual({kind:'confirm-intensity'})
      expect(proposeInCupTasteTrial(answers,true,false)).toEqual({kind:'confirm-cup'})
      const proposal=proposeInCupTasteTrial(answers,true,true)
      expect(proposal).toMatchObject({kind:'in-cup',beverageG:100,addedWaterG:5})
      for(const key of ['field','value','tds','ey']) expect(proposal).not.toHaveProperty(key)
    }
  })
  it('does not suggest dilution for weak drink, unknown goal, soft acidity or dryness', () => {
    for (const answers of [answer(),answer('too-weak'),answer('sour'),answer('sour','soft'),answer('astringent'),answer('bitter','dry')]) {
      expect(proposeInCupTasteTrial(answers,true,true)).toBeUndefined()
    }
  })
})

  it('only Moccamaster dryness offers a separate voluntary concentration comparison',()=>{
    const dry=answer('astringent')
    expect(proposeInCupTasteTrial(dry,undefined,undefined,'moccamaster')).toEqual({kind:'confirm-cup'})
    expect(proposeInCupTasteTrial(dry,undefined,true,'moccamaster')).toEqual({kind:'in-cup',beverageG:100,addedWaterG:15,compare:'сухость и крепость'})
    expect(proposeInCupTasteTrial({...dry,liked:['aroma']},undefined,true,'moccamaster')).toMatchObject({compare:'сухость, крепость и понравившиеся свойства'})
    expect(proposeInCupTasteTrial({...dry,liked:['strength']},true,true,'moccamaster')).toBeUndefined()
    for(const method of ['v60','hario-switch','aero','french'])expect(proposeInCupTasteTrial(dry,true,true,method)).toBeUndefined()
  })
