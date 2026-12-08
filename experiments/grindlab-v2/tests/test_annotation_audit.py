import copy
import hashlib
import unittest
from test_benchmark import inputs
from test_binding import scenario
from test_capture import fixture
from src import annotation_metrics as am, binding, capture, tiles
from src.annotation_audit import audit_annotations, annotation_plan_digest


def bundle(raw=None,ev=None):
    a=inputs(raw,ev)
    raw,h,ev,d,p,ld,docs,_=a
    pair=[]
    for id in ('reader-a','reader-b','reviewer-c'):
        v=copy.deepcopy(docs)
        for doc in v:doc['annotator_id']=id
        pair.append(v)
    item={'paper_rects':p,'a':pair[0],'b':pair[1],'consensus':pair[2]}
    index={'layout_sha256':ld,**{k:[am.digest(doc) for doc in item[k]] for k in ('a','b','consensus')}}
    return h,(raw,ev),d,item,index


def setup(blur=False):
    l,_,_=scenario()
    h,art,d,item,idx=bundle(*fixture(blur=True)) if blur else bundle()
    q=l['sessions'][0]['shots'][0]['attempts'][0]
    q['sha256']=h
    if blur:q.update(status='fail',reason='focus')
    return l,{h:d},{h:art},{h:idx},{h:item}


def run(args,expected=None):
    l,ei,arts,index,items=args
    ld=binding.plan_digest(l,ei)
    return audit_annotations(l,ei,ld,arts,index,expected or annotation_plan_digest(ld,index),items,synthetic=True)


def rehash(args,role,side=0):
    h=next(iter(args[3]));args[3][h][role][side]=am.digest(args[4][h][role][side])


class AnnotationAuditTests(unittest.TestCase):
    def test_equal_source_bound_geometry(self):
        a=setup();r=run(a);self.assertEqual(r['status'],'audited',r.get('reason'))
        f=next(iter(r['frames'].values()));self.assertTrue(f['eligible'])
        self.assertEqual(len(f['sides']),2)
        for s in f['sides']:
            self.assertEqual(s['agreement']['precision'],1)
            self.assertEqual(s['median_symmetric_relative_ecd_difference'],0)
            self.assertTrue(s['nominal_agreement_gate_passed'])
        self.assertFalse(r['r1_gate_passed']);self.assertFalse(r['independence_verified'])
        self.assertEqual(len(r['slots']),12)
    def test_unequal_size_matching_fails_size_gate(self):
        a=setup();h=next(iter(a[4]));d=a[4][h]['b'][0];obj=d['objects'][0];obj['runs']=[[p,9] for p,n in obj['runs']];rehash(a,'b')
        r=run(a);s=r['frames'][h]['sides'][0];self.assertTrue(s['agreement']['instance_gate_passed']);self.assertGreater(s['median_symmetric_relative_ecd_difference'],.1);self.assertFalse(s['nominal_agreement_gate_passed'])
    def test_rejected_blur_has_labels_but_no_geometry(self):
        r=run(setup(True));f=next(iter(r['frames'].values()));self.assertEqual(r['status'],'audited');self.assertFalse(f['eligible']);self.assertEqual(f['status'],'labeled-capture-refused');self.assertIsNone(f['sides'][0]['median_symmetric_relative_ecd_difference']);self.assertFalse(f['sides'][0]['nominal_agreement_gate_passed']);self.assertTrue(r['file_label_inventory_complete'])
    def test_missing_rejected_label_is_integrity_failure(self):
        a=setup(True);a[4].clear();r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['frames'],{})
    def test_hash_tamper_no_partial_result(self):
        a=setup();h=next(iter(a[4]));a[4][h]['a'][0]['annotator_id']='changed';r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['frames'],{})
    def test_same_annotator_rejected(self):
        a=setup();h=next(iter(a[4]));a[4][h]['b'][0]['annotator_id']='reader-a';rehash(a,'b');self.assertEqual(run(a)['status'],'refused')
    def test_consensus_reviewer_must_be_distinct(self):
        a=setup();h=next(iter(a[4]));a[4][h]['consensus'][0]['annotator_id']='reader-b';rehash(a,'consensus');self.assertEqual(run(a)['status'],'refused')
    def test_clear_subfloor_refused_not_discarded(self):
        a=setup();h=next(iter(a[4]));d=a[4][h]['a'][0];d['objects'][0]['runs']=[[p,3] for p,n in d['objects'][0]['runs']];rehash(a,'a');r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['frames'],{})
    def test_consensus_does_not_change_prior_agreement(self):
        a=setup();r=run(a);h=next(iter(a[4]));a[4][h]['consensus'][0]['objects']=[];rehash(a,'consensus');s=run(a);self.assertEqual(r['frames'][h]['sides'],s['frames'][h]['sides']);self.assertNotEqual(r['selected_consensus_index'],s['selected_consensus_index'])
    def test_missing_file_declaration_not_labels(self):
        l,ei,arts,index,items=setup();q=l['sessions'][0]['shots'][0]['attempts'][0];q.update(sha256=None,status='fail',reason='capture');r=run((l,{},{},{},{}));self.assertEqual(r['status'],'audited');self.assertEqual(r['no_file_attempts'],['S1/O1/1']);self.assertEqual(r['frames'],{});self.assertFalse(r['r1_gate_passed']);self.assertFalse(r['file_label_inventory_complete'])
    def test_cannot_claim_unavailable_for_decodable_frame(self):
        a=setup(True);h=next(iter(a[3]));a[3][h]=None;a[4][h]=None;self.assertEqual(run(a)['status'],'refused')
    def test_unsupported_format_recorded_without_invented_labels(self):
        a=setup();l,ei,arts,ix,it=a;h=next(iter(arts));_,ev=arts[h];raw=b'not image';n=hashlib.sha256(raw).hexdigest();l['sessions'][0]['shots'][0]['attempts'][0].update(sha256=n,status='fail',reason='corrupt')
        r=run((l,{n:capture.evidence_digest(n,ev)},{n:(raw,ev)},{n:None},{n:None}));self.assertEqual(r['status'],'audited',r.get('reason'));self.assertEqual(r['frames'][n]['status'],'annotation-unavailable');self.assertFalse(r['file_label_inventory_complete'])
    def test_plan_hash_rejects_rewritten_annotations(self):
        a=setup();l,ei,arts,ix,it=a;d=annotation_plan_digest(binding.plan_digest(l,ei),ix);h=next(iter(it));it[h]['consensus'][0]['objects']=[];rehash(a,'consensus');self.assertEqual(run(a,d)['status'],'refused')
    def test_retry_cannot_skip_refused_capture(self):
        a=setup(True);l,ei,arts,ix,it=a;h,art,d,item,idx=bundle();l['sessions'][0]['shots'][0]['attempts'].append({'number':2,'sha256':h,'status':'pass','reason':None});ei[h]=d;arts[h]=art;ix[h]=idx;it[h]=item;r=run(a);self.assertEqual(r['status'],'audited');self.assertEqual(len(r['frames']),2);self.assertEqual(set(r['selected_consensus_index']),{h});self.assertTrue(r['file_label_inventory_complete'])

