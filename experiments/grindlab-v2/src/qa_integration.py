"""J224-03/04 integration, conditional QA checks, not admission.

Trust boundary: expected_qa_sha256 must come from an independently held QA
journal, not the submitted package. A digest check is not authentication.
The existing diagnostic evaluator and verified refusal journal are unchanged.
"""
import hmac
from . import annotation_metrics as am, annotation_audit as aa, binding, benchmark, manifest, phase_receipts as pr, qa_coverage, tiles

ROLES=pr.ROLES


def _verified_acquisition(ledger,evidence_index,ledger_digest,artifacts,synthetic):
    audit=binding.audit(ledger,evidence_index,ledger_digest,artifacts,synthetic=synthetic)
    pr._require(audit['verified'],'ledger-integrity')
    return audit


def _derive_acquisition(ledger,evidence_index,ledger_digest,artifacts,layouts,roster,codebook_sha256,audit,*,synthetic):
    """One shared derivation for pre-label and post-label scope commitments."""
    pr._keys(layouts,artifacts,'layout-inventory')
    pr._require(manifest._digest(codebook_sha256),'codebook-hash')
    pr._keys(roster,(*ROLES,'qa'),'roster-contract')
    pr._require(all(am._id(v) for v in roster.values()) and len(set(roster.values()))==4,'distinct-declared-roles')
    contexts={};geometry={};disposition={'slots':{},'slot_status':{},'stop_reason':ledger.get('stop_reason')}
    for session in ledger['sessions']:
        for shot in session['shots']:
            slot=session['id']+'/'+shot['slot'];rows=[];disposition['slots'][slot]=rows
            disposition['slot_status'][slot]='recorded' if shot['attempts'] else 'stopped'
            for attempt in shot['attempts']:
                key=slot+'/'+str(attempt['number']);h=attempt['sha256'];checked=audit['attempts'][key]
                row={'attempt':key,'source_sha256':h,'evidence_sha256':evidence_index.get(h),
                     'layout_sha256':None,'acquisition_status':attempt['status'],'acquisition_reason':attempt['reason'],
                     'capture_reasons':list(checked.get('reasons',[])), 'status':None,'layout_failure':None,'contexts':[]}
                rows.append(row)
                if h is None:
                    row['status']='declared-no-file';continue
                layout=layouts[h];size=checked['native_size'];eligible=checked['eligible']
                if size is None:
                    pr._require(not eligible and layout is None,'undecodable-labels')
                    row['status']='no-native-decode';continue
                pr._keys(layout,('layout_sha256','paper_rects'),'layout-contract')
                ld=layout['layout_sha256'];raw,ev=artifacts[h]
                pr._require(manifest._digest(ld) and hmac.compare_digest(tiles.capture_layout_digest(h,evidence_index[h],layout['paper_rects']),ld),'layout-hash')
                row['layout_sha256']=ld;w,height=size
                try:
                    plane,zones,guards,boxes=tiles._layout(ev,w,height,layout['paper_rects'])
                except (ValueError,TypeError,ArithmeticError,KeyError,IndexError) as exc:
                    pr._require(not eligible,'eligible-layout-invalid')
                    row['status']='layout-unavailable';row['layout_failure']=str(exc) if isinstance(exc,ValueError) else 'layout-contract';continue
                # Historical status names describe the required labeling route,
                # not the existence or completeness of a pre-label package.
                row['status']='labeled-eligible' if eligible else 'labeled-capture-refused'
                geo=benchmark._geometry_evidence(raw,ev,size) if eligible else None
                for side,box in enumerate(boxes):
                    cid=key.replace('/','.')+'.'+str(side);row['contexts'].append(cid)
                    ctx={'source_sha256':h,'evidence_sha256':evidence_index[h],'layout_sha256':ld,'native_size':size,'box':list(box),'side':side}
                    am._context(ctx);contexts[cid]=ctx
                    if eligible:geometry[cid]=(plane,zones[side],guards[side],geo)
    scope={'version':'qa-scope-proposal-v1','synthetic':synthetic,'ledger_sha256':ledger_digest,
           'codebook_sha256':codebook_sha256,'disposition_sha256':am.digest(disposition),'roster':dict(roster),'contexts':contexts}
    return {'scope':scope,'disposition':disposition,'geometry':geometry,'selected':audit['selected']}


