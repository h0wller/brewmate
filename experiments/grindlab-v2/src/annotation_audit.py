"""Research-only independent annotation inventory and nominal agreement.

Hash binding proves consistency, not identity, blindness, independence or truth.
All attempts, including failed acquisitions, remain in the audit. A decodable
but ineligible image can have native masks, never calibrated ECD agreement.
"""
import hmac
from statistics import median
from . import annotation_metrics as am, benchmark, binding, manifest, tiles

ROLES=('a','b','consensus')
# Proposed for the next protocol revision; not a new frozen R1 gate.
MIN_MATCHED_LABELS_PROPOSAL=50


class LayoutUnavailable(ValueError):
    """A refused acquisition has a hash-bound but unusable layout."""


def _reference_side(eligible,agreement,count,gate,parsed):
    """Keep the conditional gate distinct from admission, which remains blocked."""
    reasons=['independence-unverified','agreement-coverage-unfrozen','adjudication-receipts-unverified']
    if not eligible: reasons.append('capture-refused')
    if not gate: reasons.append('nominal-agreement-failed')
    if count<MIN_MATCHED_LABELS_PROPOSAL: reasons.append('insufficient-matched-labels')
    a,b=len(parsed['a'][0]),len(parsed['b'][0])
    ar,br=agreement['a_excluded_by_other'],agreement['b_excluded_by_other']
    if ar or br: reasons.append('mutual-resolvability-exclusions')
    return {'status':'blocked','admitted':False,'nominal_gate_passed':gate,'reasons':reasons,
            'minimum_matched_labels_proposal':MIN_MATCHED_LABELS_PROPOSAL,
            'a_clear_count':a,'b_clear_count':b,
            'a_clear_retained_fraction':(a-ar)/a if a else None,
            'b_clear_retained_fraction':(b-br)/b if b else None}


def _admission(frames,selected,verified,receipts):
    frame_reports={}
    for h,f in frames.items():
        sides=[s['reference_admission'] for s in f['sides']]
        passed=len(sides)==2 and all(s['nominal_gate_passed'] for s in sides)
        reasons=sorted({v for s in sides for v in s['reasons']})
        if not sides:reasons.append('annotation-unavailable')
        frame_reports[h]={'status':'blocked','admitted':False,'nominal_gate_passed':passed,'reasons':reasons}
    # Preserve explicit blocked admission records even when all numeric frame
    # scores must be withheld after a failure elsewhere in the dataset.
    for rows in receipts.values():
        for row in rows:
            h=row['source_sha256']
            if h is not None and h not in frame_reports:
                frame_reports[h]={'status':'blocked','admitted':False,'nominal_gate_passed':False,
                                  'reasons':['audit-refused',row['annotation_status']]}
    sessions={}
    for i,seq in enumerate(manifest.SCHEDULE,1):
        sid=f'S{i}';slots={sid+'/'+s:frame_reports.get(selected.get(sid+'/'+s)) for s in seq}
        # Do not silently drop incomparable or stopped slots from the session.
        passed=verified and all(v is not None and v['nominal_gate_passed'] for v in slots.values())
        reasons=sorted({reason for v in slots.values() if v is not None for reason in v['reasons']})
        if any(v is None for v in slots.values()):reasons.append('missing-or-refused-slot')
        if not verified:reasons.append('audit-refused')
        sessions[sid]={'status':'blocked','admitted':False,'nominal_gate_passed':passed,'reasons':reasons,'slots':slots}
    return {'status':'blocked','admitted':False,'reasons':['independent-reference-admission-not-implemented'],
            'frames':frame_reports,'sessions':sessions}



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
    try:
        plane,zones,guards,boxes=tiles._layout(ev,w,height,item['paper_rects'])
    except (ValueError,TypeError,ArithmeticError,KeyError,IndexError) as exc:
        # Only an already-refused, hash-bound capture can get this diagnostic
        # classification. It is not permission to omit labels or rescue R1.
        if not eligible:raise LayoutUnavailable('layout-unavailable') from exc
        raise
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
        gate=eligible and agreement['instance_gate_passed'] and ds is not None and ds<=.10
        result['sides'].append({'side':side,'agreement':agreement,'nominal_ecd_matches':count,'median_symmetric_relative_ecd_difference':ds,
          'nominal_agreement_gate_passed':gate,'reference_admission':_reference_side(eligible,agreement,count,gate,parsed)})
    # Same two readers and third reviewer must own both sides of this frame.
    if any(item[k][0]['annotator_id']!=item[k][1]['annotator_id'] for k in ROLES):raise ValueError('role mismatch across sides')
    result['status']='labeled-eligible' if eligible else 'labeled-capture-refused'
    return result


