export const fields=['name','origin','variety','process','roastDate'];
export const normalize=s=>String(s??'').normalize('NFC').trim().replace(/\s+/gu,' ');
export function scoreText(reference,actual){
  const a=Array.from(normalize(reference)),b=Array.from(normalize(actual));
  if(!a.length)return {edits:b.length,chars:0,cer:null};
  let prev=Array.from({length:b.length+1},(_,j)=>j),cur;
  for(let i=1;i<=a.length;i++){
    cur=[i];for(let j=1;j<=b.length;j++)cur[j]=Math.min(cur[j-1]+1,prev[j]+1,prev[j-1]+Number(a[i-1]!==b[j-1]));prev=cur;
  }
  return {edits:prev[b.length],chars:a.length,cer:prev[b.length]/a.length};
}
export function scoreFields(expected,actual){
  return Object.fromEntries(fields.map(f=>{
    const e=normalize(expected[f]),a=normalize(actual[f]);
    return [f,{expected:e,actual:a,grade:e?(e===a?'correct':a?'wrong':'missing'):a?'false-fill':'absent-correct'}];
  }));
}
