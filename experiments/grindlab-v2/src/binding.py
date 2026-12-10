"""Research ledger-to-capture consistency audit, not authenticated provenance.

The caller stores the expected plan digest independently before model inference.
All attempts remain visible; an integrity error disables *all* selected inputs.
No-file failures are declarations and never verified as physical events.
"""
import hashlib
import hmac
import json
from . import manifest, capture


def plan_digest(ledger, index):
    raw=json.dumps({'version':'r1-bound-ledger-v1','ledger':ledger,'evidence_index':index},
                   sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
    if len(raw)>2_000_000: raise ValueError('plan resource')
    return hashlib.sha256(raw).hexdigest()


def audit(ledger,index,expected_digest,artifacts,*,synthetic=False):
    """Replay capture checks for every file-bearing attempt, without inference.

    index maps source SHA256 to its independently frozen evidence digest;
    artifacts maps the same keys to (raw bytes, manual evidence). The result
    is consistency evidence only. Refusal reasons are never relabeled success.
    """
    slots={f'S{i+1}/{s}':None for i,seq in enumerate(manifest.SCHEDULE) for s in seq}
    return _audit(ledger,index,expected_digest,artifacts,slots,plan_digest,manifest.validate,manifest.selected_attempts,synthetic=synthetic)


def _audit(ledger,index,expected_digest,artifacts,slots,digest_plan,validate_plan,select,*,synthetic):
    """Shared replay for separately validated, domain-separated research ledgers."""
    r={'verified':False,'synthetic':synthetic is True,'errors':[], 'selected':slots,
       'attempts':{},'unverifiable_no_file':[]}
    errors=r['errors']
    if type(synthetic) is not bool or not isinstance(ledger,dict) or ledger.get('synthetic',False) is not synthetic:
        errors.append('synthetic-mode');return r
    try:
        if not manifest._digest(expected_digest) or not hmac.compare_digest(digest_plan(ledger,index),expected_digest):
            errors.append('plan-hash');return r
        errors.extend(validate_plan(ledger))
    except (ValueError,TypeError,OverflowError,RecursionError):
        errors.append('plan-invalid');return r
    if errors: return r
    required={a['sha256'] for s in ledger['sessions'] for q in s['shots'] for a in q['attempts'] if a['sha256'] is not None}
    if not isinstance(index,dict) or set(index)!=required or not all(manifest._digest(v) for v in index.values()):
        errors.append('evidence-index');return r
    if not isinstance(artifacts,dict):
        errors.append('artifact-set');return r
    # Exact inventory is mandatory for selection. A mismatch does not erase
    # independently verifiable expected siblings from the diagnostic journal.
    # Never inspect or report unexpected artifacts as acquisition attempts.
    if set(artifacts)!=required:
        errors.append('artifact-set')
    for s in ledger['sessions']:
        for q in s['shots']:
            slot=s['id']+'/'+q['slot']
            for a in q['attempts']:
                key=slot+'/'+str(a['number']);h=a['sha256']
                if h is None:
                    r['unverifiable_no_file'].append(key)
                    r['attempts'][key]={'status':'declared-no-file','reason':'capture'}
                    continue
                if h not in artifacts:
                    errors.append(key+':artifact-missing');continue
                item=artifacts[h]
                if not isinstance(item,tuple) or len(item)!=2 or not manifest.verify_bytes(item[0],h):
                    errors.append(key+':source-hash');continue
                raw,ev=item
                try:
                    if not hmac.compare_digest(capture.evidence_digest(h,ev),index[h]):
                        errors.append(key+':evidence-hash');continue
                    result=capture.inspect_capture(raw,h,ev,index[h],synthetic=synthetic)
                except (ValueError,TypeError,OverflowError,RecursionError):
                    errors.append(key+':evidence-invalid');continue
                r['attempts'][key]=result
                if any(reason in ('source-hash','evidence-hash') for reason in result['reasons']):
                    errors.append(key+':integrity');continue
                if a['status']=='pass':
                    if not result['eligible']: errors.append(key+':declared-pass-refused')
                else:
                    reasons={('capture' if v=='format' else v) for v in result['reasons']}
                    if result['eligible'] or a['reason'] not in reasons:
                        errors.append(key+':declared-failure-mismatch')
    if not errors:
        r['verified']=True
        r['selected']=select(ledger)
    return r
