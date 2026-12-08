"""J224-03 agreed implementation thresholds; not frozen R1 acceptance.

All geometry is nominal. This module cannot establish label independence or
physical uncertainty. It never grants reference admission.
"""
import math
from collections import Counter
from statistics import median
from . import annotation_metrics as am, benchmark, coverage, metrics

MIN_MATCHES=50
MIN_STRATUM_MATCHES=10
MIN_FRACTION=.90
# Machine-boundary rule for projected area only (pending independent review).
# Preserve the actual fraction; no percentage rounding or physical tolerance.
AREA_BOUNDARY_ULPS=8
AREA_COMPARISON_FLOOR=MIN_FRACTION-AREA_BOUNDARY_ULPS*math.ulp(MIN_FRACTION)
MAX_MEDIAN=.10
MEDIAN_ATOL=1e-12
SIZE_BINS=('0.30-0.60','0.60-1.20','>=1.20')


def _number(x):
    return type(x) in (int,float) and math.isfinite(x) and x>=0


def _ratio(n,d):
    return n/d if d is not None and d>0 else None


def _reader_summary(reader,matched):
    r=dict(reader)
    n,k,m=(r[key] for key in ('original_count','retained_count','matched_count'))
    area,total=(r[key] for key in ('retained_area_mm2','possible_area_mm2'))
    if any(type(x) is not int or x<0 for x in (n,k,m)) or not m==matched<=k<=n:
        raise ValueError('reader count contract')
    if not _number(area) or (total is not None and (not _number(total) or area>total)):
        raise ValueError('reader area contract')
    r.update(retained_count_fraction=_ratio(k,n),matched_count_fraction=_ratio(m,n),
             retained_area_fraction=_ratio(area,total))
    fraction=r['retained_area_fraction']
    r['area_boundary_adjusted']=fraction is not None and AREA_COMPARISON_FLOOR<=fraction<MIN_FRACTION
    return r


def gate_summary(a,b,n,precision,recall,ecd):
    if type(n) is not int or n<0 or any(v is not None and (not _number(v) or v>limit)
       for v,limit in ((precision,1),(recall,1),(ecd,2))):raise ValueError('gate contract')
    a,b=_reader_summary(a,n),_reader_summary(b,n)
    reasons=[]
    if n<MIN_MATCHES:reasons.append('insufficient-matched-labels')
    for role,reader in (('a',a),('b',b)):
        for field in ('retained_count_fraction','retained_area_fraction'):
            if reader[field] is None:reasons.append(role+':insufficient-'+field)
            elif reader[field]<MIN_FRACTION and not (field=='retained_area_fraction' and reader['area_boundary_adjusted']):
                reasons.append(role+':low-'+field)
    if precision is None or precision<MIN_FRACTION:reasons.append('precision')
    if recall is None or recall<MIN_FRACTION:reasons.append('recall')
    if ecd is None or ecd>MAX_MEDIAN+MEDIAN_ATOL:reasons.append('median-ecd')
    return {'kind':'qa-coverage-implementation-not-frozen','passed':not reasons,
            'reasons':reasons,'a':a,'b':b,'matches':n,'precision':precision,'recall':recall,
            'median_symmetric_relative_ecd_difference':ecd,'reference_admitted':False}


def _bin(x):
    if x<.6:return SIZE_BINS[0]
    if x<1.2:return SIZE_BINS[1]
    return SIZE_BINS[2]


def _strata(values,classes,retained,matched,errors):
    out={}
    for group,keys,assign in (('size',SIZE_BINS,lambda k:_bin(values[k])),
                             ('contact',('isolated','touching-clear'),lambda k:classes[k])):
        out[group]={}
        for key in keys:
            original={k for k in values if assign(k)==key};kept=original&retained;pairs=original&matched
            enough=len(pairs)>=MIN_STRATUM_MATCHES
            out[group][key]={'original_count':len(original),'retained_count':len(kept),
                'excluded_by_other_count':len(original-kept),'matched_count':len(pairs),
                'unmatched_retained_count':len(kept-pairs),'status':'descriptive' if enough else 'insufficient-labels',
                'median_symmetric_relative_ecd_difference':median(errors[k] for k in sorted(pairs)) if enough else None}
    return out


def evaluate_side(a,ah,b,bh,ctx,plane,zone,va,vb):
    """A/B originals, already validated by common optical floor and central rule.

    va/vb must be nominal geometry derived upstream; QA integration computes
    those values from verified native masks, never from supplied ECD numbers.
    """
    rw,rh=am._context(ctx);w,h=ctx['native_size'];box=ctx['box']
    pa=am._read(a,ah,ctx,True);pb=am._read(b,bh,ctx,True)
    if a['annotator_id']==b['annotator_id']:raise ValueError('distinct readers')
    for parsed,values in ((pa,va),(pb,vb)):
        if set(parsed[0])!=set(values) or any(not _number(v) or v<.30 for v in values.values()):raise ValueError('resolved ECD inventory')
    ma,mb,ignored,ra,rb=am._mutually_resolvable(pa[0],pa[1],pb[0],pb[1])
    scores=metrics.score_instances(ma,mb,rw*rh,ignored);pairs=scores['matches'];ea={};eb={};cross=[]
    for ka,kb,iou in pairs:
        x,y=va[ka],vb[kb];err=2*abs(x-y)/(x+y);ea[ka]=eb[kb]=err
        if _bin(x)!=_bin(y):cross.append({'a_id':ka,'b_id':kb,'a_bin':_bin(x),'b_bin':_bin(y)})
    def summarize(doc,parsed,keep,removed,matched):
        groups={k:set() for k in ('retained-clear','mutually-excluded-clear',*sorted(am.EXCLUDED),'unclassified-ignore')}
        for obj in doc['objects']:
            key=obj['id'];cls=obj['class']
            kind=('retained-clear' if key in keep else 'mutually-excluded-clear') if cls in am.CLEAR else cls
            groups[kind].update(benchmark._global(am._rle(obj['runs'],rw*rh),box,w))
        groups['unclassified-ignore']=benchmark._global(am._rle(doc['ignore_runs'],rw*rh),box,w)
        areas=coverage.partition_areas(groups,w,h,plane,zone)
        total=math.fsum(v for k,v in areas.items() if k!='noncoffee-chaff')
        return {'original_count':len(parsed[0]),'retained_count':len(keep),'matched_count':len(matched),
                'retained_area_mm2':areas['retained-clear'],'possible_area_mm2':total,
                'excluded_area_by_class_mm2':{k:v for k,v in areas.items() if k!='retained-clear'},
                'excluded_objects_by_class':dict(Counter(parsed[3].values())),
                'mutually_excluded_clear_ids':sorted(removed)}
    result=gate_summary(summarize(a,pa,ma,ra,ea),summarize(b,pb,mb,rb,eb),len(pairs),scores['precision'],scores['recall'],median(ea.values()) if ea else None)
    result.update(strata={'a':_strata(va,pa[2],set(ma),set(ea),ea),'b':_strata(vb,pb[2],set(mb),set(eb),eb)},cross_size_bin_pairs=cross)
    return result
