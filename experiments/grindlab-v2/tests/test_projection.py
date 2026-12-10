"""Independent numerical check of conservative projective scale bounds."""
import math
import random
import unittest
from src.quality import evaluate
from test_r1a import evidence


class ProjectionTest(unittest.TestCase):
    def test_projective_bounds_enclose_numerical_jacobians(self):
        rng=random.Random(92173)
        # Ground truth uses a known physical-mm -> native-pixel projective map.
        for _ in range(40):
            sx=rng.uniform(29.8,30.2); sy=rng.uniform(29.8,30.2)
            shear=rng.uniform(-.08,.08); skew=rng.uniform(-.08,.08)
            g=rng.uniform(-.00006,.00006); k=rng.uniform(-.00006,.00006)
            def f(x,y):
                den=1+g*x+k*y
                return ((40+sx*x+shear*y)/den,(40+skew*x+sy*y)/den)
            data=evidence();data['anchors_px']=[list(f(x,y)) for x,y in [(0,0),(60,0),(60,40),(0,40)]]
            for c in data['checks']:
                for name in ('a_px','b_px'):
                    x,y=c[name]; c[name]=list(f((x-40)/30,(y-40)/30))
            result=evaluate(data); self.assertTrue(result['eligible'],result)
            for x,y,w,h in data['zones_mm']:
                for i in range(6):
                    for j in range(6):
                        u,v=x+w*i/5,y+h*j/5;eps=1e-4
                        dxp,dxm=f(u+eps,v),f(u-eps,v);dyp,dym=f(u,v+eps),f(u,v-eps)
                        a,c=((p-m)/(2*eps) for p,m in zip(dxp,dxm));b,d=((p-m)/(2*eps) for p,m in zip(dyp,dym))
                        p=math.hypot(a+d,c-b); q=math.hypot(a-d,c+b)
                        low,high=abs(p-q)/2,(p+q)/2
                        self.assertLessEqual(result['min_px_per_mm'],low+1e-6)
                        self.assertGreaterEqual(result['max_px_per_mm'],high-1e-6)
    def test_scale_refusal_even_when_horizontal_is_adequate(self):
        data=evidence();data['anchors_px']=[[40,40],[1840,40],[1840,1040],[40,1040]]
        r=evaluate(data);self.assertFalse(r['eligible']);self.assertIn('resolution',r['reasons'])
    def test_reversed_winding_rejected(self):
        data=evidence();data['anchors_px'].reverse();self.assertIn('geometry',evaluate(data)['reasons'])
    def test_duplicate_reference_axes_rejected(self):
        data=evidence();data['checks'][1]['axis']='x';self.assertIn('scale-check',evaluate(data)['reasons'])
    def test_large_numeric_coverage_rejected_without_exception(self):
        data=evidence();data['sides'][1]['coverage']=10**1000;self.assertIn('density',evaluate(data)['reasons'])

if __name__=='__main__': unittest.main()
