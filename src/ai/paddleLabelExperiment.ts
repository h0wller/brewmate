import { geometryStudy, selectedTitleLine, parseExperimentalElevation, type ReadLine, type Proposal } from './geometryStudy'
import type { PackageLabel } from './packageLabel'

type ScanResult = { image: {width:number;height:number}; items:ReadLine[] }
type Runtime = {scan:(photo:File,signal:AbortSignal)=>Promise<ScanResult>}
export type ExperimentalField = 'name'|'origin'|'variety'|'process'|'roastDate'|'elevationM'|'roastLevel'|'notes'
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
// Keep the original OCR text for review. A list fragment is not a variety,
// even when the final separator is followed by OCR punctuation.
function completeVariety(value:string) {
  if(value.length>140 || /[\r\n]/u.test(value)) return false
  const missing=/^(?:unknown|unspecified|not (?:known|specified|listed|available|provided)|n\/?a|none|неизвестн(?:о|а|ый|ая|ы)?|не указан[аоы]?|нет(?: данных| информации)?)\.?$/iu
  if(missing.test(value) || /(?:^|[,;/+&])\s*n\s*\/\s*a\.?\s*(?:$|[,;/+&])/iu.test(value)) return false
  return value.split(/[,;/+&]/u).every(item=>{
    const part=item.trim()
    if(/^\d+\s*(?:г|кг|гр|g|kg|oz)\.?$/iu.test(part)) return false
    if(/^74\d{3}$/u.test(part)) return true
    return /\p{L}/u.test(part) && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .'’()-]*$/u.test(part) &&
      !/(?:[-.]\s*[.]|[-(]|(?:^|\s)(?:и|или|and|or)\.?)$/iu.test(part) && !missing.test(part)
  })
}

// Bound the quadratic geometry pass and retained OCR review text. Reject the
// whole exceptional scan rather than silently dropping a possibly conflicting
// field from a truncated result. This is a pilot budget, not peak RAM proof.
const MAX_LINES=256, MAX_LINE_CHARS=512, MAX_TEXT_CHARS=16000
function assertOutputBudget(result:ScanResult) {
  if(!Array.isArray(result.items)||result.items.length>MAX_LINES)throw new Error('OCR output exceeds pilot budget')
  let chars=0
  for(const row of result.items){
    if(typeof row?.text!=='string'||row.text.length>MAX_LINE_CHARS||(chars+=row.text.length)>MAX_TEXT_CHARS)throw new Error('OCR output exceeds pilot budget')
  }
}
export function collectExperimentalChoices(result:ScanResult,titleOnly=false):ExperimentalChoice[] {
  assertOutputBudget(result)
  const frame={id:'selected-photo',...result.image}
  const g=geometryStudy(result.items,frame)
  if(titleOnly){const selected=selectedTitleLine(result.items,frame);return selected?[{field:'name',literal:selected.value,evidence:selected.evidence[0].text,patch:{name:selected.value}}]:[]}
  const convert=(field:ExperimentalField,p:Proposal):ExperimentalChoice=>{
    const literal=p.value
    let patch:Partial<PackageLabel>|undefined
    if(p.status==='candidate'||field==='name'&&p.reasons.length===1&&p.reasons[0]==='weak-heading-context') {
      if(field==='name'&&literal.length<=120) patch={name:literal}
      if(field==='origin') patch={origin:literal}
      if(field==='variety'&&completeVariety(literal)) patch={variety:literal}
      if(field==='roastDate') patch={roastDate:literal}
      if(field==='notes') patch={notes:literal}
      if(field==='roastLevel') {const roast=/^(?:light|светлая)$/iu.test(literal)?'light':/^(?:medium|средняя)$/iu.test(literal)?'medium':/^(?:dark|т[её]мная)$/iu.test(literal)?'dark':undefined;if(roast)patch={roastLevel:roast}}
      if(field==='process') {
        const key=literal.toLowerCase()
        const literalBase=key.match(/^natural(?:\s+without\s+(?:natural|artificial)\s+flavou?r(?:s|ings)?|;\s*flavou?rs?\s*:\s*[\p{L}][\p{L} ,.-]*)$/u)
        const process=Object.hasOwn(processNames,key) ? processNames[key] : literalBase ? 'natural' : undefined
        if(process) patch={process}
      }
      if(field==='elevationM') {const elevationM=parseExperimentalElevation(literal);if(elevationM)patch={elevationM}}
    }
    return {field,literal,evidence:p.evidence.map(line=>line.text).join('\n'),patch}
  }
  return ([['name',g.titles],['origin',g.origins],['variety',g.varieties],['process',g.processes],['roastDate',g.dates],['elevationM',g.elevations],['roastLevel',g.roastLevels],['notes',g.tastingNotes]] as const).flatMap(([field,ps])=>ps.map(p=>convert(field,p))).concat(g.regions.map(p=>({...convert('origin',p),originKind:'region' as const})))
}
/** Same photo and same crop only. A second reading can add evidence, but
 * competing values or an ambiguous repeated row must remain review-only. */
export function mergePaddleChoices(prior:readonly ExperimentalChoice[],next:readonly ExperimentalChoice[]):ExperimentalChoice[] {
  const fields=new Map<ExperimentalField,Map<string,ExperimentalChoice>>()
  for(const choice of [...prior,...next]) {
    const group=fields.get(choice.field)??new Map<string,ExperimentalChoice>()
    fields.set(choice.field,group)
    const key=(choice.originKind??'')+'\0'+choice.literal.normalize('NFC').toLowerCase()
    const previous=group.get(key)
    group.set(key,previous?{...previous,evidence:previous.evidence===choice.evidence?previous.evidence:(previous.evidence+'\n'+choice.evidence).slice(0,8000),patch:previous.patch&&choice.patch?previous.patch:undefined}:choice)
  }
  return [...fields.values()].flatMap(group=>[...group.values()].map(choice=>group.size===1?choice:{...choice,patch:undefined}))
}
export async function scanExperimentalLabel(photo:File,signal:AbortSignal,titleOnly=false) {
  if(signal.aborted)throw signal.reason
  const controller=new AbortController()
  const abort=()=>controller.abort(signal.reason)
  signal.addEventListener('abort',abort,{once:true})
  const timeout=setTimeout(()=>controller.abort(new DOMException('OCR timeout','TimeoutError')),60_000)
  let reject!: (e:unknown)=>void
  const stopped=new Promise<never>((_,r)=>{reject=r})
  controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true})
  try{
    const path='/local-ocr/paddle-rd-v4/runtime.js'
    const runtime:Runtime=await Promise.race([import(/* @vite-ignore */ path),stopped])
    if(controller.signal.aborted)throw controller.signal.reason
    const result=await Promise.race([runtime.scan(photo,controller.signal),stopped])
    return {choices:collectExperimentalChoices(result,titleOnly),text:result.items.map(line=>line.text).join('\n').slice(0,8000)}
  } finally {clearTimeout(timeout);signal.removeEventListener('abort',abort)}
}
