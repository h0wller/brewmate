// Synthetic, local-only recognition routing experiment. No model or I/O.
// Scores and bounds are hypotheses for a later holdout, not calibrated evidence.
const MAX_LINES=256, MAX_TEXT=16000, MAX_ROW=512, MAX_SECONDARY=4
const LOW_CYRILLIC_SCORE=.85
const roles=new Set(['unknown','protected','roast-date','latin-name'])
const issued=new WeakSet()
const token=value=>typeof value==='string'&&value.length>0&&value.length<=128&&!/[\p{C}\s]/u.test(value)
function validRow(row){
  return !!row&&token(row.photoId)&&token(row.cropId)&&roles.has(row.role)&&
    typeof row.text==='string'&&row.text.length<=MAX_ROW&&!/[\p{C}]/u.test(row.text)&&
    Number.isFinite(row.score)&&row.score>=0&&row.score<=1
}
const allowed=policy=>policy?.enabled===true&&policy.available===true&&policy.aborted===false
const dateLike=text=>/\p{N}|дат[аыуе]|обжарк|годен|годна|срок|изготов|месяц|январ|феврал|март|апрел|\bmay\b|(?:^|[^\p{L}])ма[йя](?:$|[^\p{L}])|июн|июл|август|сентябр|октябр|ноябр|декабр/iu.test(text)
function scripts(text){
  let cyrillic=0,latin=0,other=0
  for(const char of text){
    if(!/\p{L}/u.test(char))continue
    if(/\p{Script=Cyrillic}/u.test(char))cyrillic++
    else if(/\p{Script=Latin}/u.test(char))latin++
    else other++
  }
  return {cyrillic,latin,other}
}
function reason(row){
  if(row.role!=='unknown'||dateLike(row.text))return null
  const {cyrillic,latin,other}=scripts(row.text)
  if(other||cyrillic<3||cyrillic<=latin)return null
  if(latin)return 'mixed-cyrillic-majority'
  return row.score<LOW_CYRILLIC_SCORE?'low-cyrillic-confidence':null
}
const copyRow=row=>Object.freeze({photoId:row.photoId,cropId:row.cropId,text:row.text,score:row.score,role:row.role})
export function selectSecondaryCrops(rows,policy){
  if(!allowed(policy)||!Array.isArray(rows)||rows.length>MAX_LINES||Array.from(rows).some(row=>!validRow(row)))return []
  const ids=new Set(), photoId=rows[0]?.photoId
  let chars=0
  for(const row of rows){
    if(row.photoId!==photoId||ids.has(row.cropId)||(chars+=row.text.length)>MAX_TEXT)return []
    ids.add(row.cropId)
  }
  const candidates=[]
  for(const row of rows){
    if(candidates.length>=MAX_SECONDARY)break
    const why=reason(row)
    if(!why)continue
    const ticket=Object.freeze({...copyRow(row),reason:why})
    issued.add(ticket)
    candidates.push(ticket)
  }
  return candidates
}
export function cancelSecondaryCrops(tickets){
  for(const ticket of tickets)issued.delete(ticket)
}
export function reviewSecondReading(primary,ticket,secondary,policy){
  const keep=()=>({kind:'keep-primary',primary:validRow(primary)?copyRow(primary):null,canAutoApply:false})
  if(!ticket||!issued.has(ticket))return keep()
  issued.delete(ticket) // First attempt consumes the genuine ticket, including cancellation/rejection.
  if(!allowed(policy)||!validRow(primary)||!validRow(secondary))return keep()
  for(const key of ['photoId','cropId','text','score','role'])if(primary[key]!==ticket[key])return keep()
  if(reason(primary)!==ticket.reason||secondary.photoId!==primary.photoId||secondary.cropId!==primary.cropId||
     secondary.role!==primary.role||dateLike(secondary.text))return keep()
  const {cyrillic,latin,other}=scripts(secondary.text)
  if(cyrillic<3||latin||other)return keep()
  if(secondary.text===primary.text)return {kind:'agreement',primary:copyRow(primary),canAutoApply:false}
  return {kind:'review-only',primary:copyRow(primary),alternative:copyRow(secondary),canAutoApply:false}
}
