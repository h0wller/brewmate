import {expect,it} from 'vitest'
import {trialCheck} from './shotOutcome'

it('checks both sensory goals and never recommends a further increment',()=>{
  for(const sharpness of ['less','same','more'] as const){
    const lost=trialCheck({sharpness,pleasant:'lost'})
    expect(lost).toContain('вернулся ли приятный вкус')
    expect(lost).toContain('не увеличивай выход')
    const preserved=trialCheck({sharpness,pleasant:'preserved'})
    expect(preserved).toContain(sharpness==='less'?'сохранился приятный вкус':'не увеличивай выход')
    expect(preserved+lost).not.toMatch(/\d/)
  }
})

for(const sharpness of ['less','same','more'] as const)
  for(const pleasant of ['preserved','lost'] as const)
    it('asks independently about both properties: '+sharpness+' / '+pleasant,()=>{
      const check=trialCheck({sharpness,pleasant})
      expect(check).toMatch(/резкости\?/)
      expect(check).toMatch(/приятный вкус\?/)
      expect(check).not.toMatch(/\d/)
    })
