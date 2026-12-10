import copy
import hashlib
import unittest
from test_tiles import frame
from test_capture import fixture
from test_binding import scenario
from src import annotation_metrics as am, capture, tiles, binding
from src.benchmark import evaluate_capture, evaluate_selected, benchmark_plan_digest

PAPERS=[[200,100,216,116],[1150,100,1166,116]]

def inputs(raw=None,ev=None):
    if raw is None: raw,ev=frame()
    h=hashlib.sha256(raw).hexdigest(); d=capture.evidence_digest(h,ev)
    layout=tiles.capture_layout_digest(h,d,PAPERS)
    _,_,_,boxes=tiles._layout(ev,1900,1300,PAPERS)
    docs=[]
    for i,box in enumerate(boxes):
        x,y,u,v=box; w=u-x
        ctx={'source_sha256':h,'evidence_sha256':d,'layout_sha256':layout,'native_size':[1900,1300],'box':list(box),'side':i}
        pos=[780,1400][i]
        docs.append({'version':'annotation-v1','context':ctx,'annotator_id':'reviewer','exhaustive':True,
          'objects':[{'id':'truth','class':'isolated','runs':[[(j-y)*w+pos-x,12] for j in range(350,362)]}], 'ignore_runs':[]})
    return raw,h,ev,d,copy.deepcopy(PAPERS),layout,docs,[am.digest(a) for a in docs]

def run(args):return evaluate_capture(*args,synthetic=True)

class BenchmarkTests(unittest.TestCase):
    def test_exact_native_masks_recompute_nominal_ecd(self):
        r=run(inputs());self.assertEqual(r['status'],'scored',r.get('reason'))
        self.assertTrue(r['synthetic']);self.assertFalse(r['r1_gate_passed'])
        for s in r['sides']:
            self.assertEqual((s['metrics']['tp'],s['metrics']['fp'],s['metrics']['fn']),(1,0,0))
            self.assertEqual(s['metrics']['boundary']['f1'],1)
            self.assertAlmostEqual(s['truth_geometry']['truth']['area_mm2'],144/900)
            self.assertAlmostEqual(s['size_errors']['median_abs_relative_error'],0)
        self.assertEqual(r['direction_input']['status'],'incomparable')
        self.assertEqual(r['direction_input']['reason'],'count')
    def test_hash_tamper_no_scores(self):
        a=list(inputs());a[0]+=b'x';r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['sides'],[])
    def test_annotation_changed_no_partial_score(self):
        a=list(inputs());a[6][1]['annotator_id']='changed';r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['sides'],[])
    def test_context_mismatch_even_with_valid_digest(self):
        a=list(inputs());a[6][1]['context']['side']=0;a[7][1]=am.digest(a[6][1]);r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['sides'],[])
    def test_clear_subfloor_label_refuses(self):
        a=list(inputs());d=a[6][0];w=d['context']['box'][2]-d['context']['box'][0];p=d['objects'][0]['runs'][0][0];d['objects'][0]['runs']=[[p+j*w,4] for j in range(4)];a[7][0]=am.digest(d)
        r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['sides'],[])
    def test_unmatched_truth_is_counted(self):
        a=list(inputs());d=a[6][0];w=d['context']['box'][2]-d['context']['box'][0];p=d['objects'][0]['runs'][0][0]-60;d['objects'].append({'id':'miss','class':'isolated','runs':[[p+j*w,12] for j in range(12)]});a[7][0]=am.digest(d)
        r=run(a);self.assertEqual(r['status'],'scored');self.assertEqual(r['sides'][0]['metrics']['fn'],1);self.assertEqual(r['sides'][0]['size_errors']['truth_n'],2)
    def test_empty_reference_does_not_invent_perfect_score(self):
        a=list(inputs());a[6][0]['objects']=[];a[7][0]=am.digest(a[6][0]);r=run(a);self.assertEqual(r['status'],'scored');self.assertEqual(r['sides'][0]['metrics']['fp'],1);self.assertIsNone(r['sides'][0]['metrics']['recall'])
    def test_blurry_source_no_scores(self):
        a=inputs(*fixture(blur=True));r=run(a);self.assertEqual(r['status'],'refused');self.assertEqual(r['sides'],[])
    def test_no_input_mutation(self):
        a=inputs();before=copy.deepcopy(a);run(a);self.assertEqual(a,before)

