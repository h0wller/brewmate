import { isKnownCoffeeRegion, localLabelOriginChoices } from './localLabelText'
import { readBeanElevation, parseBeanElevation } from '../beans/beanFacts'
export interface ReadLine { readonly text:string; readonly poly:readonly (readonly number[])[]; readonly score:number }
export interface Frame { readonly id:string;readonly width:number;readonly height:number }
export interface Proposal { readonly value:string;readonly evidence:readonly ReadLine[];readonly status:'candidate'|'ambiguous';readonly reasons:readonly string[] }
const anchor=/^(?:coffee name|name|название|origin|country|region|страна|регион|происхождение|variety|сорт|разновидность|processing?|обработка|способ обработки|altitude|elevation|высота|roast(?: level)?|степень обжарки|обжарка|дата|(?:tasting )?notes|дескрипторы|заметки|букет|состав)\s*[:：]/iu
const service=/^(?:specialty coffee|filter coffee|coffee beans|кофе натуральный|обжарен|roasted|notes|tasting notes|тело|кислотность|горечь|aroma|body|acidity|bitterness)(?!\p{L})/iu
const notTitle=/(?:^|[^\p{L}])(?:natural|washed|honey|анаэробн\p{L}*|натуральн\p{L}*|мыт\p{L}*|filter|обжар\p{L}*)(?!\p{L})|\d+\s*(?:г|g|kg|кг|oz)(?!\p{L})/iu
const packagingOnly=/^(?:roast level|(?:light|medium|dark) roast|100\s*%\s*(?:arabica|robusta))$/iu
const modifier=/^(?:anaerobic|анаэробн(?:ая|ый|ое))$/iu
// A named month removes the day/month ambiguity of numeric slash notation.
// Some date stamps print two day digits separately; join only those digits
// inside this exact month/day/year grammar, never OCR letter substitutions.
const bareRoastDate=/^(?:roast(?:ed)? date|roasted on|дата\s+(?:изготовления\s*\/\s*)?обжарки)\s*[:：]?$/iu
const roastDateClaim=/^\s*(?:roast(?:ed)? date|roasted on|дата\s+(?:изготовления\s*\/\s*)?обжарки)(?=\s|[:：]|$)/iu
// Only explicit inline altitude claims get the expanded grammar. Preserve the
// original text as evidence and validate the numeric result against beanFacts.
const labelledElevation=/^(?:высота(?: выращивания)?|altitude|elevation)[ \t]*[:：][ \t]*/iu
const elevationNumber=String.raw`(?:[1-9]\d{0,2}(?:[, ]\d{3})|\d{3,4})`
const explicitElevationValue=new RegExp(String.raw`^(${elevationNumber})(?:\s*(?:[-–—]|to|до)\s*(${elevationNumber}))?\s*(?:m|м|masl|meters|metres|мнум|м\.н\.у\.м\.?)$`,'iu')
export function parseExperimentalElevation(literal:string){
 if(!labelledElevation.test(literal))return parseBeanElevation(literal.replace(/^высота\s*[:：]?\s*|^(?:altitude|elevation)\s*[:：]?\s*/iu,'').replace(/\s*(?:масл|masl|мнум|м\.н\.у\.м\.?|м|m)$/iu,''))
 if(/[\r\n]/u.test(literal))return undefined
 const value=literal.replace(labelledElevation,'')
 // In the Russian decimal-comma notation the same token is ambiguous; use
 // the unambiguous space-group or a plain integer instead.
 if(/^высота/iu.test(literal)&&value.includes(','))return undefined
 const m=value.match(explicitElevationValue)
 if(!m)return undefined
 const n=(v:string)=>Number(v.replace(/[, ]/gu,''))
 const min=n(m[1]),max=n(m[2]??m[1])
 return min>0?readBeanElevation({min,max}):undefined
}
const months=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC']
function namedMonthDate(s:string){
 const m=s.trim().match(/^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+(\d{1,2}|\d\s+\d)\s+(\d{4})$/iu)
 if(!m)return
 return m[3]+'-'+String(months.indexOf(m[1].toUpperCase())+1).padStart(2,'0')+'-'+m[2].replace(/\s+/gu,'').padStart(2,'0')
}
function calendarReason(value:string){
 const d=new Date(value+'T00:00:00Z')
 return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value?[]:['invalid-calendar']
}

