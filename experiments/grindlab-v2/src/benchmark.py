"""Research-only source-bound B0 benchmark, not an R1 acceptance certificate.

External expected digests must have been frozen before inference. Consensus
labels are declared, not authenticated or proven independent. All numeric
ECDs are derived from native masks and the nominal projective calibration.
"""
import copy
import hmac
import io
from PIL import Image, ImageOps
from . import annotation_metrics as am, binding, capture, footprint, manifest, session_metrics, tiles, coverage


def benchmark_plan_digest(ledger_digest, index):
    if not manifest._digest(ledger_digest): raise ValueError('ledger digest')
    return am.digest({'version':'benchmark-selection-v0','ledger_digest':ledger_digest,'index':index})


def _global(mask, box, width):
    x,y,u,v=box; rw=u-x
    return {(y+p//rw)*width+x+p%rw for p in mask}


def _local(mask, box, width):
    x,y,u,v=box; rw=u-x
    out=set()
    for p in mask:
        a,b=p%width,p//width
        if not (x<=a<u and y<=b<v): raise ValueError('mask outside source crop')
        out.add((b-y)*rw+a-x)
    if len(out)!=len(mask): raise ValueError('duplicate pixel')
    return out


def _runs(mask):
    out=[]
    for p in sorted(mask):
        if out and sum(out[-1])==p: out[-1][1]+=1
        else: out.append([p,1])
    return out


def _geometry_evidence(raw, ev, size):
    # Called only after source, evidence, format, dimensions and decode verified.
    # Do not accept caller-supplied profiles or reuse manually invented values.
    e=copy.deepcopy(ev);e['width'],e['height']=size
    with Image.open(io.BytesIO(raw)) as im:
        im.load()
        with ImageOps.exif_transpose(im) as oriented, oriented.convert('L') as gray:
            if list(gray.size)!=size: raise ValueError('native size mismatch')
            capture._profile_lines(e,gray)
    return e


def _measure(mask, ev, side, classification, plane, guard):
    w=ev['width']
    if any(not tiles._contains(guard,*plane(x,y),strict=True)
           for p in mask for x,y in footprint._corners(p%w,p//w)):
        return {'resolved':False,'reason':'guard-boundary','ecd_mm':None}
    r=footprint.measure(mask,ev,side,classification=classification)
    # Footprint has numerical tolerance near its floor; stricter benchmark
    # contract does not allow below-floor values into session arithmetic.
    if r['resolved'] and r['ecd_mm']<.30:
        return {'resolved':False,'reason':'below-ecd','ecd_mm':None}
    return r


def evaluate_capture(raw, source_sha256, evidence, evidence_sha256, paper_rects,
                     layout_sha256, annotations, annotation_hashes, *, synthetic=False):
    """Recompute B0 masks and score two predeclared guarded zone crops.

    No supplied predicted masks, ECD arrays or arbitrary crop coordinates.
    All numeric results are diagnostic, including the direction input.
    Annotation failure withholds both scores; B0 refusal is distinguishable.
    """
    r={'status':'refused','reason':None,'integrity_error':False,'synthetic':synthetic is True,
       'kind':'source-bound-B0-diagnostic-v0','source_sha256':source_sha256,'sides':[],
       'direction_input':{'status':'incomparable','reason':'not-scored'},'r1_gate_passed':False}
    def fail(reason, integrity=False):
        r.update(status='refused',reason=reason,integrity_error=integrity,sides=[],
                 direction_input={'status':'incomparable','reason':reason});return r
    try:
        if type(synthetic) is not bool or not isinstance(annotations,list) or len(annotations)!=2 or not isinstance(annotation_hashes,list) or len(annotation_hashes)!=2:
            return fail('annotation-contract',True)
        if not manifest.verify_bytes(raw,source_sha256): return fail('source-hash',True)
        if not hmac.compare_digest(capture.evidence_digest(source_sha256,evidence),evidence_sha256): return fail('evidence-hash',True)
        if not hmac.compare_digest(tiles.capture_layout_digest(source_sha256,evidence_sha256,paper_rects),layout_sha256): return fail('layout-hash',True)
        checked=capture.inspect_capture(raw,source_sha256,evidence,evidence_sha256,synthetic=synthetic)
        if not checked['eligible']: return fail('capture-refused')
        size=checked['native_size'];w,h=size
        plane,zones,guards,boxes=tiles._layout(evidence,w,h,paper_rects)
        ev=_geometry_evidence(raw,evidence,size)
        refs=[]
        for side,box in enumerate(boxes):
            ctx={'source_sha256':source_sha256,'evidence_sha256':evidence_sha256,
                 'layout_sha256':layout_sha256,'native_size':size,'box':list(box),'side':side}
            truth,ignore,classes,excluded=am._read(annotations[side],annotation_hashes[side],ctx,True)
            truth_geo={k:_measure(_global(m,box,w),ev,side,classes[k],plane,guards[side]) for k,m in truth.items()}
            if any(not g['resolved'] for g in truth_geo.values()): return fail('clear-reference-unresolved',True)
            ref_area=coverage.reference(annotations[side],annotation_hashes[side],ctx,plane,zones[side])
            refs.append((ctx,truth_geo,classes,ignore,ref_area))
        calibration=coverage.calibration_diagnostics(evidence,plane)
    except (ValueError,TypeError,ArithmeticError,IndexError,KeyError,AttributeError,OSError,RuntimeError,MemoryError):
        return fail('annotation-or-layout-contract',True)
    result=tiles.run_capture(raw,source_sha256,evidence,evidence_sha256,paper_rects,layout_sha256,synthetic=synthetic)
    if result['status']=='refused': return fail('b0-refused')
    if result['native_size']!=size or len(result['sides'])!=2: return fail('candidate-contract',True)
    scores=[];diameters=[]
    try:
        for side,box in enumerate(boxes):
            ctx,truth_geo,classes,ignore,ref_area=refs[side];s=result['sides'][side]
            if s['side']!=side or s['source_rect']!=list(box) or s['pixel_index_space']!='source-native' or s['source_native_size']!=size:
                raise ValueError('candidate coordinate mismatch')
            masks={a['id']:_local(a['pixels'],box,w) for a in s['candidates']}
            if len(masks)!=len(s['candidates']): raise ValueError('duplicate candidate ID')
            p={'version':'predictions-v1','context':ctx,'objects':[{'id':k,'runs':_runs(m)} for k,m in sorted(masks.items())]}
            # No ground-truth mask or label used to decide candidate geometry.
            pred_geo={k:_measure(_global(m,box,w),ev,side,'isolated',plane,guards[side]) for k,m in masks.items()}
            report=am.score_candidate(annotations[side],annotation_hashes[side],p,am.digest(p),ctx)
            pv={k:g['ecd_mm'] for k,g in pred_geo.items()};tv={k:g['ecd_mm'] for k,g in truth_geo.items()}
            sizes=am.size_errors(report['matches'],pv,tv,classes)
            scores.append({'side':side,'annotation_sha256':annotation_hashes[side],
                'prediction_sha256':am.digest(p),'metrics':report,'size_errors':sizes,
                'truth_geometry':truth_geo,'candidate_geometry':pred_geo,
                'candidate_classification':'B0-proposal-assumption-not-verified-isolation',
                'candidate_zone_pixel_occupancy':s['zone_coverage_px'],
                'candidate_exclusion_reasons':[a['reason'] for a in s['excluded']],
                'candidate_unresolved_geometry':sum(v is None for v in pv.values()),
                'projected_coverage':{'reference':ref_area,'candidate':coverage.candidate(s,pred_geo,plane,zones[side],w,h)}})
            # Candidate-only resolved values; reference never filters this list.
            diameters.append([v for v in pv.values() if v is not None])
    except (ValueError,TypeError,ArithmeticError,KeyError,IndexError,AttributeError,MemoryError):
        return fail('scoring-contract-or-resource',True)
    r.update(status='scored',sides=scores,reason=None,calibration_diagnostics=calibration,
             projected_reference_gate_passed=all(s['projected_coverage']['reference']['provisional_gate_passed'] for s in scores))
    if min(map(len,diameters))<session_metrics.MIN_INSTANCES:
        r['direction_input']={'status':'incomparable','reason':'count'}
    elif max(map(len,diameters))>session_metrics.MAX_INSTANCES:
        r['direction_input']={'status':'incomparable','reason':'resource'}
    else:
        r['direction_input']={'status':'ok','left_ecd_mm':diameters[0],'right_ecd_mm':diameters[1]}
    return r


def evaluate_selected(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,*,synthetic=False):
    """Audit all acquisitions then score every selected frame (no retry substitution).

    Index/inputs contain exactly selected hashes. Integrity error withholds all
    frame scores. Independent labels on rejected frames and full optical/
    annotation acceptance are not provided here, hence the gate stays false.
    """
    r={'status':'refused','reason':None,'kind':'selected-B0-benchmark-diagnostic-v0',
       'synthetic':synthetic is True,'frames':{},'directions':None,'r1_gate_passed':False}
    def fail(reason): r.update(reason=reason,frames={},directions=None);return r
    try:
        if not manifest._digest(expected_digest) or not hmac.compare_digest(benchmark_plan_digest(ledger_digest,index),expected_digest): return fail('benchmark-plan-hash')
        audit=binding.audit(ledger,evidence_index,ledger_digest,artifacts,synthetic=synthetic)
        r['ledger_audit']=audit
        if not audit['verified']: return fail('ledger-integrity')
        expected={v for v in audit['selected'].values() if v is not None}
        if not isinstance(index,dict) or not isinstance(inputs,dict) or set(index)!=expected or set(inputs)!=expected:return fail('selected-artifact-set')
        frames={}
        for h in sorted(expected):
            ix,item=index[h],inputs[h]
            if not isinstance(ix,dict) or set(ix)!={'layout_sha256','annotation_sha256'} or not isinstance(item,dict) or set(item)!={'paper_rects','annotations'}:return fail('selected-artifact-contract')
            raw,ev=artifacts[h]
            f=evaluate_capture(raw,h,ev,evidence_index[h],item['paper_rects'],ix['layout_sha256'],item['annotations'],ix['annotation_sha256'],synthetic=synthetic)
            if f['integrity_error']:return fail('selected-frame-integrity')
            frames[h]=f
        directions=session_metrics.evaluate_primary(ledger,{h:f['direction_input'] for h,f in frames.items()})
    except (ValueError,TypeError,ArithmeticError,KeyError,IndexError,AttributeError,MemoryError):return fail('benchmark-contract-or-resource')
    r.update(status='scored',frames=frames,directions=directions);return r
