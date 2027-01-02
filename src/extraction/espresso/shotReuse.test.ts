import {parseEspressoBackup,wrapEspressoBackup} from './shotBackup'
import {sweetnessPair} from './sweetness'
import {stableJson} from '../../sync/merge'
import {describe,expect,it} from 'vitest'
import {readJournal,appendOutcome,appendShot,type EspressoShotV1} from './shotJournal'
import {pairWitness,type ShotOutcome} from './shotOutcome'
import {type ShotContext} from './shotContext'
import {reviewEspresso} from './review'
import {repeatPrefill,repeatStart,selectShotReuse} from './shotReuse'
const context:ShotContext={version:1,lot:{id:'lot',name:'Кения',createdAt:1,roastDate:'2026-10-10'},
  water:{id:'w',name:'Своя вода',gh:60,alkalinity:30},
  grind:{grinder:{id:'eureka-drogheria',label:'Моя Drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'6.1'},
  machine:'M',basket:'B',temperatureC:93,pressureBar:9}
const source:EspressoShotV1={id:'a',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:33.8,seconds:25,tdsPercent:9.76,context}
const child:EspressoShotV1={id:'b',recordedAt:200,source:'user_reported',doseG:15.5,beverageG:35.4,seconds:25,tdsPercent:9.2,context,
  trialOf:{contract:'espresso-output-v1',shotId:'a',recordedAt:100,expectedOutputG:35.5}}
const outcome=(a:EspressoShotV1,b:EspressoShotV1,sharpness:ShotOutcome['sharpness']='less',pleasant:ShotOutcome['pleasant']='preserved'):ShotOutcome=>
  ({version:1,childId:b.id,pair:pairWitness(a,b)!,goal:'sharp',preparationAndTastingConfirmed:true,onlyOutputChanged:true,sharpness,pleasant})
const withPair=(raw:string|null,a=source,b=child,sharpness:ShotOutcome['sharpness']='less',pleasant:ShotOutcome['pleasant']='preserved')=>
  appendOutcome(appendShot(appendShot(raw,a),b),outcome(a,b,sharpness,pleasant))
const positive=()=>withPair(null)
const select=(raw:string|null,out=35.4,c:ShotContext|undefined=context,dose=15.5,now=400)=>{
  const trial=reviewEspresso({dose:String(dose),beverage:String(out),seconds:'25',tds:'9.2',goal:'sharp',conditions:true,strength:'allow',now})
  if(trial.kind!=='trial')throw Error('expected numerical baseline')
  return selectShotReuse(raw,trial,c,now)
}
describe('espresso personal historical selection is fail closed',()=>{
  it('uses the exact tried actual yield, not the original offered number or another increment',()=>{
    const raw=positive()
    expect(select(raw)).toMatchObject({kind:'candidate',action:'hold',sourceG:33.8,targetG:35.4})
    expect(select(raw,33.8)).toMatchObject({kind:'candidate',action:'repeat',targetG:35.4})
    expect(select(raw,35.5).kind).toBe('blocked')
    expect(select(raw,33.8,context,16).kind).toBe('none')
    expect(select(raw,35.4,context,15.5,200).kind).toBe('blocked')
    expect(select(withPair(null,source,{...child,recordedAt:100})).kind).toBe('blocked')
  })
  it('no stored verdict gives ordinary guidance, not personal memory',()=>{
    expect(select(appendShot(appendShot(null,source),child)).kind).toBe('none')
    expect(select(null).kind).toBe('none')
  })
  it('changed or missing context never matches; missing comparable evidence is control',()=>{
    const raw=positive()
    for(const c of [{...context,lot:{...context.lot!,id:'lot2'}},{...context,water:{...context.water!,gh:80}},
      {...context,grind:{...context.grind!,setting:'6.2'}},{...context,grind:{...context.grind!,grinder:{...context.grind!.grinder,profileId:'01234567-1234-4321-8123-456789abcdee'}}},
      {...context,machine:'X'},{...context,basket:'Y'},{...context,temperatureC:94},{...context,pressureBar:8}]){
      expect(select(raw,33.8,c).kind).toBe('none')
    }
    expect(select(raw,33.8,{version:1,lot:context.lot}).kind).toBe('blocked')
    const trial=reviewEspresso({dose:'15.5',beverage:'33.8',seconds:'25',tds:'9.2',goal:'sharp',conditions:true,strength:'allow',now:400})
    if(trial.kind!=='trial')throw Error('expected trial')
    expect(selectShotReuse(raw,trial,undefined,400).kind).toBe('blocked')
  })
  it('negative verdict and competing target are not advice',()=>{
    for(const sharpness of ['same','more'] as const)expect(select(withPair(null,source,child,sharpness)).kind).toBe('blocked')
    expect(select(withPair(null,source,child,'less','lost')).kind).toBe('blocked')
    const second={...child,id:'b2',beverageG:35.2,recordedAt:250}
    expect(select(withPair(positive(),source,second)).kind).toBe('blocked')
    expect(select(withPair(positive(),source,second,'more')).kind).toBe('blocked')
  })
  it('stale anchors, damaged witness, malformed storage never advise',()=>{
    const original=JSON.parse(positive())
    original.shots[0].seconds=26
    expect(select(JSON.stringify(original)).kind).toBe('blocked')
    expect(select('broken').kind).toBe('blocked')
  })
})

it.each(['-10','24 мкм','24 клика','C40 24 клика','не знаю','примерно 6.1','≈6.1','~ 6.1','6.1?'])('retains legacy facts but never learns from %s',setting=>{
  const c={...context,grind:{...context.grind!,setting}}
  const a={...source,context:c},b={...child,context:c}
  const legacy={...outcome(source,child),pair:stableJson([a,b])}
  const raw=JSON.stringify({version:3,shots:[a,b],outcomes:[legacy]})
  expect(readJournal(raw).outcomes).toEqual([legacy])
  const wire=JSON.stringify({app:'brewmate',version:1,logs:[],recipes:[],beans:[],sessions:[],deleted:{}})
  expect(parseEspressoBackup(wrapEspressoBackup(wire,raw)).espressoShots).toBe(raw)
  expect(sweetnessPair(a,{...a,id:'repeat',recordedAt:300})).not.toBe('ready')
  expect(pairWitness(a,b)).toBeNull()
  expect(select(raw,b.beverageG,c).kind).toBe('blocked')
  expect(()=>appendOutcome(appendShot(appendShot(null,a),b),legacy)).toThrow()
})

it.each([
  ['eureka-drogheria','0',true],['eureka-drogheria','6,1 дел.',true],
  ['eureka-drogheria','6.1 деления',true],['eureka-drogheria','6.1–7',false],
  ['timemore-c3-esp','24 клика',true],['timemore-c3-esp','-10 кликов',false],
  ['timemore-c3-esp','24 мкм',false],['timemore-c3-esp','Comandante 24 клика',false],
] as const)('requires own exact setting %s %s',(id,setting,valid)=>{
  const c={...context,grind:{grinder:{...context.grind!.grinder,id},setting}}
  const a={...source,context:c}
  expect(!!pairWitness(a,{...child,context:c})).toBe(valid)
  expect(sweetnessPair(a,{...a,id:'repeat',recordedAt:300})==='ready').toBe(valid)
})

it('starts only from the selected unambiguous positive pair with the same personal setup',()=>{
  const raw=positive(),pair=pairWitness(source,child)!
  const start=(current:ShotContext,wire=raw)=>repeatStart(wire,child,pair,current,400)
  expect(start(context)).toEqual({doseG:child.doseG,outputG:child.beverageG})
  expect(start({version:1})).toBeNull()
  for(const delta of [{lot:{...context.lot!,id:'different'}},{water:{...context.water!,gh:75}},
    {grind:{...context.grind!,setting:'6.2'}},{grind:{...context.grind!,grinder:{...context.grind!.grinder,profileId:'01234567-1234-4321-8123-456789abcdee'}}},
    {machine:'other'},{basket:'other'},{pressureBar:8},{temperatureC:90}])
    expect(start({...context,...delta})).toBeNull()
  for(const wire of ['broken',withPair(null,source,child,'same'),withPair(null,source,child,'less','lost'),
    withPair(raw,source,{...child,id:'other'}),withPair(null,source,{...child,seconds:30})])
    expect(start(context,wire)).toBeNull()
})

describe('repeat prefill restores only exact saved profiles',()=>{
  const profiles={lots:[context.lot!],waters:[context.water!],grind:{grinder:context.grind!.grinder}}
  it('restores lot, water, physical grinder and exact setting',()=>{
    expect(repeatPrefill({context},profiles)).toEqual({lot:'lot',water:'w',setting:'6.1',
      lotMismatch:false,waterMismatch:false,grinderMismatch:false,settingMismatch:false})
  })
  it('never substitutes changed or removed profiles',()=>{
    expect(repeatPrefill({context},{...profiles,lots:[{...context.lot!,name:'Другой'}]}))
      .toMatchObject({lot:'',lotMismatch:true})
    expect(repeatPrefill({context},{...profiles,lots:[]})).toMatchObject({lot:'',lotMismatch:true})
    expect(repeatPrefill({context},{...profiles,waters:[{...context.water!,gh:80}]}))
      .toMatchObject({water:'',waterMismatch:true})
    expect(repeatPrefill({context},{...profiles,waters:[]})).toMatchObject({water:'',waterMismatch:true})
    expect(repeatPrefill({context},{...profiles,grind:{grinder:{...context.grind!.grinder,profileId:'01234567-1234-4321-8123-456789abcdee'}}}))
      .toMatchObject({setting:'',grinderMismatch:true,settingMismatch:true})
    expect(repeatPrefill({context},undefined)).toEqual({lot:'',water:'',setting:'',
      lotMismatch:true,waterMismatch:true,grinderMismatch:true,settingMismatch:true})
  })
  it('leaves incomplete or approximate settings and missing fields unknown',()=>{
    for(const setting of ['примерно 6.1','≈6.1','6.1?']){
      const c={...context,grind:{...context.grind!,setting}}
      expect(repeatPrefill({context:c},profiles)).toMatchObject({setting:'',settingMismatch:true})
    }
    expect(repeatPrefill({context:{version:1,lot:context.lot}},{lots:[context.lot!]}))
      .toEqual({lot:'lot',water:'',setting:'',lotMismatch:false,waterMismatch:false,grinderMismatch:false,settingMismatch:false})
  })
})