const mixed=(s:string)=>s.split(/\s+/u).some(t=>/\p{Script=Cyrillic}/u.test(t)&&/\p{Script=Latin}/u.test(t))
function box(poly:readonly (readonly number[])[],angle=0) {
 const c=Math.cos(angle),s=Math.sin(angle),p=poly.map(([x,y])=>[x*c+y*s,-x*s+y*c])
 return {left:Math.min(...p.map(a=>a[0])),right:Math.max(...p.map(a=>a[0])),top:Math.min(...p.map(a=>a[1])),bottom:Math.max(...p.map(a=>a[1]))}
}
function valid(x:ReadLine,f:Frame) {
 if(x.poly.length!==4||!x.poly.every(p=>p.length===2&&p.every(Number.isFinite)&&p[0]>=0&&p[0]<=f.width&&p[1]>=0&&p[1]<=f.height)||!Number.isFinite(x.score)||x.score<0||x.score>1||!x.text.trim())return false
 // Paddle polygons are ordered clockwise. Reject crossings, repeated points, and degenerate quadrilaterals.
 return x.poly.every((p,i)=>{const a=x.poly[(i+1)%4],b=x.poly[(i+2)%4];return (a[0]-p[0])*(b[1]-a[1])-(a[1]-p[1])*(b[0]-a[0])>1e-6})
}
const direction=(a:ReadLine)=>Math.atan2(a.poly[1][1]-a.poly[0][1],a.poly[1][0]-a.poly[0][0])
function adjacent(lines:ReadLine[],a:ReadLine,mode:'same-left'|'center'|'overlap',minRatio=.55) {
 const angle=direction(a),x=box(a.poly,angle),h=x.bottom-x.top
 const found=lines.flatMap(b=>{
  if(b===a)return []
  const diff=direction(b)-angle,delta=Math.abs(Math.atan2(Math.sin(diff),Math.cos(diff)))
  // Do not join inverted or almost vertical rows with upright reading.
  if(delta>Math.PI/18||Math.abs(angle)>Math.PI/6)return []
  const y=box(b.poly,angle),hh=y.bottom-y.top,gap=y.top-x.bottom,overlap=Math.max(0,Math.min(x.right,y.right)-Math.max(x.left,y.left))
  if(h<=0||hh<=0||hh/h<minRatio||hh/h>1.8||gap<-.25*h||gap>Math.max(h,hh)||overlap<.5*Math.min(x.right-x.left,y.right-y.left))return []
  const aligned=mode==='overlap'||(mode==='same-left'?Math.abs(x.left-y.left)<=Math.max(h,hh):Math.abs((x.left+x.right-y.left-y.right)/2)<=Math.max(h,hh))
  return aligned?[{b,y,hh}]:[]
 }).sort((a,b)=>a.y.top-b.y.top)
 return found
}
function band(lines:ReadLine[],a:ReadLine,mode:'same-left'|'center'|'overlap',minRatio=.55){const f=adjacent(lines,a,mode,minRatio);return f.filter(x=>Math.abs(x.y.top-f[0].y.top)<.55*f[0].hh).map(x=>x.b)}
function next(lines:ReadLine[],a:ReadLine,mode:'same-left'|'center'){const f=band(lines,a,mode);return f.length===1?f[0]:undefined}
const plainCountry=(s:string)=>localLabelOriginChoices(s).some(x=>x.value.toLowerCase()===s.toLowerCase())
function countryPrefix(s:string){const w=s.trim().split(/\s+/u);for(let n=1;n<Math.min(4,w.length);n++)if(plainCountry(w.slice(0,n).join(' ')))return true;return false}
function titleBit(s:string){return s.length<=120&&/\p{L}/u.test(s)&&!anchor.test(s)&&!service.test(s)&&!notTitle.test(s)&&!/[0-9]{4}/u.test(s)}
// A demonym is evidence of a possible title only under an explicit category
// heading. It does not assert an origin or autocorrect the literal OCR text.
const singleOrigin=/^single origin\s*[:：]?$/iu
function demonymTitle(s:string){
 const word=s.trim().split(/\s+/u)[0]
 return titleBit(s)&&/^[\p{L}][\p{L}\p{N}\s'’.-]+$/u.test(s)&&s.trim().includes(' ')&&
  ['n','ian','an'].some(suffix=>word.toLowerCase().endsWith(suffix)&&plainCountry(word.slice(0,-suffix.length)))&&
  !/\b(?:coffee|roasters?|roastery|roast|arabica|robusta|tea|specialty|speciality|premium|quality)\b/iu.test(s)
}
export function geometryStudy(input:readonly ReadLine[],frame:Frame){
 if(!frame.id||![frame.width,frame.height].every(v=>Number.isFinite(v)&&v>0))throw Error('invalid image scope')
 const lines=input.filter(x=>valid(x,frame))
 const nearEdge=(x:ReadLine)=>{const b=box(x.poly),tol=Math.max(4,.012*Math.min(frame.width,frame.height));return b.left<=tol||b.right>=frame.width-tol||b.top<=tol||b.bottom>=frame.height-tol}
 const make=(value:string,evidence:readonly ReadLine[],other:readonly string[]=[]):Proposal=>{
  const reasons=[...other]
  if(evidence.some(x=>x.score<.75))reasons.push('low-score')
  if(evidence.some(x=>mixed(x.text)))reasons.push('mixed-script')
  if(evidence.some(nearEdge)||/[-…]\s*$/u.test(value))reasons.push('possible-crop')
  return {value,evidence,status:reasons.length?'ambiguous':'candidate',reasons}
 }
 const titleContext=(a:ReadLine)=>{
  const x=box(a.poly),h=x.bottom-x.top
  // Local relative type size supports a heading; it never confirms it.
  const neighbors=lines.filter(b=>b!==a&&/\p{L}/u.test(b.text)&&Math.abs(box(b.poly).top-x.top)<4*h)
  const heights=neighbors.map(b=>{const y=box(b.poly);return y.bottom-y.top}).sort((a,b)=>a-b)
  const median=heights[Math.floor(heights.length/2)]
  if(heights.length>=2&&h>=1.2*median)return true
  // A small bilingual heading may sit immediately under a much larger country
  // heading. Require the candidate itself to repeat that literal country.
  return neighbors.some(b=>{
   const y=box(b.poly),gap=x.top-y.bottom,overlap=Math.max(0,Math.min(x.right,y.right)-Math.max(x.left,y.left))
   return plainCountry(b.text.trim())&&a.text.toLowerCase().startsWith(b.text.trim().toLowerCase()+' ')&&
    y.bottom-y.top>=1.7*h&&gap>=-h&&gap<=h&&overlap>=.2*Math.min(y.right-y.left,x.right-x.left)
  })
 }
 // Offer only a single labelled, literal country. A second origin claim
 // prevents selection even if its value or geometry cannot be verified.
 const origins:Proposal[]=[],regions:Proposal[]=[]
 const labelledRegion=/^\s*(?:region|регион)[ \t]*[:：][ \t]*/iu
 const regionClaims=input.filter(a=>/^\s*(?:region|регион)(?!\p{L})/iu.test(a.text))
 const countryHeadingClaims=input.filter(a=>/^\s*(?:country|origin|страна|происхождение)(?!\p{L})/iu.test(a.text))
 const directional=/^(?:north(?:ern)?|south(?:ern)?|east(?:ern)?|west(?:ern)?|central|северн(?:ая|ый|ое)|южн(?:ая|ый|ое)|восточн(?:ая|ый|ое)|западн(?:ая|ый|ое)|центральн(?:ая|ый|ое))$/iu
 const labelledCountry=/^\s*(?:страна(?: происхождения)?|country(?: of origin)?|origin|происхождение)[ \t]*[:：][ \t]*/iu
 const originClaims=input.filter(a=>labelledCountry.test(a.text))
 const dateClaims=input.filter(a=>roastDateClaim.test(a.text))
 const singleOriginClaims=input.filter(a=>singleOrigin.test(a.text.trim()))
 const explicitElevationClaims=input.filter(a=>labelledElevation.test(a.text.trim()))
 const bareDateConflict=dateClaims.length>1&&dateClaims.some(a=>bareRoastDate.test(a.text.trim()))
 const labelledName=/^\s*(?:coffee name|name|название(?: зерна)?)[ \t]*[:：][ \t]*/iu
 const nameClaims=input.filter(a=>labelledName.test(a.text))
 const roastHeading=/^\s*(?:roast(?: level)?|(?:степень )?обжарки?|обжарка)[ \t]*[:：][ \t]*/iu
 const notesHeading=/^\s*(?:(?:tasting )?notes|дескрипторы|заметки(?: с пачки)?|букет)[ \t]*[:：][ \t]*/iu
 const roastClaims=input.filter(a=>roastHeading.test(a.text)),notesClaims=input.filter(a=>notesHeading.test(a.text))
 const titles:Proposal[]=[],varieties:Proposal[]=[],processes:Proposal[]=[],dates:Proposal[]=[],elevations:Proposal[]=[],roastLevels:Proposal[]=[],tastingNotes:Proposal[]=[]
 for(const a of lines){
  const s=a.text.trim()
  const named=labelledName.test(s)?s.replace(labelledName,''):undefined
  if(named&&titleBit(named))titles.push(make(named,[a],nameClaims.length===1?[]:['competing-title-heading']))
  const roast=roastHeading.test(s)?s.replace(roastHeading,''):undefined
  if(roast&&/^(?:light|medium|dark|светлая|средняя|т[её]мная)$/iu.test(roast))roastLevels.push(make(roast,[a],roastClaims.length===1?[]:['competing-roast-claims']))
  const notes=notesHeading.test(s)?s.replace(notesHeading,''):undefined
  if(notes&&notes.length<=400&&/\p{L}/u.test(notes)&&!/[\p{Cc}]/u.test(notes))tastingNotes.push(make(notes,[a],notesClaims.length===1?[]:['competing-notes-claims']))
  const country=labelledCountry.test(s)?s.replace(labelledCountry,''):undefined
  if(country&&plainCountry(country)){
   const competing=originClaims.length!==1||lines.some(b=>b.text.trim().toLowerCase()!==country.toLowerCase()&&plainCountry(b.text.trim()))
   origins.push(make(country,[a],competing?['multiple-proposals']:[]))
  }
  // The form accepts a country OR region. An explicitly labelled region
  // is a literal place fact, not a country inference. Narrowly support
  // the existing known region vocabulary with an optional directional
  // adjective; country/manufacturer/unknown or competing claims abstain.
  if(labelledRegion.test(s)&&regionClaims.length===1&&!countryHeadingClaims.length&&!input.some(b=>plainCountry(b.text.trim()))){
   const value=s.replace(labelledRegion,'')
   const words=value.split(/\s+/u)
   if(value.length<=160&&!plainCountry(value)&&(isKnownCoffeeRegion(value)||
      words.length===2&&directional.test(words[0])&&isKnownCoffeeRegion(words[1])))regions.push(make(value,[a]))
  }

  if(singleOrigin.test(s)){
   // Category headings may use larger type than the actual lot. Restrict this
   // exception to same-column, immediately following, country-adjectival text.
   const rows=band(lines,a,'center',.4)
   for(const b of rows){
    const literal=b.text.trim()
    if(demonymTitle(literal))titles.push(make(literal,[a,b],rows.length!==1||singleOriginClaims.length!==1?['competing-title-heading']:[]))
   }
  }
  // A dominant printed coffee-place heading over a much smaller country
  // subtitle is a literal title suggestion, never a derived origin claim.
  // Reuse the existing region vocabulary; do not infer an unknown brand name.
  if(isKnownCoffeeRegion(s)&&titleBit(s)){
   const rows=band(lines,a,'center',.4)
   const h=box(a.poly,direction(a)).bottom-box(a.poly,direction(a)).top
   for(const b of rows){
    const y=box(b.poly,direction(a))
    if(plainCountry(b.text.trim())&&h>=1.5*(y.bottom-y.top))titles.push(make(s,[a,b],rows.length===1?[]:['competing-title-heading']))
   }
  }
  if(countryPrefix(s)&&titleBit(s)){
   const possible=band(lines,a,'overlap').filter(b=>titleBit(b.text)&&!plainCountry(b.text)&&!countryPrefix(b.text))
   const partial=possible.find(b=>/[-…]\s*$/u.test(b.text))
   if(possible.length>1)titles.push(make(s,[a,...possible],['competing-continuations']))
   else if(partial)titles.push(make(s+' '+partial.text.trim(),[a,partial],['truncated-continuation']))
   else titles.push(make(s,[a],titleContext(a)?[]:['weak-heading-context']))
  }
  if(plainCountry(s)){
   const b=next(lines,a,'center');if(b&&titleBit(b.text)&&!packagingOnly.test(b.text.trim())&&!plainCountry(b.text)&&!countryPrefix(b.text))titles.push(make(s+' '+b.text.trim(),[a,b]))
  }
  // A separately printed field heading is evidence only when a geometrically
  // unique following value exists. Competing same-area readings remain visible.
  const bare=s.match(/^(variet(?:y|ies)|разновидност(?:ь|и)|сорт(?:а)?|process(?:ing)?|обработка|способ обработки)\s*[:：]\s*$/iu)
  if(bare){
   const isVariety=/^(?:variet|разновид|сорт)/iu.test(bare[1]),target=isVariety?varieties:processes
   const values=band(lines,a,'same-left').filter(b=>/\p{L}/u.test(b.text)&&!anchor.test(b.text)&&!service.test(b.text))
   const literals=new Set(values.map(x=>x.text.trim()))
   if(literals.size>1)for(const literal of literals)target.push(make(literal,[a,...values],['reading-or-layout-conflict']))
   else if(values.length){
    const value=values[0].text.trim()
    const mod=!isVariety&&values.length===1?next(lines,values[0],'same-left'):undefined
    if(mod&&modifier.test(mod.text.trim()))target.push(make(value+' '+mod.text.trim(),[a,...values,mod]))
    else target.push(make(value,[a,...values]))
   }
  }
  const v=s.match(/^(?:variety|разновидность|сорт)\s*[:：]\s*(.+)$/iu)
  if(v){if(/[,;/+&]\s*$/u.test(v[1])){const b=next(lines,a,'same-left')
    if(b&&!anchor.test(b.text)&&!service.test(b.text)&&/\p{L}/u.test(b.text)&&!notTitle.test(b.text)&&!/^(?:регион|страна|region|country|origin|обработка|process|высота|altitude|дата|roast|букет|variety|разновидность|сорт)(?!\p{L})/iu.test(b.text.trim())&&/^[\p{L}\p{N}\s,;-]+$/u.test(b.text)&&!/[;,]\s*$/u.test(b.text))varieties.push(make(v[1]+' '+b.text.trim(),[a,b]))
    else varieties.push(make(v[1],[a],['unfinished-list']))
   }else varieties.push(make(v[1],[a]))
  }
  // An isolated printed marker is a literal process suggestion, not a
  // claim that ordinary wording such as 'natural coffee' describes processing.
  const marker=s.match(/^[=•–—-]\s*(натуральн(?:ый|ая|ое)|мыт(?:ый|ая|ое)|natural|washed|honey|хани)$/iu)
  if(marker)processes.push(make(marker[1],[a]))
  const p=s.match(/^(?:process(?:ing)?|обработка|способ обработки)\s*[:：]\s*(.+)$/iu)
  if(p){const b=next(lines,a,'same-left')
   if(b&&modifier.test(b.text.trim()))processes.push(make(p[1]+' '+b.text.trim(),[a,b]))
   else if(/^(?:natural|washed|honey|натуральн(?:ая|ый|ое)|мыт(?:ая|ый|ое)|хани)$/iu.test(p[1])&&lines.some(x=>modifier.test(x.text.trim())))processes.push(make(p[1],[a],['orphan-modifier']))
   else processes.push(make(p[1],[a]))
  }
  const rd=s.match(/(?:^|\s)дата\s+(?:изготовления\s*\/\s*)?обжарки\s*[:：]\s*(\d{2})\.(\d{2})\.(\d{4})\.?$/iu)
  const iso=s.match(/(?:^|\s)(?:дата\s+(?:изготовления\s*\/\s*)?обжарки|roast(?:ed)? date|roasted on)\s*[:：]\s*(\d{4}-\d{2}-\d{2})\.?$/iu)
  if(rd||iso){const value=rd?rd[3]+'-'+rd[2]+'-'+rd[1]:iso![1];dates.push(make(value,[a],[...calendarReason(value),...(bareDateConflict?['date-claim-conflict']:[])]))}
  if(bareRoastDate.test(s)){
   // A bare heading can only bind a date in the same geometrically adjacent
   // column. A competing row or a second explicit heading is review-only.
   const candidates=band(lines,a,'center')
   for(const b of candidates){
    const value=namedMonthDate(b.text)
    if(value)dates.push(make(value,[a,b],[...calendarReason(value),...(candidates.length!==1||dateClaims.length!==1?['date-claim-conflict']:[])]))
   }
  }
  if(labelledElevation.test(s)){
   const reasons=[...(!parseExperimentalElevation(s)?['invalid-elevation']:[]),...(explicitElevationClaims.length!==1?['competing-elevation-claims']:[])]
   elevations.push(make(s,[a],reasons))
  }else{
   const h=s.match(/^(?:(?:высота|altitude|elevation)\s*[:：]?\s*)?(\d{3,4})(?:\s*[-–—]\s*(\d{3,4}))?\s*(?:м|m|masl|мнум|м\.н\.у\.м\.?)$/iu)
   if(h)elevations.push(make(h[0],[a],[...(Number(h[1])>0&&(!h[2]||Number(h[2])>=Number(h[1]))?[]:['invalid-range']),...(explicitElevationClaims.length?['competing-elevation-claims']:[])]))
  }
 }
 // Never rank competing different proposed semantics using OCR confidence.
 const conflict=(p:Proposal[])=>new Set(p.map(x=>x.value.toLowerCase())).size>1?p.map(x=>({...x,status:'ambiguous' as const,reasons:[...x.reasons,'multiple-proposals']})):p
 return {source:frame.id,origins,regions,titles:conflict(titles),varieties:conflict(varieties),processes:conflict(processes),dates:conflict(dates),elevations:conflict(elevations),roastLevels:conflict(roastLevels),tastingNotes:conflict(tastingNotes),invalid:input.length-lines.length}
}

/** An explicit one-line crop selects the user's evidence, never automatic inference. */
export function selectedTitleLine(input:readonly ReadLine[],frame:Frame):Proposal|undefined {
 const rows=input.filter(x=>valid(x,frame))
 if(input.length!==1||rows.length!==1)return
 const row=rows[0],value=row.text.trim().replace(/^\s*(?:coffee name|name|название(?: зерна)?)\s*[:：]\s*/iu,'')
 if(!titleBit(value)||value.length>120||/[-…]\s*$/u.test(value)||mixed(value)||row.score<.75)return
 return {value,evidence:[row],status:'candidate',reasons:[]}
}