class IntegratedTests(unittest.TestCase):
    def evaluate(self,a,expected=None):
        from src.annotation_audit import evaluate_audited_b0
        l,ei,arts,index,items=a;ld=binding.plan_digest(l,ei)
        return evaluate_audited_b0(l,ei,ld,arts,index,expected or annotation_plan_digest(ld,index),items,synthetic=True)
    def test_exact_consensus_from_audit_flows_to_benchmark(self):
        a=setup();r=self.evaluate(a);self.assertEqual(r['status'],'diagnostic-scored',r.get('reason'));self.assertIsNone(r['benchmark']);self.assertIsNone(r['admitted_benchmark']);h=next(iter(a[3]));self.assertEqual(r['diagnostic_benchmark']['frames'][h]['sides'][0]['annotation_sha256'],a[3][h]['consensus'][0]);self.assertFalse(r['r1_gate_passed'])
    def test_tampered_reader_prevents_all_benchmark_scores(self):
        a=setup();h=next(iter(a[4]));a[4][h]['a'][0]['annotator_id']='changed';r=self.evaluate(a);self.assertEqual(r['status'],'refused');self.assertIsNone(r['benchmark']);self.assertIsNone(r['diagnostic_benchmark'])
    def test_only_refused_capture_keeps_empty_selected_set(self):
        r=self.evaluate(setup(True));self.assertEqual(r['status'],'diagnostic-scored',r.get('reason'));self.assertIsNone(r['benchmark']);self.assertIsNone(r['admitted_benchmark']);self.assertEqual(r['diagnostic_benchmark']['frames'],{});self.assertEqual(len(r['diagnostic_benchmark']['directions']['slots']),12);self.assertFalse(r['r1_gate_passed'])
    def test_all_ignored_not_agreement(self):
        a=setup();h=next(iter(a[4]));d=a[4][h]['a'][0];d['objects'][0]['class']='ambiguous';rehash(a,'a');r=run(a);s=r['frames'][h]['sides'][0];self.assertIsNone(s['median_symmetric_relative_ecd_difference']);self.assertFalse(s['nominal_agreement_gate_passed'])
