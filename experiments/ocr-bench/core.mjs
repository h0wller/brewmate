export function decodeCTC(data,dims,dict){
  const [b,t,k]=dims;
  if(b!==1||!Number.isInteger(t)||k!==dict.length+2||data.length!==t*k)throw Error('REC_OUTPUT_DICT_SHAPE_MISMATCH:'+dims+' dict='+dict.length);
  const chars=['',...dict,' '];
  let prev=-1,text='',confidence=[];
  for(let i=0;i<t;i++){
    let idx=0,best=-Infinity;
    for(let j=0;j<k;j++){const v=data[i*k+j];if(!Number.isFinite(v))throw Error('NONFINITE_REC');if(v>best){best=v;idx=j;}}
    if(idx!==prev&&idx!==0){text+=chars[idx];confidence.push(best);}
    prev=idx;
  }
  return {text,score:confidence.length?confidence.reduce((a,b)=>a+b)/confidence.length:0};
}
// Bounded 4-connected components of DB probability map. Approximation: axis-aligned
// boxes + area/perimeter unclip, no contour polygon/perspective; R&D only.
export function components(prob,w,h,{threshold=.3,minScore=.6,unclip=1.5}={}){
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>4e6||prob.length!==w*h)throw Error('BAD_MAP');
  const seen=new Uint8Array(w*h), queue=new Int32Array(w*h), boxes=[];
  for(let i=0;i<prob.length;i++){
    if(!Number.isFinite(prob[i]))throw Error('NONFINITE_DET');
    if(seen[i]||prob[i]<threshold)continue;
    let size=1,cur=0,x0=w,y0=h,x1=0,y1=0,sum=0;
    seen[i]=1;queue[0]=i;
    while(cur<size){
      const p=queue[cur++],x=p%w,y=Math.floor(p/w);sum+=prob[p];
      x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x+1);y1=Math.max(y1,y+1);
      const push=q=>{if(!seen[q]&&prob[q]>=threshold){seen[q]=1;queue[size++]=q}};
      if(x)push(p-1);if(x+1<w)push(p+1);if(y)push(p-w);if(y+1<h)push(p+w);
    }
    const bw=x1-x0,bh=y1-y0;
    if(size<12||bw<3||bh<3)continue;
    // Use DB box score mean over original rectangle, not only positive pixels.
    let score=0;for(let yy=y0;yy<y1;yy++)for(let xx=x0;xx<x1;xx++)score+=prob[yy*w+xx];
    score/=bw*bh;if(score<minScore)continue;
    const d=unclip*bw*bh/(2*(bw+bh));
    boxes.push({x0:Math.max(0,x0-d),y0:Math.max(0,y0-d),x1:Math.min(w,x1+d),y1:Math.min(h,y1+d),score});
    if(boxes.length>1000)throw Error('TOO_MANY_BOXES');
  }
  return boxes;
}
// Combine fragments in a row only when vertically aligned (not independent columns).
// Horizontal labels only; keep a hard maximum so malformed images cannot spawn unbounded recognizer calls.
export function mergeRows(boxes,w,h){
  const rows=[];
  for(const a of [...boxes].sort((a,b)=>(a.y0+a.y1)-(b.y0+b.y1)||a.x0-b.x0)){
    const r=rows.find(b=>{
      const overlap=Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0);
      const gap=Math.max(0,a.x0-b.x1,b.x0-a.x1);
      return overlap>Math.min(a.y1-a.y0,b.y1-b.y0)*.55&&gap<Math.max(a.y1-a.y0,b.y1-b.y0)*2;
    });
    if(r){r.x0=Math.min(r.x0,a.x0);r.x1=Math.max(r.x1,a.x1);r.y0=Math.min(r.y0,a.y0);r.y1=Math.max(r.y1,a.y1);r.score=Math.min(r.score,a.score);}
    else rows.push({...a});
  }
  if(rows.length>100)throw Error('TOO_MANY_TEXT_ROWS');
  return rows.sort((a,b)=>a.y0-b.y0||a.x0-b.x0);
}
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
