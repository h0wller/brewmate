import * as aq from 'arquero';
export const open=async()=>({
 load(rows){this.table=aq.from(rows)},
 query(){return this.table.groupby('method','lot').rollup({cups:()=>aq.op.count(),tds_known:d=>aq.op.sum(d.tds_known),tds_sum:d=>aq.op.sum(d.tds_sum),ey_known:d=>aq.op.sum(d.ey_known),ey_sum:d=>aq.op.sum(d.ey_sum),selected_better:d=>aq.op.sum(d.selected_better)}).objects()},
 close(){}
});
