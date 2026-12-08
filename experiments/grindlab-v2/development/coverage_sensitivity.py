"""Synthetic development stress study, never R1 evidence or physical feasibility.

Fixed grid 25 mm at 30 px/mm, 264 separated squares of 8/12/18 px, plus
0/100/200/240 3 px excluded fine squares. Identical scripted readers. Fixed
thresholds from Judge #224 comment 7518214259, no tuning or image inference.
Run from experiment root: python -m development.coverage_sensitivity
"""
import math
import json
from src import annotation_metrics as am, benchmark, qa_coverage


def study():
    w=750
    ctx={'source_sha256':'1'*64,'evidence_sha256':'2'*64,'layout_sha256':'3'*64,
         'native_size':[752,752],'box':[1,1,751,751],'side':0}
    plane=lambda x,y:((x-.5)/30,(y-.5)/30)
    def square(x,y,n):return benchmark._runs({j*w+i for j in range(y,y+n) for i in range(x,x+n)})
    out=[]
    for side in (8,12,18):
        base=[{'id':f'p{k}','class':'isolated','runs':square(25+30*(k%22),25+30*(k//22),side)} for k in range(264)]
        vals={o['id']:2*side/(30*math.sqrt(math.pi)) for o in base}
        for n in (0,100,200,240):
            fines=[{'id':f'f{k}','class':'below-floor','runs':square(25+6*(k%100),600+6*(k//100),3)} for k in range(n)]
            def doc(who):return {'version':'annotation-v1','context':ctx,'annotator_id':who,'exhaustive':True,'objects':base+fines,'ignore_runs':[]}
            a,b=doc('a'),doc('b');r=qa_coverage.evaluate_side(a,am.digest(a),b,am.digest(b),ctx,plane,(0,0,25,25),vals,vals)
            row={'square_side_native_px':side,'nominal_ecd_mm':next(iter(vals.values())),'clear_instances':264,
                 'excluded_fine_regions':n,'excluded_region_contact':'not-applicable-below-floor',
                 'excluded_below_floor_area_mm2':r['a']['excluded_area_by_class_mm2']['below-floor'],
                 'retained_possible_area_fraction':r['a']['retained_area_fraction'],'matches':r['matches'],
                 'coverage_checks_passed':r['passed'],'reasons':r['reasons']}
            expected=264*side**2/(264*side**2+9*n)
            assert abs(row['retained_possible_area_fraction']-expected)<1e-10
            out.append(row)
    return {'kind':'synthetic-development-sensitivity-only','physical_feasibility_verified':False,
            'note':'Scripted identical labels, known planar mask geometry, no photos or model inference; counts are not independent samples.',
            'cases':out,'refused':sum(not r['coverage_checks_passed'] for r in out)}


if __name__=='__main__':print(json.dumps(study(),indent=2,sort_keys=True,allow_nan=False))
