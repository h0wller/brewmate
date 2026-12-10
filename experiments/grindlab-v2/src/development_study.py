"""Proposed six-frame development-only coverage study, never R1 admission.

Reuse source-byte replay, native geometry, phase commitments and coverage.
The QA record and its expected hash must come from separate custody. No
candidate inference, threshold fitting, physical uncertainty or independence
claim. Study IDs and batch identifiers cannot prove physical separation.
"""
import hmac
import hashlib
import json
from . import annotation_metrics as am, binding, manifest, phase_receipts as pr, qa_integration as qi

PROTOCOL = 'development-coverage-v1'
# Fine aliquots F1/F2 are from the same freshly prepared fine batch in each
# session. They are separate representative aliquots, not independent samples.
SCHEDULE = ((('FM','F1','M1'),('FC','C1','F2')),
            (('FC','F2','C1'),('FM','M1','F1')),
            (('FM','F1','M1'),('FC','C1','F2')))
STOP_REASONS = {'interrupted','safety','scale-unavailable','annotation-unavailable'}
FAILURES = manifest.FAILURES
ROLES = pr.ROLES


def _study_id(value):
    return manifest._id(value) and value.startswith('DEV-') and 4<len(value)<=32


def slots(study_id):
    if not _study_id(study_id): raise ValueError('development-study-id')
    return {f'{study_id}-D{i}/{slot}':None for i,seq in enumerate(SCHEDULE,1) for slot,_,_ in seq}


def validate(ledger):
    """Strictly distinct development schedule, no invented R1 slots."""
    errors=[]
    if (not isinstance(ledger,dict) or set(ledger)!={'protocol','study_id','synthetic','sessions','stop_reason'}
        or ledger.get('protocol')!=PROTOCOL or not _study_id(ledger.get('study_id')) or type(ledger.get('synthetic')) is not bool):
        return ['development-protocol']
    sessions=ledger['sessions'];stop=ledger['stop_reason']
    if not isinstance(sessions,list) or len(sessions)!=3:return ['development-sessions']
    if stop is not None and (not isinstance(stop,str) or stop not in STOP_REASONS):errors.append('stop-reason')
    stopped=False;hashes=set();batches=set()
    for i,(session,schedule) in enumerate(zip(sessions,SCHEDULE),1):
        sid=f"{ledger['study_id']}-D{i}"
        if not isinstance(session,dict) or set(session)!={'id','split','batches','shots'}:
            errors.append(sid+':session-contract');continue
        if session['id']!=sid or session['split']!='development':errors.append(sid+':session-id-or-split')
        b=session['batches']
        if not isinstance(b,dict) or set(b)!={'F','M','C'} or not all(manifest._id(v) and v.startswith(sid+'-') for v in b.values()):errors.append(sid+':batches')
        else:
            for v in b.values():
                if v in batches:errors.append(sid+':batch-reuse')
                batches.add(v)
        shots=session['shots']
        if not isinstance(shots,list) or len(shots)!=2:errors.append(sid+':missing-slots');continue
        for q,(slot,left,right) in zip(shots,schedule):
            key=sid+'/'+slot
            if not isinstance(q,dict) or set(q)!={'slot','left','right','attempts','not_run'} or (q['slot'],q['left'],q['right'])!=(slot,left,right):
                errors.append(key+':schedule');continue
            attempts=q['attempts']
            if attempts==[] and q['not_run']=='stopped':
                if stop is None:errors.append(key+':unexplained-stop')
                stopped=True;continue
            if stopped or q['not_run'] is not None:errors.append(key+':attempt-after-stop-or-invalid-marker')
            if not isinstance(attempts,list) or len(attempts) not in (1,2):errors.append(key+':attempt-count');continue
            for j,a in enumerate(attempts,1):
                ap=key+'/'+str(j)
                if not isinstance(a,dict) or set(a)!={'number','sha256','status','reason'}:errors.append(ap+':attempt-contract');continue
                if type(a['number']) is not int or a['number']!=j:errors.append(ap+':attempt-order')
                h=a['sha256'];status=a['status'];reason=a['reason']
                if h is None and status=='fail' and reason=='capture':pass
                elif not manifest._digest(h):errors.append(ap+':hash')
                elif h in hashes:errors.append(ap+':duplicate-hash')
                else:hashes.add(h)
                if status=='pass':
                    if reason is not None:errors.append(ap+':pass-reason')
                    if j<len(attempts):errors.append(ap+':retry-after-pass')
                elif status=='fail':
                    if not isinstance(reason,str) or reason not in FAILURES:errors.append(ap+':failure-reason')
                else:errors.append(ap+':status')
    if stop is not None and not stopped:errors.append('stop-without-skipped-slots')
    return errors


