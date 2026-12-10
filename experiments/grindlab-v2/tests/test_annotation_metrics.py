import copy, hashlib, unittest
from src.annotation_metrics import digest, score_candidate, agreement, boundary_score, size_errors

W=64; H=64
CTX={'source_sha256':'a'*64,'evidence_sha256':'b'*64,'layout_sha256':'c'*64,'native_size':[128,128],'box':[10,20,74,84],'side':0}
def rect(x,y,w,h): return {j*W+i for j in range(y,y+h) for i in range(x,x+w)}
def runs(pixels):
    out=[]
    for p in sorted(pixels):
        if out and out[-1][0]+out[-1][1]==p: out[-1][1]+=1
        else: out.append([p,1])
    return out

def labels(who='a', masks=None, excluded=None):
    masks={'one':rect(10,10,12,12),'two':rect(35,35,12,12)} if masks is None else masks
    excluded={} if excluded is None else excluded
    return {'version':'annotation-v1','context':copy.deepcopy(CTX),'annotator_id':who,'exhaustive':True,
            'objects':[{'id':i,'class':'isolated','runs':runs(m)} for i,m in masks.items()]+[{'id':i,'class':'ambiguous','runs':runs(m)} for i,m in excluded.items()], 'ignore_runs':[]}
def preds(masks=None):
    masks={'p':rect(10,10,12,12),'q':rect(35,35,12,12)} if masks is None else masks
    return {'version':'predictions-v1','context':copy.deepcopy(CTX),'objects':[{'id':i,'runs':runs(m)} for i,m in masks.items()]}
def score(a,p): return score_candidate(a,digest(a),p,digest(p),CTX)
def agree(a,b): return agreement(a,digest(a),b,digest(b),CTX)

