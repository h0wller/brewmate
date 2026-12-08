"""Frozen native-tile annotation and scoring primitives, research only.

Context/digests must be independently frozen by caller. This does not verify
source bytes, authorship, annotation completeness, calibration or independence.
Size error arithmetic consumes nominal ECDs from a separate geometry pipeline.
"""
import hashlib
import hmac
import json
import math
import re
from collections import Counter
from statistics import median
from . import metrics, manifest, footprint

CLEAR = {'isolated', 'touching-clear'}
EXCLUDED = {'ambiguous', 'below-floor', 'clipped', 'noncoffee-chaff'}
MAX_BYTES = 16_000_000
OFFSETS = tuple((x,y) for x in range(-2,3) for y in range(-2,3) if x*x+y*y <= 4)


def digest(doc):
    try:
        raw=json.dumps(doc,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
    except (TypeError,ValueError,OverflowError,RecursionError) as e: raise ValueError('invalid document') from e
    if len(raw)>MAX_BYTES: raise ValueError('document resource limit')
    return hashlib.sha256(raw).hexdigest()


def _context(ctx):
    if not isinstance(ctx,dict) or set(ctx)!={'source_sha256','evidence_sha256','layout_sha256','native_size','box','side'}: raise ValueError('context contract')
    if not all(manifest._digest(ctx[k]) for k in ('source_sha256','evidence_sha256','layout_sha256')): raise ValueError('context hash')
    native,box=ctx['native_size'],ctx['box']
    if not isinstance(native,list) or len(native)!=2 or not all(type(v) is int and 1<=v<=16384 for v in native) or native[0]*native[1]>32_000_000: raise ValueError('native size')
    if not isinstance(box,list) or len(box)!=4 or not all(type(v) is int for v in box): raise ValueError('box')
    x,y,u,v=box;w=u-x;h=v-y
    if not (0<=x<u<=native[0] and 0<=y<v<=native[1] and w*h<=metrics.MAX_PIXELS): raise ValueError('box bounds')
    if type(ctx['side']) is not int or ctx['side'] not in (0,1): raise ValueError('side')
    return w,h


def _id(s): return isinstance(s,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}',s) is not None


def _rle(runs,n):
    if not isinstance(runs,list) or len(runs)>n: raise ValueError('RLE resource')
    result=set();end=-1
    for run in runs:
        if not isinstance(run,list) or len(run)!=2 or any(type(v) is not int for v in run): raise ValueError('RLE contract')
        start,length=run
        if start<=end or start<0 or length<=0 or start+length>n: raise ValueError('noncanonical/out of bounds RLE')
        end=start+length;result.update(range(start,end))
    return result


def _read(doc,expected,ctx,annotation):
    w,h=_context(ctx);n=w*h
    if not manifest._digest(expected) or not hmac.compare_digest(digest(doc),expected): raise ValueError('document hash')
    keys={'version','context','objects'}|({'annotator_id','exhaustive','ignore_runs'} if annotation else set())
    if not isinstance(doc,dict) or set(doc)!=keys or doc['version']!=('annotation-v1' if annotation else 'predictions-v1') or digest(doc['context'])!=digest(ctx): raise ValueError('document context/contract')
    if annotation and (not _id(doc['annotator_id']) or doc['exhaustive'] is not True): raise ValueError('exhaustive annotation declaration required')
    objects=doc['objects']
    if not isinstance(objects,list) or len(objects)>metrics.MAX_INSTANCES: raise ValueError('object budget')
    masks={};classes={};ids=set();occupied=set();excluded={};total=0
    ignore=_rle(doc['ignore_runs'],n) if annotation else set()
    for item in objects:
        if not isinstance(item,dict) or set(item)!=({'id','runs','class'} if annotation else {'id','runs'}) or not _id(item['id']) or item['id'] in ids: raise ValueError('object contract/duplicate')
        key=item['id'];ids.add(key);m=_rle(item['runs'],n);total+=len(m)
        if not m or total>metrics.MAX_MASK_MEMBERSHIPS: raise ValueError('empty mask or membership budget')
        if annotation:
            cls=item['class']
            if not isinstance(cls,str) or cls not in CLEAR|EXCLUDED or m&occupied or m&ignore: raise ValueError('annotation class/overlap')
            occupied.update(m)
            if cls in EXCLUDED:
                excluded[key]=cls
                if cls!='noncoffee-chaff': ignore.update(m)
                continue
            if any(p%w in (0,w-1) or p//w in (0,h-1) for p in m): raise ValueError('clear mask touches tile boundary')
            if not footprint._connected({(p%w,p//w) for p in m}): raise ValueError('disconnected clear mask')
            classes[key]=cls
        masks[key]=m
    return masks,ignore,classes,excluded


def _near(p,w,h):
    x=p%w;y=p//w
    return (yy*w+xx for dx,dy in OFFSETS if 0<=(xx:=x+dx)<w and 0<=(yy:=y+dy)<h)


def _edge(mask,w,h,ignore):
    out=set()
    for p in mask-ignore:
        x,y=p%w,p//w
        # Crop border and ignored neighbourhood provide no observable boundary.
        if x<2 or x>=w-2 or y<2 or y>=h-2 or any(q in ignore for q in _near(p,w,h)): continue
        if any(q not in mask for q in (p-1,p+1,p-w,p+w)): out.add(p)
    return out


def boundary_score(pred,truth,matches,w,h,ignore):
    """Per-instance boundary, Euclidean tolerance two native pixels, no resize.

    Matched instances compare only with their partner. Unmatched boundaries
    contribute to denominators, including duplicates. Ignore halo excluded.
    No perfect result from empty denominators. Not a physical length metric.
    """
    if type(w) is not int or type(h) is not int or not (1<=w and 1<=h and w*h<=metrics.MAX_PIXELS): raise ValueError('grid')
    n=w*h;ignore=metrics._pixels(ignore,n);pred=metrics._masks(pred,n);truth=metrics._masks(truth,n)
    pairs=_pairs(matches,pred,truth)
    a={k:_edge(v,w,h,ignore) for k,v in pred.items()};b={k:_edge(v,w,h,ignore) for k,v in truth.items()}
    np=sum(map(len,a.values()));nt=sum(map(len,b.values()));ap=at=0
    for p,t in pairs:
        ap+=sum(any(q in b[t] for q in _near(z,w,h)) for z in a[p]);at+=sum(any(q in a[p] for q in _near(z,w,h)) for z in b[t])
    precision=ap/np if np else None;recall=at/nt if nt else None
    f1=None if precision is None or recall is None else 2*precision*recall/(precision+recall) if precision+recall else 0.
    return {'precision':precision,'recall':recall,'f1':f1,'predicted_boundary_pixels':np,'truth_boundary_pixels':nt,'matched_predicted_boundary_pixels':ap,'matched_truth_boundary_pixels':at,'tolerance_native_px':2}


def _pairs(matches,pred,truth):
    if not isinstance(matches,list) or len(matches)>metrics.MAX_INSTANCES: raise ValueError('match contract')
    out=[];pids=set();tids=set()
    for item in matches:
        if not isinstance(item,(tuple,list)) or len(item)!=3: raise ValueError('match contract')
        p,t,iou=item
        if not _id(p) or not _id(t) or p not in pred or t not in truth or p in pids or t in tids or type(iou) not in (int,float) or not .5<=iou<=1: raise ValueError('invalid match')
        pids.add(p);tids.add(t);out.append((p,t))
    return out


def _score(pred,truth,w,h,ignore):
    r=metrics.score_instances(pred,truth,w*h,ignore)
    # Any nonignored positive overlap is a diagnostic merge/split candidate,
    # not proof of a physical merge/split. Ignore-dominated predictions omitted.
    a=Counter(p for p,t,n in r['overlap_pixels']);b=Counter(t for p,t,n in r['overlap_pixels'])
    r.update(merge_candidates=sum(v>1 for v in a.values()),split_candidates=sum(v>1 for v in b.values()),boundary=boundary_score(pred,truth,r['matches'],w,h,ignore))
    return r


def score_candidate(annotation,annotation_sha256,predictions,predictions_sha256,context):
    w,h=_context(context);truth,ignore,classes,excluded=_read(annotation,annotation_sha256,context,True);pred,_,_,_=_read(predictions,predictions_sha256,context,False)
    r=_score(pred,truth,w,h,ignore);r.update(kind='native-tile-metrics-only',excluded_objects=len(excluded),excluded_by_class=dict(Counter(excluded.values())),truth_classes=classes,source_sha256=context['source_sha256'],box=list(context['box']))
    return r


def _mutually_resolvable(ma,ia,mb,ib):
    """Shared whole-mask exclusion; do not mutate the original readers' masks."""
    ma,mb=dict(ma),dict(mb)
    ignored=ia|ib;removed_a=set();removed_b=set()
    while True:
        ra={k for k,m in ma.items() if m&ignored};rb={k for k,m in mb.items() if m&ignored}
        if not ra and not rb:break
        for k in ra: ignored.update(ma.pop(k));removed_a.add(k)
        for k in rb: ignored.update(mb.pop(k));removed_b.add(k)
    return ma,mb,ignored,removed_a,removed_b


def agreement(a,a_sha256,b,b_sha256,context):
    w,h=_context(context);ma,ia,_,ea=_read(a,a_sha256,context,True);mb,ib,_,eb=_read(b,b_sha256,context,True)
    if a['annotator_id']==b['annotator_id']: raise ValueError('distinct annotator declarations required')
    ma,mb,ignored,removed_a,removed_b=_mutually_resolvable(ma,ia,mb,ib)
    r=_score(ma,mb,w,h,ignored)
    r.update(kind='inter-annotator-instance-only',a_excluded_by_other=len(removed_a),b_excluded_by_other=len(removed_b),a_declared_excluded=len(ea),b_declared_excluded=len(eb),instance_gate_passed=r['precision'] is not None and r['recall'] is not None and r['precision']>=.9 and r['recall']>=.9,agreement_gate_passed=False)
    return r


def size_errors(matches,predicted_ecd,truth_ecd,truth_classes):
    """Arithmetic on upstream nominal projected ECDs, NOT geometry or provenance.

    Truth must be resolved. A predicted None means unresolved; report separately.
    Strata use reference ECD, half-open .30-.60, .60-1.20, >=1.20 mm.
    """
    def valid(v):
        try: return type(v) in (float,int) and math.isfinite(v) and v>=.30
        except OverflowError:return False
    if not isinstance(predicted_ecd,dict) or not isinstance(truth_ecd,dict) or not isinstance(truth_classes,dict) or len(predicted_ecd)>metrics.MAX_INSTANCES or len(truth_ecd)>metrics.MAX_INSTANCES or set(truth_classes)!=set(truth_ecd) or any(not _id(k) for k in predicted_ecd|truth_ecd) or any(v is not None and not valid(v) for v in predicted_ecd.values()) or any(not valid(v) for v in truth_ecd.values()) or any(not isinstance(c,str) or c not in CLEAR for c in truth_classes.values()): raise ValueError('ECD contract')
    pairs=_pairs(matches,predicted_ecd,truth_ecd);errors={};unresolved=0
    for p,t in pairs:
        if predicted_ecd[p] is None: unresolved+=1;continue
        error=(predicted_ecd[p]-truth_ecd[t])/truth_ecd[t]
        if not math.isfinite(error):raise ValueError('ECD error range')
        errors[t]=error
    def summary(ids):
        vals=[errors[k] for k in ids if k in errors]
        return {'truth_n':len(ids),'matched_n':len(vals),'median_abs_relative_error':median(map(abs,vals)) if vals else None,'median_signed_relative_error':median(vals) if vals else None}
    bins={'0.30-0.60':[],'0.60-1.20':[],'>=1.20':[]};contact={c:[] for c in sorted(CLEAR)}
    for k,v in truth_ecd.items():
        bins['0.30-0.60' if v<.60 else '0.60-1.20' if v<1.20 else '>=1.20'].append(k);contact[truth_classes[k]].append(k)
    r=summary(list(truth_ecd));r.update(kind='nominal-ecd-arithmetic-only',unresolved_matches=unresolved,instance_matches=len(pairs),size_bins={k:summary(v) for k,v in bins.items()},contact_types={k:summary(v) for k,v in contact.items()});return r
