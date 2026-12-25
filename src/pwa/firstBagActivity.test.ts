import {expect,it,vi} from 'vitest'
import {hasFirstBagDraft,setFirstBagActivity,subscribeFirstBagActivity} from './firstBagActivity'
it('protects each first bag instance and notifies on aggregate state change',()=>{
 const a={},b={};const listener=vi.fn();const stop=subscribeFirstBagActivity(listener)
 try {expect(hasFirstBagDraft()).toBe(false);setFirstBagActivity(a,true);setFirstBagActivity(a,true);setFirstBagActivity(b,true);setFirstBagActivity(a,false);expect(hasFirstBagDraft()).toBe(true);expect(listener).toHaveBeenCalledTimes(1);setFirstBagActivity(b,false);expect(hasFirstBagDraft()).toBe(false);expect(listener).toHaveBeenCalledTimes(2)} finally {stop();setFirstBagActivity(a,false);setFirstBagActivity(b,false)}
})
