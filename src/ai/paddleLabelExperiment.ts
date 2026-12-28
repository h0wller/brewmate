import { readProcessLabelText } from '../beans/processLabel'
import { geometryStudy, parseExperimentalElevation, type ReadLine, type Proposal } from './geometryStudy'
import type { PackageLabel } from './packageLabel'

type ScanResult = { image: {width:number;height:number}; items:ReadLine[] }
type Runtime = {scan:(photo:File,signal:AbortSignal)=>Promise<ScanResult>}
export type ExperimentalField = 'name'|'origin'|'variety'|'process'|'processLabelText'|'roastDate'|'elevationM'
export type ExperimentalChoice = { field:ExperimentalField; originKind?:'region'; literal:string; evidence:string; patch?:Partial<PackageLabel> }
const processNames:Record<string,PackageLabel['process']> = {
  'natural':'natural','натуральная':'natural','натуральный':'natural','natural process':'natural',
  'washed':'washed','мытая':'washed','мытый':'washed','fully washed':'washed','washed process':'washed',
  'natural anaerobic':'natural-anaerobic','natural-anaerobic':'natural-anaerobic','натуральная анаэробная':'natural-anaerobic',
  'washed anaerobic':'washed-anaerobic','washed-anaerobic':'washed-anaerobic','мытая анаэробная':'washed-anaerobic',
  'honey':'honey','хани':'honey','honey process':'honey',
  'anaerobic':'anaerobic','anaerobic fermentation':'anaerobic','анаэробная':'anaerobic','анаэробная ферментация':'anaerobic',
  'honey anaerobic':'honey-anaerobic','honey-anaerobic':'honey-anaerobic','хани с анаэробной ферментацией':'honey-anaerobic',
  'wet-hull':'wet-hull','wet hull':'wet-hull','wet-hulled':'wet-hull','wet hulled':'wet-hull','вет-халл':'wet-hull',
  'experimental':'experimental','экспериментальная':'experimental','infused':'infused','инфьюз':'infused',
}
export function collectExperimentalChoices(result:ScanResult):ExperimentalChoice[] {
  const g=geometryStudy(result.items,{id:'selected-photo',...result.image})
  const processHeading=/^(?:process(?:ing)?|обработка|способ обработки)\s*[:：]\s*/iu
  const rawProcessClaims=result.items.filter(line=>processHeading.test(line.text.trim()))
  const convert=(field:ExperimentalField,p:Proposal):ExperimentalChoice=>{
    const literal=p.value
    let patch:Partial<PackageLabel>|undefined
    if(p.status==='candidate') {
      if(field==='name'&&literal.length<=120) patch={name:literal}
      if(field==='origin') patch={origin:literal}
      if(field==='variety'&&literal.length<=140) patch={variety:literal}
      if(field==='roastDate') patch={roastDate:literal}
      if(field==='process') {
        const process=Object.hasOwn(processNames,literal.toLowerCase()) ? processNames[literal.toLowerCase()] : undefined
        if(process) patch={process}
        else if(p.evidence.length===1 && rawProcessClaims.length===1 && p.evidence[0]===rawProcessClaims[0] &&
          p.evidence[0].text.trim().replace(processHeading,'')===literal && readProcessLabelText(literal)) {
          field='processLabelText'; patch={processLabelText:literal}
        }
      }
      if(field==='elevationM') {const elevationM=parseExperimentalElevation(literal);if(elevationM)patch={elevationM}}
    }
    return {field,literal,evidence:p.evidence.map(line=>line.text).join('\n'),patch}
  }
  return ([['name',g.titles],['origin',g.origins],['variety',g.varieties],['process',g.processes],['roastDate',g.dates],['elevationM',g.elevations]] as const).flatMap(([field,ps])=>ps.map(p=>convert(field,p))).concat(g.regions.map(p=>({...convert('origin',p),originKind:'region' as const})))
}
export async function scanExperimentalLabel(photo:File,signal:AbortSignal) {
  if(signal.aborted)throw signal.reason
  const controller=new AbortController()
  const abort=()=>controller.abort(signal.reason)
  signal.addEventListener('abort',abort,{once:true})
  const timeout=setTimeout(()=>controller.abort(new DOMException('OCR timeout','TimeoutError')),60_000)
  let reject!: (e:unknown)=>void
  const stopped=new Promise<never>((_,r)=>{reject=r})
  controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true})
  try{
    const path='/local-ocr/paddle-rd-v1/runtime.js'
    const runtime:Runtime=await Promise.race([import(/* @vite-ignore */ path),stopped])
    if(controller.signal.aborted)throw controller.signal.reason
    const result=await Promise.race([runtime.scan(photo,controller.signal),stopped])
    return {choices:collectExperimentalChoices(result),text:result.items.map(line=>line.text).join('\n').slice(0,8000)}
  } finally {clearTimeout(timeout);signal.removeEventListener('abort',abort)}
}
