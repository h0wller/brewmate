// Fixed synthetic projection: one row per cup, *not* a parser for personal backups.
// V2 has actual mass and optional beverage, but TDS and EY stay null.
// No causal ranking, no mixing of observations across cups, no imputed numbers.
export const makeRows = n => Array.from({length:n},(_,i)=>{
 const method=['v60','hario-switch','moccamaster','espresso'][i%4];
 const lot='synthetic-'+(Math.floor(i/4)%24);
 const dose=method==='espresso'?15.5:method==='moccamaster'?55:15;
 const mass=method==='espresso'?35:method==='moccamaster'?900:225;
 // A deliberately all-missing group and other V1/V2/unknown rows.
 const v1=(Math.floor(i/4)%24!==0)&&i%7!==0&&i%5!==0;
 const tds=v1?(method==='espresso'?9:1.2)+(i%9)*0.03:null;
 const ey=v1&&i%11!==0?tds*mass/dose:null;
 const goal=['sweetness','less-dryness','less-strength',null][Math.floor(i/12)%4];
 const comparable=i%6!==0&&i%13!==0;
 const verdict=['better','same','worse','unknown',null][Math.floor(i/17)%5];
 return {id:'cup-'+i,method,lot,dose,mass,tds,ey,goal,comparable,verdict,
  tds_known:tds===null?0:1,tds_sum:tds??0,ey_known:ey===null?0:1,ey_sum:ey??0,
  selected_better:comparable&&goal!==null&&verdict==='better'?1:0};
});
export function plain(rows){
 const groups=new Map();
 for(const r of rows){
   const key=r.method+'|'+r.lot;
   if(!groups.has(key))groups.set(key,{method:r.method,lot:r.lot,cups:0,tds_known:0,tds_sum:0,ey_known:0,ey_sum:0,selected_better:0});
   const g=groups.get(key);
   g.cups++;g.tds_known+=r.tds_known;g.tds_sum+=r.tds_sum;g.ey_known+=r.ey_known;g.ey_sum+=r.ey_sum;g.selected_better+=r.selected_better;
 }
 return [...groups.values()];
}
const rounded=n=>Math.round(Number(n)*1e7)/1e7;
export function normalized(rows){
 return rows.map(g=>({
  method:g.method,lot:g.lot,cups:Number(g.cups),tds_count:Number(g.tds_known),
  average_tds:Number(g.tds_known)>0?rounded(Number(g.tds_sum)/Number(g.tds_known)):null,
  ey_count:Number(g.ey_known),average_ey:Number(g.ey_known)>0?rounded(Number(g.ey_sum)/Number(g.ey_known)):null,
  verified_better_count:Number(g.selected_better)
 })).sort((a,b)=>(a.method+'|'+a.lot).localeCompare(b.method+'|'+b.lot));
}
export const sql=`SELECT method,lot,COUNT(*) AS cups,SUM(tds_known) AS tds_known,SUM(tds_sum) AS tds_sum,SUM(ey_known) AS ey_known,SUM(ey_sum) AS ey_sum,SUM(selected_better) AS selected_better FROM cups GROUP BY method,lot`;