def _ledger_receipts(r,ledger,evidence_index,ledger_digest,audit,synthetic):
    """Only expose bound ledger metadata and individually verified attempts.

    No-file entries are explicit declarations, not verified acquisition events.
    A bad ledger digest or structural contract permits no attempt receipts.
    """
    r['ledger_verified']=audit['verified'];r['ledger_errors']=list(audit['errors'])
    try:
        if (type(synthetic) is not bool or not isinstance(ledger,dict)
            or ledger.get('synthetic',False) is not synthetic
            or not manifest._digest(ledger_digest)
            or not hmac.compare_digest(binding.plan_digest(ledger,evidence_index),ledger_digest)
            or manifest.validate(ledger)):return {}
    except (ValueError,TypeError,OverflowError,RecursionError):return {}
    r['ledger_plan_verified']=True;r['stop_reason']=ledger.get('stop_reason')
    rows={}
    for session in ledger['sessions']:
        for shot in session['shots']:
            slot=session['id']+'/'+shot['slot'];r['slots'][slot]=[]
            r['slot_status'][slot]='stopped' if not shot['attempts'] else 'recorded' if audit['verified'] else 'integrity-blocked'
            for attempt in shot['attempts']:
                key=slot+'/'+str(attempt['number']);h=attempt['sha256']
                checked=audit['attempts'].get(key)
                if checked is None or any(e.startswith(key+':') for e in audit['errors']):continue
                no_file=h is None
                if not no_file and any(v in ('source-hash','evidence-hash') for v in checked['reasons']):continue
                row={'attempt':key,'source_sha256':h,'acquisition_status':attempt['status'],
                     'acquisition_reason':attempt['reason'],'verification':'declared-no-file' if no_file else 'capture-verified',
                     'selected':audit['verified'] and h is not None and h==audit['selected'][slot],
                     'capture_reasons':['capture'] if no_file else list(checked['reasons']),
                     'annotation_status':'no-file' if no_file else 'not-audited','annotation_reason':None}
                r['slots'][slot].append(row)
                if no_file:r['no_file_attempts'].append(key)
                else:rows[h]=row
    return rows


