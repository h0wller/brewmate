import {describe,expect,it} from 'vitest'
import {excludedTdsNotice} from './tdsExclusion'

const input={goal:'bitter' as const,kind:'control' as const,tds:'',excluded:false,beverage:'42'}

describe('espresso excluded TDS notice',()=>{
  it('is neutral when TDS was initially empty',()=>{
    expect(excludedTdsNotice(input)).toEqual({text:'TDS не указан',replacesAdvice:false})
  })
  it('confirms exclusion without EY and uses the actual output only',()=>{
    expect(excludedTdsNotice({...input,excluded:true})).toEqual({
      text:'Спорный TDS исключён: EY не рассчитан. Повтори выход 42 г, если можешь воспроизвести условия, и сравни горечь при похожей температуре. TDS не обязателен.',
      replacesAdvice:true,
    })
    expect(excludedTdsNotice({...input,excluded:true,beverage:'42,5'})?.text).toContain('выход 42,5 г')
    const missing=excludedTdsNotice({...input,excluded:true,beverage:''})!
    expect(missing.text).toContain('Повтори выход, если можешь воспроизвести условия')
    expect(missing.text).not.toMatch(/\d/)
  })
  it('does not invent a number, ratio or EY and only applies to bitter control with empty TDS',()=>{
    const excluded=excludedTdsNotice({...input,excluded:true})!
    expect(excluded).not.toHaveProperty('ratio')
    expect(excluded).not.toHaveProperty('ey')
    expect(excluded.text).not.toContain('9,4')
    expect(excludedTdsNotice({...input,goal:'sharp'})).toBeNull()
    expect(excludedTdsNotice({...input,goal:'unknown'})).toBeNull()
    expect(excludedTdsNotice({...input,kind:'trial'})).toBeNull()
    expect(excludedTdsNotice({...input,kind:'measure'})).toBeNull()
    expect(excludedTdsNotice({...input,tds:'9,4'})).toBeNull()
    expect(excludedTdsNotice({...input,excluded:true,tds:'9,4'})).toBeNull()
  })
})
