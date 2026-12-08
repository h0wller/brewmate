"""Research-only independent annotation inventory and nominal agreement.

Hash binding proves consistency, not identity, blindness, independence or truth.
All attempts, including failed acquisitions, remain in the audit. A decodable
but ineligible image can have native masks, never calibrated ECD agreement.
"""
import hmac
from statistics import median
from . import annotation_metrics as am, benchmark, binding, manifest, tiles

ROLES=('a','b','consensus')


def annotation_plan_digest(ledger_digest,index):
    if not manifest._digest(ledger_digest):raise ValueError('ledger digest')
    return am.digest({'version':'annotation-audit-v0','ledger_digest':ledger_digest,'index':index})


def _score_frame(raw,h,ev,evidence_digest,checked,index,item):
    size=checked['native_size'];eligible=checked['eligible']
    result={'status':'annotation-unavailable','eligible':eligible,'capture_reasons':checked['reasons'],'sides':[],'reason':None}
    if size is None:
        if eligible or index is not None or item is not None:raise ValueError('undecoded capture must not have invented labels')
        result['reason']='no-native-decode';return result
    # Do not let the submitter declare a readable image unavailable. The fixed
    # layout must be supplied, even for an acquisition refused for focus/count.
    if not isinstance(index,dict) or set(index)!={'layout_sha256',*ROLES} or not isinstance(item,dict) or set(item)!={'paper_rects',*ROLES}:raise ValueError('annotation artifact contract')
    ld=index['layout_sha256']
    if not manifest._digest(ld) or not hmac.compare_digest(tiles.capture_layout_digest(h,evidence_digest,item['paper_rects']),ld):raise ValueError('layout hash')
    w,height=size
    plane,zones,guards,boxes=tiles._layout(ev,w,height,item['paper_rects'])
    geo=benchmark._geometry_evidence(raw,ev,size) if eligible else None
    for role in ROLES:
        if not isinstance(index[role],list) or len(index[role])!=2 or not isinstance(item[role],list) or len(item[role])!=2:raise ValueError('both sides required')
    for side,box in enumerate(boxes):
        ctx={'source_sha256':h,'evidence_sha256':evidence_digest,'layout_sha256':ld,'native_size':size,'box':list(box),'side':side}
        parsed={role:am._read(item[role][side],index[role][side],ctx,True) for role in ROLES}
        if len({item[role][side]['annotator_id'] for role in ROLES})!=3:raise ValueError('distinct declared roles required')
        agreement=am.agreement(item['a'][side],index['a'][side],item['b'][side],index['b'][side],ctx)
        ds=None;count=0
        if eligible:
            vals={}
            for role,(masks,_,classes,_) in parsed.items():
                values={}
                for key,mask in masks.items():
                    g=benchmark._measure(benchmark._global(mask,box,w),geo,side,classes[key],plane,guards[side])
                    if not g['resolved']:raise ValueError('unresolved clear label')
                    values[key]=g['ecd_mm']
                vals[role]=values
            differences=[2*abs(vals['a'][a]-vals['b'][b])/(vals['a'][a]+vals['b'][b]) for a,b,_ in agreement['matches']]
            count=len(differences);ds=median(differences) if differences else None
        result['sides'].append({'side':side,'agreement':agreement,'nominal_ecd_matches':count,'median_symmetric_relative_ecd_difference':ds,
          'nominal_agreement_gate_passed':eligible and agreement['instance_gate_passed'] and ds is not None and ds<=.10})
    # Same two readers and third reviewer must own both sides of this frame.
    if any(item[k][0]['annotator_id']!=item[k][1]['annotator_id'] for k in ROLES):raise ValueError('role mismatch across sides')
    result['status']='labeled-eligible' if eligible else 'labeled-capture-refused'
    return result


