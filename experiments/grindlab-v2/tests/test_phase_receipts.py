import copy
import unittest
from src import annotation_metrics as am
from src.phase_receipts import verify_dry_run
from test_annotation_metrics import CTX, labels, rect, runs


def fixture():
    context2=copy.deepcopy(CTX); context2['side']=1
    context2['box']=[64,20,128,84]
    scope={'version':'qa-scope-proposal-v1','synthetic':True,'ledger_sha256':'1'*64,
           'codebook_sha256':'2'*64,'disposition_sha256':'3'*64,
           'roster':{'a':'reader-a','b':'reader-b','consensus':'reviewer','qa':'custodian'},
           'contexts':{'left':copy.deepcopy(CTX),'right':context2}}
    docs={}
    for key,context in scope['contexts'].items():
        docs[key]={role:labels(who) for role,who in scope['roster'].items() if role!='qa'}
        for doc in docs[key].values():doc['context']=copy.deepcopy(context)
    log={key:[{'members':{role:[obj] for role in ('a','b','consensus')},'reviewer_id':'reviewer','kind':'unchanged','reason':'same visible outline'} for obj in ('one','two')] for key in docs}
    return scope,docs,log


def seal(scope,docs,log):
    sd=am.digest(scope);receipts={}
    for role in ('a','b'):
        receipts[role]={'version':'qa-reader-proposal-v1','phase':'before-adjudication','role':role,'scope_sha256':sd,'qa_id':scope['roster']['qa'],
                         'documents':{key:am.digest(d[role]) for key,d in docs.items()}}
    receipts['consensus']={'version':'qa-consensus-proposal-v1','phase':'after-adjudication','scope_sha256':sd,'qa_id':scope['roster']['qa'],
                         'a_receipt_sha256':am.digest(receipts['a']),'b_receipt_sha256':am.digest(receipts['b']),
                         'documents':{key:am.digest(d['consensus']) for key,d in docs.items()},'decisions_sha256':am.digest(log)}
    anchors={'scope':sd,**{k:am.digest(v) for k,v in receipts.items()}}
    return receipts,anchors


class PhaseReceiptTests(unittest.TestCase):
    def run_case(self,scope,docs,log,receipts=None,anchors=None):
        if receipts is None:receipts,anchors=seal(scope,docs,log)
        return verify_dry_run(scope,docs,log,receipts,anchors)

    def assert_blocked(self,*args):
        result=self.run_case(*args);self.assertEqual(result['status'],'refused',result);self.assertFalse(result['receipt_chain_consistent']);self.assertFalse(result['independence_verified']);self.assertFalse(result['r1_gate_passed'])

    def test_complete_synthetic_chain(self):
        s,d,l=fixture();r=self.run_case(s,d,l)
        self.assertEqual(r['status'],'dry-run-verified');self.assertTrue(r['receipt_chain_consistent']);self.assertEqual(r['tiles_checked'],2)
        self.assertFalse(r['independence_verified']);self.assertFalse(r['r1_gate_passed']);self.assertFalse(r['reference_admitted'])

    def test_change_reader_even_reseal_cannot_replace_qa_anchor(self):
        s,d,l=fixture();_,anchors=seal(s,d,l)
        d['left']['a']['objects'][0]['runs']=runs(rect(10,10,9,12))
        l['left'][0].update(kind='reviewed-change',reason='border corrected')
        rr,_=seal(s,d,l);self.assert_blocked(s,d,l,rr,anchors)

    def test_change_consensus_even_reseal_rejected_against_final_anchor(self):
        s,d,l=fixture();_,anchors=seal(s,d,l)
        d['left']['consensus']['objects'].pop();l['left'][1]['members']['consensus']=[];l['left'][1].update(kind='reviewed-change',reason='not coffee')
        rr,_=seal(s,d,l);self.assert_blocked(s,d,l,rr,anchors)

    def test_missing_decision_with_new_hash_rejected(self):
        s,d,l=fixture();l['right'].pop();self.assert_blocked(s,d,l)

    def test_duplicate_decision_with_new_hash_rejected(self):
        s,d,l=fixture();l['left'].append(copy.deepcopy(l['left'][0]));self.assert_blocked(s,d,l)

    def test_missing_tile_even_resealed_rejected(self):
        s,d,l=fixture();del d['right'];del l['right'];self.assert_blocked(s,d,l)

    def test_wrong_phase_even_resealed_rejected(self):
        s,d,l=fixture();rr,a=seal(s,d,l);rr['a']['phase']='after-adjudication';a['a']=am.digest(rr['a']);rr['consensus']['a_receipt_sha256']=a['a'];a['consensus']=am.digest(rr['consensus']);self.assert_blocked(s,d,l,rr,a)

    def test_wrong_predecessor_even_resealed_rejected(self):
        s,d,l=fixture();rr,a=seal(s,d,l);rr['consensus']['a_receipt_sha256']='f'*64;a['consensus']=am.digest(rr['consensus']);self.assert_blocked(s,d,l,rr,a)

    def test_declared_roles_not_distinct(self):
        s,d,l=fixture();s['roster']['qa']='reviewer';self.assert_blocked(s,d,l)

    def test_class_change_cannot_be_unchanged(self):
        s,d,l=fixture();d['left']['consensus']['objects'][0]['class']='ambiguous';self.assert_blocked(s,d,l)

    def test_explicit_deletion_with_reason(self):
        s,d,l=fixture();d['left']['consensus']['objects'].pop();l['left'][1]['members']['consensus']=[];l['left'][1].update(kind='reviewed-change',reason='reviewer classified as paper')
        self.assertEqual(self.run_case(s,d,l)['status'],'dry-run-verified')

    def test_ignore_change_requires_logged_region(self):
        s,d,l=fixture();d['left']['consensus']['ignore_runs']=runs(rect(1,1,2,2));self.assert_blocked(s,d,l)
        l['left'].append({'members':{'a':[],'b':[],'consensus':['@ignore']},'reviewer_id':'reviewer','kind':'reviewed-change','reason':'uncertain region added'})
        self.assertEqual(self.run_case(s,d,l)['status'],'dry-run-verified')

    def test_unknown_object_or_reviewer_rejected(self):
        s,d,l=fixture();l['left'][0]['members']['a']=['missing'];self.assert_blocked(s,d,l)
        s,d,l=fixture();l['left'][0]['reviewer_id']='reader-a';self.assert_blocked(s,d,l)

    def test_real_input_refused(self):
        s,d,l=fixture();s['synthetic']=False;self.assert_blocked(s,d,l)

    def test_deterministic_and_no_mutation(self):
        s,d,l=fixture();rr,a=seal(s,d,l);original=copy.deepcopy((s,d,l,rr,a));self.assertEqual(self.run_case(s,d,l,rr,a),self.run_case(s,d,l,rr,a));self.assertEqual(original,(s,d,l,rr,a))
