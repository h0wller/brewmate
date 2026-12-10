import copy
import unittest
from src import coverage, annotation_metrics as am
from test_benchmark import inputs, run


def plane(x,y): return x,y

class AreaTests(unittest.TestCase):
    def test_partial_cell_exact(self):
        self.assertAlmostEqual(coverage.projected_area({11},10,10,plane,(1.,1.,2.,2.)),.25)
    def test_outside_cell(self):
        self.assertEqual(coverage.projected_area({11},10,10,plane,(3.,3.,4.,4.)),0)
    def test_projective_quadrilateral(self):
        # x'=x/(1+y/10), y'=y/(1+y/10). Independent trapezoid formula.
        f=lambda x,y:(x/(1+y/10),y/(1+y/10))
        y0=.5/1.05;y1=1.5/1.15
        expected=(1/1.05+1/1.15)*(y1-y0)/2
        self.assertAlmostEqual(coverage.projected_area({11},10,10,f,(0.,0.,4.,4.)),expected)
    def test_invalid_pixel(self):
        for p in [-1,100,True]:
            with self.assertRaises(ValueError): coverage.projected_area({p},10,10,plane,(0.,0.,4.,4.))
    def test_degenerate_mapping(self):
        with self.assertRaises(ValueError):coverage.projected_area({11},10,10,lambda x,y:(0,0),(0.,0.,4.,4.))
    def test_duplicate_classes_rejected(self):
        with self.assertRaises(ValueError):coverage.partition_areas({'a':{11},'b':{11}},10,10,plane,(0.,0.,4.,4.))
    def test_reversed_zone(self):
        with self.assertRaises(ValueError):coverage.projected_area({11},10,10,plane,(4.,0.,0.,4.))

class AccountingTests(unittest.TestCase):
    def test_empty_never_perfect(self):
        r=coverage.reference_summary({'resolved':0,'below-floor':0,'clipped':0,'ambiguous':0,'unclassified-ignore':0,'noncoffee-chaff':0},625,0)
        self.assertIsNone(r['uncertain_fraction_upper']);self.assertFalse(r['provisional_gate_passed'])
    def test_ambiguity_conservative_and_no_mass(self):
        r=coverage.reference_summary({'resolved':50,'below-floor':5,'clipped':3,'ambiguous':2,'unclassified-ignore':1,'noncoffee-chaff':10},625,50)
        self.assertAlmostEqual(r['coffee_coverage_lower'],58/625);self.assertAlmostEqual(r['coffee_coverage_upper'],61/625)
        self.assertAlmostEqual(r['uncertain_fraction_upper'],6/61)
        self.assertTrue(r['provisional_gate_passed']);self.assertIsNone(r['physical_missing_particle_count'])
    def test_ambiguous_can_cross_density_threshold(self):
        r=coverage.reference_summary({'resolved':100,'below-floor':20,'clipped':0,'ambiguous':10,'unclassified-ignore':0,'noncoffee-chaff':0},625,50)
        self.assertFalse(r['density_gate_passed']);self.assertFalse(r['provisional_gate_passed'])
    def test_excess_clipped_refusal(self):
        r=coverage.reference_summary({'resolved':50,'below-floor':5,'clipped':10,'ambiguous':0,'unclassified-ignore':0,'noncoffee-chaff':0},625,50)
        self.assertFalse(r['ambiguity_gate_passed'])
    def test_count_gate(self):
        r=coverage.reference_summary({'resolved':40,'below-floor':0,'clipped':0,'ambiguous':0,'unclassified-ignore':0,'noncoffee-chaff':0},625,49)
        self.assertFalse(r['count_gate_passed'])
    def test_negative_or_overfull_area_rejected(self):
        for x in [-1,626,float('nan')]:
            with self.assertRaises(ValueError):coverage.reference_summary({'resolved':x,'below-floor':0,'clipped':0,'ambiguous':0,'unclassified-ignore':0,'noncoffee-chaff':0},625,50)

