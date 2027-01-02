import {test,expect} from 'vitest'
import {append,recover,replay} from './ledger'
const cup={id:'c',beanId:'b',startedAt:1,createdAt:2,doseG:77}
const base=append([],{kind:'open',bag:'a',bean:'b',initialMg:null})
const request={kind:'confirm',bag:'a',revision:0,cup,actualMg:14000} as const
const used=append(base,request)
test('unknown stock stays unknown, exact retry is inert and plan is excluded',()=>{
 expect(replay(used).bags.get('a')?.remainingMg).toBeNull()
 expect(append(used,request)).toBe(used)
 expect(JSON.stringify(used)).not.toContain('doseG')
 expect(append(used,null)).toBe(used)
})
test('same id with a different anchor, wrong bean or dose conflicts',()=>{
 for(const patch of [{startedAt:3},{createdAt:4},{beanId:'x'}])expect(()=>append(used,{...request,cup:{...cup,...patch}})).toThrow()
 for(const actualMg of [0,-1,1.5,NaN,12000])expect(()=>append(used,{...request,actualMg})).toThrow()
})
test('checkpoint preserves local history on absence, older prefix and fork',()=>{
 expect(recover(used,undefined)).toBe(used)
 expect(recover(used,base)).toBe(used)
 expect(recover(base,JSON.parse(JSON.stringify(used)))).toEqual(used)
 expect(()=>recover(used,append(base,{...request,actualMg:13000}))).toThrow()
 expect(()=>recover(base,[...used,request])).toThrow()
})
test('weighing the same balance invalidates stale work',()=>{
 const weigh={kind:'weigh',bag:'a',revision:1,measuredMg:90000} as const
 const measured=append(used,weigh)
 const again=append(measured,{...weigh,revision:2})
 expect(()=>append(again,{...weigh,revision:2})).toThrow()
 expect(()=>append(again,{...request,revision:2,cup:{...cup,id:'new'}})).toThrow()
 expect(append(again,request)).toBe(again)
})
test('strict recovery rejects leaked fields and invalid retries, ignores key order',()=>{
 expect(()=>recover(base,[...base,request])).toThrow()
 expect(()=>append(used,{...request,revision:-3})).toThrow()
 const opening={kind:'open' as const,bag:'a',bean:'b',initialMg:20000}
 const history=append([],opening)
 opening.initialMg=15000
 expect(replay(history).bags.get('a')?.remainingMg).toBe(20000)
 expect(recover(base,[{bean:'b',initialMg:null,kind:'open',bag:'a'}])).toBe(base)
})

test('shot and cup IDs are independent, one immutable charge per shot across bags',()=>{
 const charge={kind:'espresso',bag:'a',revision:1,shotId:cup.id,recordedAt:20,bean:'b',lotCreatedAt:2,actualMg:18000} as const
 const both=append(used,{kind:'open',bag:'second',bean:'b',initialMg:30000})
 const charged=append(both,charge)
 expect(()=>append(charged,{...charge,revision:2,shotId:'next',lotCreatedAt:3})).toThrow()
 expect(append(charged,charge)).toBe(charged)
 expect(replay(charged).cups.size).toBe(1)
 expect(replay(charged).shots.size).toBe(1)
 for(const patch of [{bag:'second',revision:0},{actualMg:17000},{recordedAt:21},{lotCreatedAt:3}]){
   expect(()=>append(charged,{...charge,...patch})).toThrow()
 }
 expect(()=>append(both,{...charge,bag:'second',revision:0,actualMg:31000})).toThrow()
 expect(()=>append(both,{...charge,revision:0})).toThrow()
})
