"""Synthetic-only proposal for independently held annotation phase commitments.

Expected hashes MUST come from a separately trusted QA record. This module
checks consistency of supplied commitments, not who made them, when they were
made, what the reviewer saw, or whether the decisions are scientifically sound.
No capture, candidate evaluation or reference admission is performed here.
"""
import hmac
from . import annotation_metrics as am, manifest

ROLES=('a','b','consensus')
MAX_TILES=48  # 12 planned slots, at most two attempts and two sides
MAX_DECISIONS=3*(512+1)


def _require(condition,reason):
    if not condition:raise ValueError(reason)


def _keys(doc,keys,reason):
    _require(isinstance(doc,dict) and set(doc)==set(keys),reason)


def _hash(doc,expected,reason):
    _require(manifest._digest(expected) and hmac.compare_digest(am.digest(doc),expected),reason)


def _inventory(doc):
    # IDs are role-local. Identity alone never establishes correspondence.
    objects={obj['id']:{'class':obj['class'],'runs':obj['runs']} for obj in doc['objects']}
    if doc['ignore_runs']:objects['@ignore']={'class':'unclassified-ignore','runs':doc['ignore_runs']}
    return objects


def _decisions(docs,decisions,reviewer):
    inventory={role:_inventory(docs[role]) for role in ROLES}
    _require(isinstance(decisions,list) and len(decisions)<=MAX_DECISIONS,'decision-budget')
    seen={role:set() for role in ROLES}
    for row in decisions:
        _keys(row,('members','reviewer_id','kind','reason'),'decision-contract')
        _require(row['reviewer_id']==reviewer,'decision-reviewer')
        _require(isinstance(row['reason'],str) and 0<len(row['reason'].strip())<=512 and len(row['reason'])<=512,'decision-reason')
        _require(row['kind'] in ('unchanged','reviewed-change'),'decision-kind')
        members=row['members'];_keys(members,ROLES,'decision-members')
        content={}
        for role in ROLES:
            ids=members[role];_require(isinstance(ids,list) and len(ids)<=len(inventory[role]),'decision-members')
            _require(all(isinstance(i,str) and i in inventory[role] and i not in seen[role] for i in ids),'decision-object')
            _require(len(set(ids))==len(ids),'duplicate-decision-object')
            seen[role].update(ids);content[role]=[inventory[role][i] for i in ids]
        _require(any(content.values()),'empty-decision')
        if row['kind']=='unchanged':
            _require(all(len(content[role])==1 for role in ROLES) and content['a']==content['b']==content['consensus'],'false-unchanged')
    _require(all(seen[role]==set(inventory[role]) for role in ROLES),'incomplete-decisions')


def _verify_chain(scope,documents,decisions,receipts,anchors,*,synthetic):
    """Structural consistency only. The caller must independently verify
    acquisition scope and retrieve the expected anchors from QA custody.
    This internal helper authenticates neither custody nor chronology.
    """
    report={'kind':'qa-phase-structural-only','status':'refused','reason':None,
            'receipt_chain_consistent':False,'tiles_checked':0,'independence_verified':False,
            'reference_admitted':False,'r1_gate_passed':False}
    try:
        _keys(scope,('version','synthetic','ledger_sha256','codebook_sha256','disposition_sha256','roster','contexts'),'scope-contract')
        _require(type(synthetic) is bool and scope['version']=='qa-scope-proposal-v1' and scope['synthetic'] is synthetic,'scope-mode')
        _require(all(manifest._digest(scope[k]) for k in ('ledger_sha256','codebook_sha256','disposition_sha256')),'scope-digests')
        _keys(anchors,('scope',*ROLES),'anchors-contract');_hash(scope,anchors['scope'],'scope-hash')
        roster=scope['roster'];_keys(roster,(*ROLES,'qa'),'roster-contract')
        _require(all(am._id(v) for v in roster.values()) and len(set(roster.values()))==4,'distinct-declared-roles')
        contexts=scope['contexts'];_require(isinstance(contexts,dict) and 0<len(contexts)<=MAX_TILES and all(am._id(k) for k in contexts),'tile-budget')
        _require(len({am.digest(c) for c in contexts.values()})==len(contexts),'duplicate-context')
        _keys(documents,contexts,'document-inventory');_keys(decisions,contexts,'decision-inventory');_keys(receipts,ROLES,'receipt-inventory')
        for role in ROLES:_hash(receipts[role],anchors[role],'receipt-hash-'+role)
        sd=anchors['scope']
        for role in ('a','b'):
            rr=receipts[role];_keys(rr,('version','phase','role','scope_sha256','qa_id','documents'),'reader-receipt-contract')
            _require(rr['version']=='qa-reader-proposal-v1' and rr['phase']=='before-adjudication' and rr['role']==role and rr['scope_sha256']==sd and rr['qa_id']==roster['qa'],'reader-phase-or-scope')
            _keys(rr['documents'],contexts,'reader-document-inventory')
        final=receipts['consensus'];_keys(final,('version','phase','scope_sha256','qa_id','a_receipt_sha256','b_receipt_sha256','documents','decisions_sha256'),'consensus-receipt-contract')
        _require(final['version']=='qa-consensus-proposal-v1' and final['phase']=='after-adjudication' and final['scope_sha256']==sd and final['qa_id']==roster['qa'],'consensus-phase-or-scope')
        _require(final['a_receipt_sha256']==anchors['a'] and final['b_receipt_sha256']==anchors['b'],'consensus-predecessor')
        _keys(final['documents'],contexts,'consensus-document-inventory');_hash(decisions,final['decisions_sha256'],'decision-log-hash')
        for tile,context in contexts.items():
            am._context(context);docs=documents[tile];_keys(docs,ROLES,'tile-role-inventory')
            for role in ROLES:
                doc=docs[role];am._read(doc,receipts[role]['documents'][tile],context,True)
                _require(doc['annotator_id']==roster[role],'document-roster')
            _decisions(docs,decisions[tile],roster['consensus'])
    except (ValueError,TypeError,KeyError,AttributeError,ArithmeticError,RecursionError,MemoryError) as exc:
        report['reason']=str(exc) if isinstance(exc,ValueError) else 'receipt-contract-or-resource'
        return report
    report.update(status='dry-run-verified' if synthetic else 'structurally-verified',receipt_chain_consistent=True,tiles_checked=len(contexts))
    return report


def verify_dry_run(scope,documents,decisions,receipts,anchors):
    """Original synthetic-only entry point; no physical admission."""
    result=_verify_chain(scope,documents,decisions,receipts,anchors,synthetic=True)
    result['kind']='qa-phase-proposal-synthetic-only'
    return result
