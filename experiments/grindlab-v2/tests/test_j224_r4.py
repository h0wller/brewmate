"""J224-R4-01: decision on the analytical inclusive area boundary."""
import copy
import math
import unittest
from src import annotation_metrics as am, qa_coverage as qa
from test_annotation_metrics import CTX, runs
from test_qa_coverage import reader


class ProjectedBoundaryTests(unittest.TestCase):
    def evaluate(self, scale, dx, dy, excluded):
        width, height = 180, 120
        ctx = dict(CTX, native_size=[width,height], box=[0,0,width,height])
        masks = []
        for i in range(50):
            x,y = 2+16*(i%10),2+16*(i//10)
            pixels = {j*width+k for j in range(y,y+12) for k in range(x,x+12)}
            masks.append({'id':f'p{i}', 'class':'isolated', 'runs':runs(pixels)})
        a={'version':'annotation-v1','context':ctx,'annotator_id':'a','exhaustive':True,'objects':masks,'ignore_runs':runs(set(range(98*width,98*width+excluded)))}
        b=copy.deepcopy(a); b['annotator_id']='b'; b['ignore_runs']=[]
        ecd={o['id']:24/(scale*math.sqrt(math.pi)) for o in masks}
        return qa.evaluate_side(a,am.digest(a),b,am.digest(b),ctx,
            lambda x,y:(x/scale+dx,y/scale+dy),
            (dx-1,dy-1,dx+width/scale+1,dy+height/scale+1),ecd,ecd)

    def test_judge_799_800_801_at_30_and_31(self):
        for scale in (30,31):
            for n in (799,800,801):
                with self.subTest(scale=scale,excluded=n):
                    result=self.evaluate(scale,.17,.17,n)
                    self.assertEqual(result['matches'],50)
                    self.assertAlmostEqual(result['a']['retained_area_mm2'],7200/scale**2,places=11)
                    self.assertAlmostEqual(result['a']['possible_area_mm2'],(7200+n)/scale**2,places=11)
                    self.assertAlmostEqual(result['a']['retained_area_fraction'],7200/(7200+n),places=13)
                    self.assertEqual(result['passed'],n<=800)
                    self.assertEqual('a:low-retained_area_fraction' in result['reasons'],n>800)

    def test_translated_and_rescaled_boundary(self):
        for scale in (27,29,33,40,45):
            for dx,dy in ((0.,0.),(.17,.17),(31.37,11.19)):
                for n in (799,800,801):
                    with self.subTest(scale=scale,dx=dx,dy=dy,excluded=n):
                        result=self.evaluate(scale,dx,dy,n)
                        self.assertAlmostEqual(result['a']['retained_area_fraction'],7200/(7200+n),places=13)
                        self.assertEqual(result['passed'],n<=800,result['a']['retained_area_fraction'])

    def test_real_below_threshold_not_rounded_to_pass(self):
        a=reader(50,50,50,90-1e-10,100)
        b=reader(50,50,50,100,100)
        result=qa.gate_summary(a,b,50,1,1,0)
        self.assertFalse(result['passed'])
        self.assertIn('a:low-retained_area_fraction',result['reasons'])

    def test_explicit_machine_boundary_and_unmodified_fraction(self):
        b=reader(50,50,50,1,1)
        for steps in (0,1,8,9,16):
            value=.9-steps*math.ulp(.9)
            with self.subTest(steps=steps):
                a=reader(50,50,50,value,1)
                r=qa.gate_summary(a,b,50,1,1,0)
                self.assertEqual(r['passed'],steps<=8)
                self.assertEqual(r['a']['retained_area_fraction'],value)
                self.assertEqual(r['a']['area_boundary_adjusted'],0<steps<=8)

    def test_area_machine_rule_does_not_apply_to_precision_or_recall(self):
        a=reader(50,50,50,1,1)
        below=math.nextafter(.9,0.)
        for precision,recall in ((below,1),(1,below)):
            self.assertFalse(qa.gate_summary(a,a,50,precision,recall,0)['passed'])
