import unittest
from src.qa_coverage import gate_summary, evaluate_side
from src import annotation_metrics as am
from test_annotation_metrics import CTX, labels, rect, runs


def reader(n=50, retained=45, matched=45, area=90., total=100.):
    return dict(original_count=n,retained_count=retained,matched_count=matched,
                retained_area_mm2=area,possible_area_mm2=total)


class GateTests(unittest.TestCase):
    def run_gate(self, a=None,b=None,p=.9,r=.9,n=50,ecd=.1):
        a=a or reader(56,51,50); b=b or reader(56,51,50)
        return gate_summary(a,b,n,p,r,ecd)
    def test_inclusive_thresholds(self):
        a=reader(60,54,50); self.assertTrue(self.run_gate(a,a)['passed'])
    def test_49_50_51(self):
        for n in (49,50,51):
            with self.subTest(n=n):
                a=reader(56,52,n); self.assertEqual(self.run_gate(a,a,n=n)['passed'],n>=50)
    def test_count_coverage_reader_independent(self):
        self.assertFalse(self.run_gate(a=reader(60,53,50))['passed'])
        self.assertTrue(self.run_gate(a=reader(60,54,50))['passed'])
    def test_area_coverage_below_equal_above(self):
        for area in (89.99,90,90.01):
            self.assertEqual(self.run_gate(b=reader(56,51,50,area))['passed'],area>=90)
    def test_empty_denominator_not_perfect(self):
        x=self.run_gate(a=reader(0,0,0,0,0),b=reader(0,0,0,0,0),n=0,p=None,r=None,ecd=None)
        self.assertFalse(x['passed']);self.assertIsNone(x['a']['retained_count_fraction']);self.assertIsNone(x['a']['retained_area_fraction'])
    def test_unknown_area(self):
        self.assertFalse(self.run_gate(a=reader(56,51,50,0,None))['passed'])
    def test_unmatched_retained_count(self):
        x=self.run_gate(a=reader(60,54,50));self.assertEqual(x['a']['retained_count_fraction'],.9);self.assertAlmostEqual(x['a']['matched_count_fraction'],50/60)
    def test_precision_recall_not_pooled(self):
        self.assertFalse(self.run_gate(p=.899)['passed']);self.assertFalse(self.run_gate(r=.899)['passed'])
        self.assertTrue(self.run_gate(p=.901,r=.901)['passed'])
    def test_ecd_tolerance_only(self):
        for d,passed in ((.1-1e-10,True),(.1,True),(.1+5e-13,True),(.1+2e-12,False)):
            self.assertEqual(self.run_gate(ecd=d)['passed'],passed)
    def test_impossible_counts_rejected(self):
        with self.assertRaises(ValueError):self.run_gate(a=reader(50,49,50))


class SideTests(unittest.TestCase):
    def run_side(self,a,b,va=None,vb=None):
        # Known synthetic orthographic tile; nominal ECDs provided only to the
        # arithmetic primitive. Integrated tests derive ECDs from source masks.
        va=va or {o['id']:.5 for o in a['objects'] if o['class'] in am.CLEAR}; vb=vb or {o['id']:.5 for o in b['objects'] if o['class'] in am.CLEAR}
        return evaluate_side(a,am.digest(a),b,am.digest(b),CTX,lambda x,y:(x/30,y/30),(0,0,10,10),va,vb)
    def test_fines_in_denominator_and_chaff_out(self):
        a,b=labels('a'),labels('b');a['objects'] += [{'id':'fine','class':'below-floor','runs':runs(rect(1,1,3,3))},{'id':'chaff','class':'noncoffee-chaff','runs':runs(rect(5,1,3,3))}]
        x=self.run_side(a,b);self.assertAlmostEqual(x['a']['possible_area_mm2']-x['a']['retained_area_mm2'],9/900);self.assertAlmostEqual(x['a']['excluded_area_by_class_mm2']['noncoffee-chaff'],9/900)
    def test_mutual_exclusion_preserved(self):
        a,b=labels('a'),labels('b');b['objects'][1]['class']='ambiguous';x=self.run_side(a,b);self.assertEqual(x['matches'],1);self.assertEqual(x['a']['retained_count'],1);self.assertEqual(x['a']['original_count'],2);self.assertFalse(x['passed'])
    def test_cross_bin_pair_not_hidden(self):
        a,b=labels('a'),labels('b');x=self.run_side(a,b,{'one':.599,'two':1.2},{'one':.6,'two':1.199});self.assertEqual(len(x['cross_size_bin_pairs']),2);self.assertEqual(x['strata']['a']['size']['0.30-0.60']['matched_count'],1);self.assertEqual(x['strata']['b']['size']['0.60-1.20']['matched_count'],2)
    def test_9_10_descriptive_boundary(self):
        for n in (9,10):
            a,b=labels('a'),labels('b');objs=[{'id':f'p{i}','class':'isolated','runs':runs(rect(2+6*(i%5),2+6*(i//5),3,3))} for i in range(n)]
            a['objects']=objs;b['objects']=objs;x=self.run_side(a,b);s=x['strata']['a']['size']['0.30-0.60'];self.assertEqual(s['matched_count'],n);self.assertEqual(s['status'],'descriptive' if n==10 else 'insufficient-labels');self.assertEqual(s['median_symmetric_relative_ecd_difference'],0 if n==10 else None)
    def test_fine_area_threshold_on_projected_masks(self):
        # Two resolved 12x12 masks, total 288 pixels; excluded fines may take
        # at most 32 more pixels at the 90% threshold (288/320).
        for n in (31,32,33):
            a,b=labels('a'),labels('b');a['objects'].append({'id':'fines','class':'below-floor','runs':runs({2*64+j for j in range(1,n+1)})})
            x=self.run_side(a,b);self.assertAlmostEqual(x['a']['retained_area_fraction'],288/(288+n),places=12)
            # Geometric calculations are finite precision; the 90% comparison
            # uses the actual computed value without adding a tolerance.
            self.assertEqual('a:low-retained_area_fraction' in x['reasons'],x['a']['retained_area_fraction']<.9)