def audit_annotations(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,*,synthetic=False):
    """Audit all file-bearing attempts, not just selected ones.

    Acquisition receipts survive annotation failures; no scores survive an
    integrity/contract failure. The special layout-unavailable report does not
    permit skipping labels or admission of a failed-layout dataset.
    """
    r={'status':'refused','reason':None,'kind':'annotation-audit-diagnostic-v1','synthetic':synthetic is True,
       'frames':{},'slots':{},'slot_status':{},'stop_reason':None,'no_file_attempts':[],
       'ledger_verified':False,'ledger_plan_verified':False,'ledger_errors':[],
       'file_label_inventory_complete':False,'selected_consensus_index':{},
       'independence_verified':False,'r1_gate_passed':False}
    def fail(reason):
        r.update(reason=reason,frames={},selected_consensus_index={},file_label_inventory_complete=False)
        return r
    try:
        # Verify acquisition independently of annotation input so a bad label
        # digest cannot erase an already verified acquisition history.
        audit=binding.audit(ledger,evidence_index,ledger_digest,artifacts,synthetic=synthetic)
        rows=_ledger_receipts(r,ledger,evidence_index,ledger_digest,audit,synthetic)
        if not audit['verified']:return fail('ledger-integrity')
        if not manifest._digest(expected_digest) or not hmac.compare_digest(annotation_plan_digest(ledger_digest,index),expected_digest):return fail('annotation-plan-hash')
        if not isinstance(index,dict) or not isinstance(inputs,dict) or set(index)!=set(artifacts) or set(inputs)!=set(artifacts):return fail('annotation-artifact-set')
        frames={};consensus={};roster=None;failed=False
        for h,row in rows.items():
            key=row['attempt'];slot=key.rsplit('/',1)[0]
            try:
                raw,ev=artifacts[h];checked=audit['attempts'][key]
                f=_score_frame(raw,h,ev,evidence_index[h],checked,index[h],inputs[h])
                if f['status']!='annotation-unavailable':
                    ids=tuple(inputs[h][k][0]['annotator_id'] for k in ROLES)
                    if roster is not None and roster!=ids:raise ValueError('declared roster changed')
                    roster=ids
                if h==audit['selected'][slot]:
                    if f['status']!='labeled-eligible':raise ValueError('selected annotation unavailable')
                    consensus[h]={'layout_sha256':index[h]['layout_sha256'],'annotation_sha256':list(index[h]['consensus'])}
                frames[h]=f;row.update(annotation_status=f['status'],annotation_reason=f['reason'])
            except LayoutUnavailable:
                failed=True;row.update(annotation_status='layout-unavailable',annotation_reason='hash-bound-refused-capture-layout-invalid')
            except (ValueError,TypeError,ArithmeticError,KeyError,IndexError,AttributeError,OSError,RuntimeError,MemoryError):
                failed=True;row.update(annotation_status='annotation-refused',annotation_reason='annotation-contract-or-resource')
        if failed:return fail('annotation-contract-or-resource')
        complete=bool(frames) and not audit['unverifiable_no_file'] and all(f['status']!='annotation-unavailable' for f in frames.values())
    except (ValueError,TypeError,ArithmeticError,KeyError,IndexError,AttributeError,OSError,RuntimeError,MemoryError,RecursionError):return fail('annotation-contract-or-resource')
    r.update(status='audited',reason=None,frames=frames,file_label_inventory_complete=complete,selected_consensus_index=consensus)
    return r


def evaluate_audited_b0(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,*,synthetic=False):
    """Diagnostic-only benchmark, explicitly separate from reference admission.

    `benchmark` is a fail-closed legacy field, always null. Consumers must
    opt into `diagnostic_benchmark`. No admitted output exists in this revision.
    """
    audited=audit_annotations(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,synthetic=synthetic)
    selected_slots={slot:next((row['source_sha256'] for row in rows if row['selected']),None) for slot,rows in audited['slots'].items()}
    out={'status':'refused','reason':audited['reason'],'annotation_audit':audited,'benchmark':None,
         'diagnostic_benchmark':None,'admitted_benchmark':None,
         'reference_admission':_admission(audited['frames'],selected_slots,audited['status']=='audited',audited['slots']),
         'r1_gate_passed':False}
    if audited['status']!='audited':return out
    selected=audited['selected_consensus_index']
    chosen={h:{'paper_rects':inputs[h]['paper_rects'],'annotations':inputs[h]['consensus']} for h in selected}
    report=benchmark.evaluate_selected(ledger,evidence_index,ledger_digest,artifacts,selected,benchmark.benchmark_plan_digest(ledger_digest,selected),chosen,synthetic=synthetic)
    if report['status']!='scored':
        out['reason']='benchmark-'+str(report['reason']);return out
    report.update(engine_kind=report['kind'],kind='diagnostic-only',status='diagnostic-scored',reference_admitted=False)
    out.update(status='diagnostic-scored',reason=None,diagnostic_benchmark=report)
    return out