def derive_acquisition_scope(ledger,evidence_index,ledger_digest,artifacts,layouts,roster,codebook_sha256,*,synthetic=False):
    """QA-private pre-label inventory for the existing R1-shaped ledger.

    No annotation or candidate input. `layouts` maps each expected source to
    its layout digest and paper rectangles, or None for undecodable bytes.
    Caller independently validates and freezes the resulting scope BEFORE
    labeling. Do not send this private inventory (slot/side/source identifiers)
    to blinded readers. No admission or evidence of actual custody. A separate
    development-only ledger is required for a different acquisition schedule.
    """
    audit=_verified_acquisition(ledger,evidence_index,ledger_digest,artifacts,synthetic)
    result=_derive_acquisition(ledger,evidence_index,ledger_digest,artifacts,layouts,roster,codebook_sha256,audit,synthetic=synthetic)
    return {k:result[k] for k in ('scope','disposition','selected')}


def derive_scope(ledger,evidence_index,ledger_digest,artifacts,index,inputs,roster,codebook_sha256,*,synthetic=False):
    """Derive scope from acquisition, then validate all three label inventories.

    All stopped/no-file/undecodable/layout-unavailable cases are bound into a
    disposition digest. Refused unreadable geometry must have no invented masks.
    This operation does not adjudicate or admit those cases.
    """
    audit=_verified_acquisition(ledger,evidence_index,ledger_digest,artifacts,synthetic)
    pr._keys(index,artifacts,'annotation-index-inventory');pr._keys(inputs,artifacts,'annotation-input-inventory')
    layouts={}
    for h in artifacts:
        ix,item=index[h],inputs[h]
        if ix is None and item is None:
            layouts[h]=None;continue
        pr._keys(ix,('layout_sha256',*ROLES),'annotation-index-contract');pr._keys(item,('paper_rects',*ROLES),'annotation-input-contract')
        layouts[h]={'layout_sha256':ix['layout_sha256'],'paper_rects':item['paper_rects']}
    derived=_derive_acquisition(ledger,evidence_index,ledger_digest,artifacts,layouts,roster,codebook_sha256,audit,synthetic=synthetic)
    docs={}
    for rows in derived['disposition']['slots'].values():
        for row in rows:
            h=row['source_sha256']
            if h is None:continue
            ix,item=index[h],inputs[h]
            if row['status']=='no-native-decode':
                pr._require(ix is None and item is None,'undecodable-labels');continue
            if row['status']=='layout-unavailable':
                pr._require(all(ix[r]==[] and item[r]==[] for r in ROLES),'unavailable-layout-invented-labels');continue
            for role in ROLES:
                pr._require(isinstance(ix[role],list) and len(ix[role])==2 and isinstance(item[role],list) and len(item[role])==2,'both-sides-required')
            for cid in row['contexts']:
                ctx=derived['scope']['contexts'][cid];side=ctx['side'];docs[cid]={r:item[r][side] for r in ROLES}
                for role in ROLES:
                    am._read(docs[cid][role],ix[role][side],ctx,True)
                    pr._require(docs[cid][role]['annotator_id']==roster[role],'document-roster')
    derived['documents']=docs
    return derived


def _measure_clear(ctx,doc,digest,geometry):
    """Use the final coverage geometry contract for each original clear mask.

    This is also the QA pre-commit check; neither caller may replace source
    geometry with nominal numbers supplied by a reader.
    """
    plane,zone,guard,geo=geometry
    masks,_,classes,_=am._read(doc,digest,ctx,True)
    for key,mask in masks.items():
        yield key,benchmark._measure(benchmark._global(mask,ctx['box'],ctx['native_size'][0]),geo,ctx['side'],classes[key],plane,guard)