class IntegratedTests(unittest.TestCase):
    def test_exact_capture_area_and_gate_not_passed(self):
        r=run(inputs());self.assertEqual(r['status'],'scored',r['reason'])
        for s in r['sides']:
            c=s['projected_coverage'];self.assertAlmostEqual(c['reference']['areas_mm2']['resolved'],144/900)
            self.assertAlmostEqual(c['candidate']['areas_mm2']['resolved'],144/900)
            self.assertFalse(c['reference']['provisional_gate_passed'])
        self.assertFalse(r['r1_gate_passed']);self.assertIsNone(r['calibration_diagnostics']['expanded_uncertainty_mm'])
        self.assertAlmostEqual(r['calibration_diagnostics']['max_abs_relative_length_residual'],0)
    def test_below_floor_area_retained(self):
        a=list(inputs());d=a[6][0];w=d['context']['box'][2]-d['context']['box'][0];p=d['objects'][0]['runs'][0][0]-60
        d['objects'].append({'id':'fine','class':'below-floor','runs':[[p,4]]});a[7][0]=am.digest(d)
        r=run(a);self.assertEqual(r['status'],'scored',r['reason']);s=r['sides'][0];c=s['projected_coverage']['reference']
        self.assertAlmostEqual(c['areas_mm2']['below-floor'],4/900);self.assertEqual(c['resolved_count'],1)
    def test_unknown_ignore_never_silently_counted_as_paper(self):
        a=list(inputs());d=a[6][0];p=d['objects'][0]['runs'][0][0]-60;d['ignore_runs']=[[p,4]];a[7][0]=am.digest(d)
        r=run(a);c=r['sides'][0]['projected_coverage']['reference'];self.assertAlmostEqual(c['areas_mm2']['unclassified-ignore'],4/900);self.assertGreater(c['coffee_coverage_upper'],c['coffee_coverage_lower'])
    def test_candidate_area_independent_of_reference(self):
        a=list(inputs());r=run(a);a[6][0]['objects']=[];a[7][0]=am.digest(a[6][0]);q=run(a)
        self.assertEqual(r['sides'][0]['projected_coverage']['candidate'],q['sides'][0]['projected_coverage']['candidate'])
    def test_calibration_residual_not_uncertainty(self):
        a=inputs();ev=copy.deepcopy(a[2]);ev['checks'][0]['length_mm']*=1.01
        b=inputs(a[0],ev);r=run(b);self.assertEqual(r['status'],'scored',r['reason']);c=r['calibration_diagnostics'];self.assertAlmostEqual(c['max_abs_relative_length_residual'],1-1/1.01);self.assertIsNone(c['expanded_uncertainty_mm'])

class CandidateAccountingTests(unittest.TestCase):
    def test_candidate_exclusions_and_uncertainty(self):
        s={'candidates':[{'id':'r','pixels':[11]},{'id':'u','pixels':[12]}],
           'excluded':[{'id':'x','pixels':[21]}],'uncertain_pixels':[22]}
        r=coverage.candidate(s,{'r':{'resolved':True},'u':{'resolved':False}},plane,(0.,0.,4.,4.),10,10)
        self.assertEqual(r['areas_mm2'],{'resolved':1.,'unresolved-geometry':1.,'excluded':1.,'uncertain':1.})
        self.assertAlmostEqual(r['excluded_fraction_of_definite'],2/3)
    def test_duplicate_candidate_objects_are_rejected_even_same_class(self):
        s={'candidates':[{'id':'r','pixels':[11]},{'id':'u','pixels':[11]}],'excluded':[],'uncertain_pixels':[]}
        with self.assertRaises(ValueError):coverage.candidate(s,{'r':{'resolved':True},'u':{'resolved':True}},plane,(0.,0.,4.,4.),10,10)
    def test_uncertain_overlap_cannot_double_count(self):
        s={'candidates':[{'id':'r','pixels':[11]}],'excluded':[],'uncertain_pixels':[11]}
        with self.assertRaises(ValueError):coverage.candidate(s,{'r':{'resolved':True}},plane,(0.,0.,4.,4.),10,10)
    def test_guard_area_not_counted(self):
        s={'candidates':[],'excluded':[{'id':'x','pixels':[11,12]}],'uncertain_pixels':[]}
        r=coverage.candidate(s,{},plane,(1.,1.,2.,2.),10,10)
        self.assertAlmostEqual(r['areas_mm2']['excluded'],.5)