def plan_digest(ledger,index):
    raw=json.dumps({'version':'development-bound-ledger-v1','ledger':ledger,'evidence_index':index},
                   sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
    if len(raw)>2_000_000:raise ValueError('plan resource')
    return hashlib.sha256(raw).hexdigest()


def _selected(ledger):
    if validate(ledger):raise ValueError('invalid development ledger')
    return {s['id']+'/'+q['slot']:next((a['sha256'] for a in q['attempts'] if a['status']=='pass'),None)
            for s in ledger['sessions'] for q in s['shots']}


def _replay(ledger,index,digest,artifacts,synthetic):
    return binding._audit(ledger,index,digest,artifacts,{},plan_digest,validate,_selected,synthetic=synthetic)


def _plan_verified(ledger,index,digest,synthetic):
    try:
        return (type(synthetic) is bool and isinstance(ledger,dict) and ledger.get('synthetic') is synthetic
                and manifest._digest(digest) and hmac.compare_digest(plan_digest(ledger,index),digest) and not validate(ledger))
    except (ValueError,TypeError,OverflowError,RecursionError):return False


def _report(ledger,index,digest,audit,synthetic):
    report={'kind':'development-acquisition-only','verified':audit['verified'],'plan_verified':False,
            'errors':list(audit['errors']),'slots':{},'slot_status':{},'stop_reason':None}
    if not _plan_verified(ledger,index,digest,synthetic):return report
    report['plan_verified']=True;report['stop_reason']=ledger['stop_reason']
    for s in ledger['sessions']:
        for q in s['shots']:
            slot=s['id']+'/'+q['slot'];rows=[];report['slots'][slot]=rows
            report['slot_status'][slot]='stopped' if not q['attempts'] else 'recorded' if audit['verified'] else 'integrity-blocked'
            for a in q['attempts']:
                key=slot+'/'+str(a['number']);h=a['sha256'];checked=audit['attempts'].get(key)
                if checked is None or any(e.startswith(key+':') for e in audit['errors']):continue
                no_file=h is None
                if not no_file and any(v in ('source-hash','evidence-hash') for v in checked['reasons']):continue
                rows.append({'attempt':key,'source_sha256':h,'acquisition_status':a['status'],'acquisition_reason':a['reason'],
                             'verification':'declared-no-file' if no_file else 'capture-verified',
                             'capture_reasons':['capture'] if no_file else list(checked['reasons']),
                             'selected':audit['verified'] and h is not None and h==audit['selected'][slot]})
    return report


def acquisition_report(ledger,index,digest,artifacts,*,synthetic=False):
    """Bound acquisition receipts, no labels. Missing/extra files block selection."""
    return _report(ledger,index,digest,_replay(ledger,index,digest,artifacts,synthetic),synthetic)


def prelabel(ledger,index,digest,artifacts,layouts,roster,codebook_sha256,*,synthetic=False):
    """QA-private scope before annotations; never give allocation to readers."""
    audit=_replay(ledger,index,digest,artifacts,synthetic)
    pr._require(audit['verified'],'ledger-integrity')
    r=qi._derive_acquisition(ledger,index,digest,artifacts,layouts,roster,codebook_sha256,audit,synthetic=synthetic)
    return {k:r[k] for k in ('scope','disposition','selected')}


def _summarize(report,ledger,audit):
    statuses=('coverage-pass','coverage-fail','acquisition-refused','not-run','integrity-blocked','qa-unavailable')
    report['by_fraction']={f:{'planned':0,**dict.fromkeys(statuses,0)} for f in ('F','M','C')}
    report['side_reports']=[]
    if not report['acquisition']['plan_verified']:return
    for s in ledger['sessions']:
        for q in s['shots']:
            slot=s['id']+'/'+q['slot'];h=audit['selected'].get(slot) if audit['verified'] else None
            for side,aliquot in enumerate((q['left'],q['right'])):
                fraction=aliquot[0];value=report['coverage'].get(h,{}).get(side)
                status=('not-run' if not q['attempts'] else 'integrity-blocked' if not audit['verified'] else
                        'acquisition-refused' if h is None else 'qa-unavailable' if value is None else
                        'coverage-pass' if value['passed'] else 'coverage-fail')
                report['side_reports'].append({'slot':slot,'side':side,'fraction':fraction,'batch_id':s['batches'][fraction],
                                               'source_sha256':h,'status':status,'coverage':value})
                report['by_fraction'][fraction]['planned']+=1;report['by_fraction'][fraction][status]+=1
    report['all_planned_frames_covered']=len(report['side_reports'])==12 and all(v['status']=='coverage-pass' for v in report['side_reports'])


def evaluate(ledger,index,digest,artifacts,layouts,documents,decisions,receipts,*,qa_record,expected_qa_sha256,synthetic=False):
    """Descriptive coverage of verified development inputs, not model scores.

    QA anchors must be obtained independently, never derived from documents.
    Exact acquisition context inventory comes from the source bytes and layout.
    Per-reader and per-side arithmetic reused from J224-03. No pooled rescue.
    """
    report={'kind':'development-coverage-diagnostic-v1','synthetic':synthetic is True,'reason':None,
            'receipt_chain_consistent':False,'coverage':{},'disposition':None,'all_planned_frames_covered':False,
            'reference_admitted':False,'independence_verified':False,'r1_gate_passed':False,'admitted_benchmark':None}
    audit=_replay(ledger,index,digest,artifacts,synthetic)
    acq=_report(ledger,index,digest,audit,synthetic);report.update(acquisition=acq,slots=acq['slots'])
    try:
        pr._require(audit['verified'],'ledger-integrity')
        pr._keys(qa_record,('version','ledger_sha256','codebook_sha256','roster','anchors'),'qa-journal-contract')
        pr._hash(qa_record,expected_qa_sha256,'qa-journal-hash')
        pr._require(qa_record['version']=='qa-development-journal-v1' and qa_record['ledger_sha256']==digest,'qa-journal-scope')
        d=qi._derive_acquisition(ledger,index,digest,artifacts,layouts,qa_record['roster'],qa_record['codebook_sha256'],audit,synthetic=synthetic)
        report['disposition']=d['disposition']
        chain=pr._verify_chain(d['scope'],documents,decisions,receipts,qa_record['anchors'],synthetic=synthetic)
        report['phase_verification']=chain
        pr._require(chain['receipt_chain_consistent'],chain['reason'] or 'qa-chain')
        report['receipt_chain_consistent']=True;d['documents']=documents
        # All hashes come from the already verified phase receipts, not from
        # caller-supplied ECD or a new self-issued annotation digest.
        doc_index={}
        for cid,ctx in d['scope']['contexts'].items():
            h=ctx['source_sha256'];side=ctx['side']
            ix=doc_index.setdefault(h,{r:[None,None] for r in ROLES})
            for role in ROLES:ix[role][side]=receipts[role]['documents'][cid]
        report['coverage']=qi._coverage(d,doc_index)
    except (ValueError,TypeError,KeyError,IndexError,AttributeError,ArithmeticError,OSError,RuntimeError,MemoryError,RecursionError) as exc:
        report['reason']=str(exc) if isinstance(exc,ValueError) else 'development-contract-or-resource'
        report['coverage']={}
    _summarize(report,ledger,audit)
    return report


def exclusions(ledger,index,digest,artifacts,*,synthetic=False):
    """Export all verified file hashes for R1 leakage checks and reserve IDs.

    No-file/stopped sessions still reserve their declared batch IDs separately;
    R1's existing development list represents file-bearing entries only.
    QA must compare reserved IDs as well before any R1 plan is considered.
    """
    audit=_replay(ledger,index,digest,artifacts,synthetic)
    pr._require(audit['verified'],'ledger-integrity')
    entries=[];sessions=[];batches=[]
    for s in ledger['sessions']:
        ids=sorted(s['batches'].values());sessions.append(s['id']);batches.extend(ids)
        entries.extend({'session_id':s['id'],'batch_ids':ids,'sha256':a['sha256']} for q in s['shots'] for a in q['attempts'] if a['sha256'] is not None)
    return {'kind':'development-exclusion-inventory','synthetic':synthetic,'ledger_sha256':digest,
            'entries':entries,'reserved_session_ids':sessions,'reserved_batch_ids':batches}