def _coverage(derived,index):
    out={};contexts=derived['scope']['contexts']
    for cid,geometry in derived['geometry'].items():
        plane,zone,_,_=geometry
        ctx=contexts[cid];h=ctx['source_sha256'];side=ctx['side'];docs=derived['documents'][cid]
        vals={}
        for role in ('a','b'):
            v={}
            for k,g in _measure_clear(ctx,docs[role],index[h][role][side],geometry):
                pr._require(g['resolved'],'unresolved-clear-label')
                v[k]=g['ecd_mm']
            vals[role]=v
        out.setdefault(h,{})[side]=qa_coverage.evaluate_side(docs['a'],index[h]['a'][side],docs['b'],index[h]['b'][side],ctx,plane,zone,vals['a'],vals['b'])
    return out


def evaluate_qa_b0(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,receipts,decisions,*,qa_record,expected_qa_sha256,synthetic=False):
    """Verify QA anchors before candidate evaluation; keep diagnostics distinct.

    No field is ever admitted, including structurally consistent real inputs.
    QA must actually hold the expected journal hash independently; recomputing
    it from untrusted input is outside this API's trust contract.
    """
    qa={'kind':'qa-integration-not-admission','reason':None,'receipt_chain_consistent':False,
        'selected_coverage_passed':False,'structural_checks_passed':False,'coverage':{},'disposition':None,
        'independence_verified':False,'reference_admitted':False,'r1_gate_passed':False}
    try:
        pr._keys(qa_record,('version','ledger_sha256','annotation_plan_sha256','codebook_sha256','roster','anchors'),'qa-journal-contract')
        pr._hash(qa_record,expected_qa_sha256,'qa-journal-hash')
        pr._require(qa_record['version']=='qa-journal-v1' and qa_record['ledger_sha256']==ledger_digest and qa_record['annotation_plan_sha256']==expected_digest,'qa-journal-scope')
        pr._hash({'version':'annotation-audit-v0','ledger_digest':ledger_digest,'index':index},expected_digest,'annotation-plan-hash')
        derived=derive_scope(ledger,evidence_index,ledger_digest,artifacts,index,inputs,qa_record['roster'],qa_record['codebook_sha256'],synthetic=synthetic)
        chain=pr._verify_chain(derived['scope'],derived['documents'],decisions,receipts,qa_record['anchors'],synthetic=synthetic)
        qa['disposition']=derived['disposition'];qa['phase_verification']=chain
        pr._require(chain['receipt_chain_consistent'],chain['reason'] or 'qa-chain')
        qa['receipt_chain_consistent']=True
        qa['coverage']=_coverage(derived,index)
        selected={h for h in derived['selected'].values() if h is not None}
        qa['selected_coverage_passed']=bool(selected) and all(set(qa['coverage'].get(h,{}))=={0,1} and all(v['passed'] for v in qa['coverage'][h].values()) for h in selected)
        if not qa['selected_coverage_passed']:qa['reason']='selected-coverage-failed'
    except (ValueError,TypeError,KeyError,IndexError,AttributeError,ArithmeticError,OSError,RuntimeError,MemoryError,RecursionError) as exc:
        qa['reason']=str(exc) if isinstance(exc,ValueError) else 'qa-contract-or-resource'
    # Existing verified journal and explicit diagnostic contract remain
    # available even when QA fails; never promote an untrusted consensus.
    out=aa.evaluate_audited_b0(ledger,evidence_index,ledger_digest,artifacts,index,expected_digest,inputs,synthetic=synthetic)
    qa['structural_checks_passed']=qa['receipt_chain_consistent'] and qa['selected_coverage_passed'] and out['status']=='diagnostic-scored'
    if not qa['structural_checks_passed'] and qa['reason'] is None:qa['reason']='diagnostic-audit-refused'
    out.update(qa=qa,independence_verified=False)
    return out