class SelectedTests(unittest.TestCase):
    def setup(self):
        l,_,_=scenario();a=inputs();raw,h,ev,d,p,ld,docs,hashes=a
        l['sessions'][0]['shots'][0]['attempts'][0]['sha256']=h
        ix={h:d};art={h:(raw,ev)};plan=binding.plan_digest(l,ix);index={h:{'layout_sha256':ld,'annotation_sha256':hashes}};extra={h:{'paper_rects':p,'annotations':docs}}
        return l,ix,plan,art,index,benchmark_plan_digest(plan,index),extra
    def test_selected_only_and_all_slots_accounted(self):
        a=self.setup();r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['status'],'scored',r.get('reason'));self.assertEqual(len(r['frames']),1);self.assertEqual(len(r['directions']['slots']),12);self.assertFalse(r['r1_gate_passed'])
    def test_missing_annotation_set_is_integrity_failure(self):
        a=list(self.setup());a[-1]={};r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['status'],'refused');self.assertEqual(r['frames'],{})
    def test_plan_tamper_rejected(self):
        a=list(self.setup());a[4][next(iter(a[4]))]['annotation_sha256'][0]='0'*64;r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['status'],'refused');self.assertEqual(r['frames'],{})
    def test_blur_claimed_pass_is_integrity_failure(self):
        a=list(self.setup());a[3][next(iter(a[3]))]=(b'wrong',next(iter(a[3].values()))[1]);r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['status'],'refused');self.assertEqual(r['frames'],{})

class AdversarialTests(unittest.TestCase):
    def test_candidate_geometry_independent_of_reference(self):
        a=list(inputs());first=run(a);a[6][0]['objects']=[];a[7][0]=am.digest(a[6][0]);second=run(a)
        self.assertEqual(first['sides'][0]['candidate_geometry'],second['sides'][0]['candidate_geometry'])
        self.assertEqual(first['sides'][0]['prediction_sha256'],second['sides'][0]['prediction_sha256'])
        self.assertEqual(first['direction_input'],second['direction_input'])
    def test_no_candidates_keeps_false_negatives(self):
        a=inputs(*fixture());r=run(a);self.assertEqual(r['status'],'scored');self.assertEqual([x['metrics']['fn'] for x in r['sides']],[1,1]);self.assertEqual(r['direction_input']['reason'],'count')
    def test_selection_rejects_extra_retry_record(self):
        a=list(SelectedTests().setup());a[6]['0'*64]=next(iter(a[6].values()));r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['reason'],'selected-artifact-set')
    def test_incomplete_series_has_all_failures_not_false_success(self):
        a=SelectedTests().setup();r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['directions']['counts']['incomparable'],12);self.assertEqual(r['directions']['rates']['usable_all'],0);self.assertFalse(r['directions']['directional_gate_passed'])
    def test_modified_annotation_in_selected_set_blocks_all(self):
        a=list(SelectedTests().setup());h=next(iter(a[6]));a[6][h]['annotations'][0]['annotator_id']='changed';r=evaluate_selected(*a,synthetic=True);self.assertEqual(r['reason'],'selected-frame-integrity');self.assertEqual(r['frames'],{});self.assertIsNone(r['directions'])
    def test_no_file_stopped_ledger_retains_all_slots(self):
        l,_,_=scenario();l['sessions'][0]['shots'][0]['attempts'][0].update(sha256=None,status='fail',reason='capture');d=binding.plan_digest(l,{})
        r=evaluate_selected(l,{},d,{},{},benchmark_plan_digest(d,{}),{},synthetic=True);self.assertEqual(r['status'],'scored');self.assertEqual(r['directions']['counts']['incomparable'],12);self.assertEqual(r['ledger_audit']['unverifiable_no_file'],['S1/O1/1']);self.assertFalse(r['r1_gate_passed'])