class AnnotationTests(unittest.TestCase):
    def test_exact_match(self):
        r=score(labels(),preds()); self.assertEqual((r['tp'],r['fp'],r['fn']),(2,0,0));self.assertEqual(r['boundary']['f1'],1)
    def test_digest_mismatch_refused(self):
        a=labels();h=digest(a);a['annotator_id']='changed'
        with self.assertRaises(ValueError): score_candidate(a,h,preds(),digest(preds()),CTX)
    def test_wrong_capture_even_valid_digest(self):
        a=labels();a['context']['source_sha256']='d'*64
        with self.assertRaises(ValueError): score(a,preds())
    def test_wrong_crop(self):
        p=preds();p['context']['box'][0]+=1
        with self.assertRaises(ValueError): score(labels(),p)
    def test_duplicate_id(self):
        a=labels();a['objects'][1]['id']='one'
        with self.assertRaises(ValueError): score(a,preds())
    def test_overlapping_truth(self):
        with self.assertRaises(ValueError): score(labels(masks={'a':rect(10,10,12,12),'b':rect(15,15,12,12)}),preds())
    def test_noncanonical_rle(self):
        a=labels();a['objects'][0]['runs']=[[10,2],[11,2]]
        with self.assertRaises(ValueError): score(a,preds())
    def test_out_of_bounds_rle(self):
        a=labels();a['objects'][0]['runs']=[[4095,2]]
        with self.assertRaises(ValueError): score(a,preds())
    def test_border_object_not_clear(self):
        with self.assertRaises(ValueError): score(labels(masks={'a':rect(0,0,12,12)}),preds())
    def test_exhaustive_required(self):
        a=labels();a['exhaustive']=False
        with self.assertRaises(ValueError): score(a,preds())
    def test_ignored_prediction_not_true_positive(self):
        r=score(labels(masks={},excluded={'cluster':rect(10,10,12,12)}),preds({'p':rect(10,10,12,12)}));self.assertEqual(r['tp'],0);self.assertEqual(r['ignored_predictions'],['p']);self.assertEqual(r['excluded_objects'],1);self.assertIsNone(r['boundary']['f1'])
    def test_paper_prediction_false_positive(self):
        r=score(labels(masks={}),preds({'p':rect(10,10,12,12)}));self.assertEqual(r['fp'],1);self.assertEqual(r['boundary']['precision'],0);self.assertIsNone(r['boundary']['recall'])
    def test_merge_and_split(self):
        a=labels(masks={'a':rect(10,10,12,12),'b':rect(22,10,12,12)})
        r=score(a,preds({'p':rect(10,10,24,12)}));self.assertEqual(r['merge_candidates'],1);self.assertLess(r['boundary']['f1'],1)
        r=score(labels(masks={'a':rect(10,10,24,12)}),preds({'p':rect(10,10,12,12),'q':rect(22,10,12,12)}));self.assertEqual(r['split_candidates'],1);self.assertLess(r['boundary']['f1'],1)
    def test_annotator_same_id_rejected(self):
        with self.assertRaises(ValueError): agree(labels(),labels())
    def test_agreement_reports_exclusions_in_both_directions(self):
        r=agree(labels(),labels('b',masks={'one':rect(10,10,12,12)},excluded={'cluster':rect(35,35,12,12)}));self.assertEqual(r['a_excluded_by_other'],1);self.assertEqual(r['b_excluded_by_other'],0);self.assertEqual(r['tp'],1);self.assertFalse(r['agreement_gate_passed'])
    def test_agreement_not_physical_gate(self):
        r=agree(labels(),labels('b'));self.assertEqual(r['precision'],1);self.assertEqual(r['recall'],1);self.assertFalse(r['agreement_gate_passed']);self.assertTrue(r['instance_gate_passed'])
    def test_disagree_missing_instance(self):
        r=agree(labels(),labels('b',masks={'one':rect(10,10,12,12)}));self.assertFalse(r['instance_gate_passed'])
    def test_boundary_two_pixel_tolerance(self):
        a=rect(10,10,12,12);b=rect(12,10,12,12);r=boundary_score({'a':a},{'b':b},[('a','b',.5)],W,H,set());self.assertEqual(r['f1'],1)
    def test_boundary_ignore_halo_not_artificial_edge(self):
        a=rect(10,10,12,12);r=boundary_score({'a':a},{'b':a},[('a','b',1)],W,H,rect(9,9,14,14));self.assertIsNone(r['f1']);self.assertEqual(r['truth_boundary_pixels'],0)
    def test_boundary_unmatched_predictions_penalized(self):
        a=rect(10,10,12,12);b=rect(35,35,12,12);r=boundary_score({'a':a,'extra':b},{'b':a},[('a','b',1)],W,H,set());self.assertEqual(r['precision'],.5);self.assertEqual(r['recall'],1)
    def test_size_errors_strata_and_unmatched(self):
        s=size_errors([('p','t',1),('q','u',.6)],{'p':.66,'q':1.08},{'t':.6,'u':1.2,'v':.4},{'t':'isolated','u':'touching-clear','v':'isolated'});self.assertEqual(s['matched_n'],2);self.assertAlmostEqual(s['median_abs_relative_error'],.1);self.assertAlmostEqual(s['median_signed_relative_error'],0);self.assertEqual(s['size_bins']['0.30-0.60']['truth_n'],1);self.assertEqual(s['size_bins']['0.60-1.20']['matched_n'],1);self.assertEqual(s['size_bins']['>=1.20']['matched_n'],1)
    def test_size_unresolved_and_invalid_values(self):
        s=size_errors([('p','t',1)],{'p':None},{'t':.4},{'t':'isolated'});self.assertEqual(s['unresolved_matches'],1);self.assertIsNone(s['median_abs_relative_error']);
        with self.assertRaises(ValueError): size_errors([('p','t',1)],{'p':float('nan')},{'t':.4},{'t':'isolated'})
    def test_size_duplicate_match_rejected(self):
        with self.assertRaises(ValueError): size_errors([('p','t',1),('p','u',1)],{'p':.4},{'t':.4,'u':.5},{'t':'isolated','u':'isolated'})
    def test_disconnected_clear_mask_rejected(self):
        with self.assertRaises(ValueError): score(labels(masks={'a':rect(10,10,12,12)|rect(35,35,12,12)}),preds())
    def test_known_chaff_counts_as_false_positive(self):
        a=labels(masks={},excluded={'chaff':rect(10,10,12,12)});a['objects'][0]['class']='noncoffee-chaff'
        r=score(a,preds({'p':rect(10,10,12,12)}));self.assertEqual(r['fp'],1);self.assertEqual(r['ignored_pixels'],0)
    def test_boundary_distance_not_chebyshev(self):
        a=rect(10,10,8,8);b=rect(12,12,8,8);r=boundary_score({'a':a},{'b':b},[('a','b',.5)],W,H,set());self.assertLess(r['f1'],1)
    def test_no_row_wrap_for_connectivity(self):
        a=labels(masks={'a':{10*W+63,11*W}});a['objects'][0]['class']='isolated'
        with self.assertRaises(ValueError): score(a,preds())
    def test_truth_ignore_overlap_refused(self):
        a=labels();a['ignore_runs']=runs(rect(11,11,2,2))
        with self.assertRaises(ValueError): score(a,preds())