def audit_annotations(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,*,synthetic=False):
    """Audit all file-bearing attempts, not just selected ones.

    index and inputs must contain the same exact source keys as the capture
    ledger, with explicit null values for nondecodable sources. A decodable
    capture with invalid/missing layout blocks the audit; no quiet omission.
    Selected consensus index can be handed to the benchmark, but the caller
    still needs to bind the complete audit digest and compare the selected index.
    """
    r={'status':'refused','reason':None,'kind':'annotation-audit-diagnostic-v0','synthetic':synthetic is True,
       'frames':{},'slots':{},'no_file_attempts':[],'file_label_inventory_complete':False,
       'selected_consensus_index':{},'independence_verified':False,'r1_gate_passed':False}
    def fail(reason):r.update(reason=reason,frames={},slots={},no_file_attempts=[],selected_consensus_index={},file_label_inventory_complete=False);return r
    try:
        if not manifest._digest(expected_digest) or not hmac.compare_digest(annotation_plan_digest(ledger_digest,index),expected_digest):return fail('annotation-plan-hash')
        audit=binding.audit(ledger,evidence_index,ledger_digest,artifacts,synthetic=synthetic)
        if not audit['verified']:return fail('ledger-integrity')
        if not isinstance(index,dict) or not isinstance(inputs,dict) or set(index)!=set(artifacts) or set(inputs)!=set(artifacts):return fail('annotation-artifact-set')
        frames={};slots={};consensus={};roster=None
        for session in ledger['sessions']:
            for shot in session['shots']:
                slot=session['id']+'/'+shot['slot'];slots[slot]=[]
                for attempt in shot['attempts']:
                    key=slot+'/'+str(attempt['number']);h=attempt['sha256'];slots[slot].append({'attempt':key,'source_sha256':h,'acquisition_status':attempt['status'],'acquisition_reason':attempt['reason']})
                    if h is None:continue
                    raw,ev=artifacts[h];checked=audit['attempts'][key]
                    f=_score_frame(raw,h,ev,evidence_index[h],checked,index[h],inputs[h]);frames[h]=f
                    if f['status']!='annotation-unavailable':
                        ids=tuple(inputs[h][k][0]['annotator_id'] for k in ROLES)
                        if roster is not None and roster!=ids:raise ValueError('declared roster changed')
                        roster=ids
                    if h==audit['selected'][slot]:
                        if f['status']!='labeled-eligible':raise ValueError('selected annotation unavailable')
                        consensus[h]={'layout_sha256':index[h]['layout_sha256'],'annotation_sha256':list(index[h]['consensus'])}
        complete=bool(frames) and not audit['unverifiable_no_file'] and all(f['status']!='annotation-unavailable' for f in frames.values())
    except (ValueError,TypeError,ArithmeticError,KeyError,IndexError,AttributeError,OSError,RuntimeError,MemoryError):return fail('annotation-contract-or-resource')
    r.update(status='audited',reason=None,frames=frames,slots=slots,no_file_attempts=audit['unverifiable_no_file'],file_label_inventory_complete=complete,selected_consensus_index=consensus)
    return r


def evaluate_audited_b0(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,*,synthetic=False):
    """Use only the consensus documents verified by the all-attempt audit.

    This is still a diagnostic and cannot establish independence or physical
    accuracy. Failed acquisition slots never become candidate measurements.
    """
    audited=audit_annotations(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,synthetic=synthetic)
    out={'status':'refused','reason':audited['reason'],'annotation_audit':audited,'benchmark':None,'r1_gate_passed':False}
    if audited['status']!='audited':return out
    selected=audited['selected_consensus_index']
    chosen={h:{'paper_rects':inputs[h]['paper_rects'],'annotations':inputs[h]['consensus']} for h in selected}
    report=benchmark.evaluate_selected(ledger,evidence_index,ledger_digest,artifacts,selected,benchmark.benchmark_plan_digest(ledger_digest,selected),chosen,synthetic=synthetic)
    if report['status']!='scored':
        out['reason']='benchmark-'+str(report['reason']);return out
    out.update(status='scored',reason=None,benchmark=report)
    return out
