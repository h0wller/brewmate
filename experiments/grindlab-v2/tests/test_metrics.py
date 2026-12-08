import unittest
from fractions import Fraction
from src.metrics import score_instances


def m(items): return {k:set(v) for k,v in items.items()}


class MetricsTest(unittest.TestCase):
    def test_exact(self):
        r=score_instances(m({'p':[0,1,2,3]}),m({'t':[0,1,2,3]}),16)
        self.assertEqual((r['tp'],r['fp'],r['fn']),(1,0,0));self.assertEqual(r['precision'],1);self.assertEqual(r['recall'],1)
    def test_duplicate_prediction_counted_once(self):
        r=score_instances(m({'p1':[0,1,2,3],'p2':[0,1,2,3]}),m({'t':[0,1,2,3]}),16)
        self.assertEqual((r['tp'],r['fp'],r['fn']),(1,1,0));self.assertEqual(r['precision'],.5)
    def test_maximum_cardinality_not_greedy_tie(self):
        # p1 qualifies for both objects at IoU .5; p2 only for t1.
        r=score_instances(m({'p1':range(8),'p2':[0,1]}),m({'t1':[0,1,2,3],'t2':[4,5,6,7]}),16)
        self.assertEqual([(a,b) for a,b,i in r['matches']],[('p1','t2'),('p2','t1')])
    def test_maximum_iou_after_cardinality(self):
        r=score_instances(m({'a':[0,1],'z':[0,1,2,3]}),m({'t':[0,1,2,3]}),16)
        self.assertEqual(r['matches'],[('z','t',1.)])
    def test_inclusive_iou_half(self):
        r=score_instances(m({'p':[0,1]}),m({'t':[0,1,2,3]}),16)
        self.assertEqual(r['matches'],[('p','t',.5)])
    def test_below_threshold(self):
        r=score_instances(m({'p':[0]}),m({'t':[0,1,2,3]}),16)
        self.assertEqual((r['tp'],r['fp'],r['fn']),(0,1,1))
    def test_empty_is_not_perfect_score(self):
        r=score_instances({}, {},16); self.assertIsNone(r['precision']);self.assertIsNone(r['recall']);self.assertIsNone(r['foreground_iou'])
    def test_missed_truth_and_paper_fp(self):
        r=score_instances(m({'p':[8,9]}),m({'t':[0,1]}),16);self.assertEqual((r['tp'],r['fp'],r['fn']),(0,1,1))
    def test_ignored_dominated_predictions_are_separate(self):
        r=score_instances(m({'p':[0,1,2],'q':[4,5]}),m({'t':[4,5]}),16,ignore={0,1})
        self.assertEqual(r['ignored_predictions'],['p']);self.assertEqual((r['tp'],r['fp'],r['fn']),(1,0,0));self.assertEqual(r['foreground_fp_pixels'],1)
    def test_exactly_half_ignored_still_evaluated(self):
        r=score_instances(m({'p':[0,1]}),{},16,ignore={0});self.assertEqual(r['fp'],1)
    def test_ignore_removed_from_iou(self):
        r=score_instances(m({'p':[0,1,2]}),m({'t':[0,1,3]}),16,ignore={2,3});self.assertEqual(r['matches'],[('p','t',1.)])
    def test_all_ignored_truth_invalid(self):
        with self.assertRaises(ValueError):score_instances({},m({'t':[0,1]}),16,ignore={0,1})
    def test_overlapping_truth_invalid(self):
        with self.assertRaises(ValueError):score_instances({},m({'a':[0,1],'b':[1,2]}),16)
    def test_out_of_bounds_invalid(self):
        with self.assertRaises(ValueError):score_instances(m({'p':[16]}),{},16)
    def test_invalid_pixel_type(self):
        with self.assertRaises(ValueError):score_instances(m({'p':[True]}),{},16)
    def test_determinism(self):
        a=m({'z':[0,1],'a':[0,1]});b=m({'t':[0,1]})
        self.assertEqual(score_instances(a,b,16),score_instances(dict(reversed(list(a.items()))),b,16))
    def test_no_dropped_prediction_for_empty_mask(self):
        with self.assertRaises(ValueError):score_instances({'p':set()}, {},16)
    def test_match_against_exhaustive_reference(self):
        import random
        rng=random.Random(31052)
        truth={'t0':{0,1,2,3},'t1':{4,5,6,7},'t2':{8,9,10,11}}
        for _ in range(120):
            predictions={}
            for i in range(4):
                base=set(truth[rng.choice(list(truth))]); base.update(rng.sample(range(16),rng.randrange(4)))
                for x in rng.sample(sorted(base),rng.randrange(min(len(base),3))): base.remove(x)
                predictions[f'p{i}']=base
            def rec(ids,used):
                if not ids: return (0,Fraction(0))
                p=ids[0];best=rec(ids[1:],used)
                for t in sorted(set(truth)-used):
                    overlap=Fraction(len(predictions[p]&truth[t]),len(predictions[p]|truth[t]))
                    if overlap>=Fraction(1,2):
                        n,w=rec(ids[1:],used|{t});best=max(best,(n+1,w+overlap))
                return best
            expected=rec(sorted(predictions),set());r=score_instances(predictions,truth,16)
            actual=(r['tp'],sum((Fraction(len(predictions[p]&truth[t]),len(predictions[p]|truth[t])) for p,t,_ in r['matches']),Fraction(0)))
            self.assertEqual(actual,expected)
    def test_empty_truth_precision_zero(self):
        r=score_instances(m({'p':[0]}),{},16);self.assertEqual(r['precision'],0);self.assertIsNone(r['recall'])

if __name__=='__main__': unittest.main()
