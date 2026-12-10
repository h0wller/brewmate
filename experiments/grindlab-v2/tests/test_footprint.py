import copy,json,math,unittest
from pathlib import Path
from src.footprint import measure
ROOT=Path(__file__).resolve().parents[1]

def ev(): return json.loads((ROOT/'quality.synthetic.json').read_text())
def rect(x,y,w,h): return {yy*1900+xx for yy in range(y,y+h) for xx in range(x,x+w)}

class FootprintTests(unittest.TestCase):
    def test_rectangle_exact_area_and_feret(self):
        r=measure(rect(200,300,30,15),ev(),0,classification='isolated')
        self.assertTrue(r['resolved'],r);self.assertAlmostEqual(r['area_mm2'],.5)
        self.assertAlmostEqual(r['ecd_mm'],math.sqrt(2/math.pi))
        self.assertAlmostEqual(r['feret_min_mm'],.5);self.assertAlmostEqual(r['feret_max_mm'],math.hypot(1,.5))
        self.assertAlmostEqual(r['feret_min_px'],15)
    def test_cell_area_not_center_extent(self):
        r=measure(rect(200,300,9,9),ev(),0,classification='isolated');self.assertTrue(r['resolved'],r)
        self.assertAlmostEqual(r['area_mm2'],.09);self.assertAlmostEqual(r['feret_min_px'],9)
    def test_hole_not_filled(self):
        r=measure(rect(200,300,30,30)-rect(210,310,10,10),ev(),0,classification='isolated')
        self.assertTrue(r['resolved']);self.assertAlmostEqual(r['area_mm2'],800/900)
    def test_below_native_width(self):
        r=measure(rect(200,300,40,7),ev(),0,classification='isolated');self.assertFalse(r['resolved']);self.assertEqual(r['reason'],'below-native-width');self.assertIsNone(r['ecd_mm'])
    def test_below_ecd(self):
        e=ev(); e['anchors_px']=[[40,40],[1840,40],[1840,1240],[40,1240]]
        r=measure(rect(200,300,8,7)|rect(200,307,7,1),e,0,classification='isolated');self.assertFalse(r['resolved']);self.assertIn(r['reason'],('below-native-width','below-ecd'))
    def test_below_ecd_despite_eight_px(self):
        # Increase scale to 40 px/mm so an 8x8 pixel square fails the ECD floor.
        e=ev();e['width']=2500;e['height']=1800;e['anchors_px']=[[40,40],[2440,40],[2440,1640],[40,1640]]
        for c in e['checks']:
            for k in ('a_px','b_px'): c[k]=[40+(v-40)*4/3 for v in c[k]]
        mask={yy*2500+xx for yy in range(300,308) for xx in range(200,208)}
        r=measure(mask,e,0,classification='isolated');self.assertEqual(r['reason'],'below-ecd');self.assertIsNone(r['ecd_mm'])
    def test_ambiguous_never_measured(self):
        r=measure(rect(200,300,30,30),ev(),0,classification='ambiguous');self.assertEqual(r['reason'],'classification');self.assertIsNone(r['area_mm2'])
    def test_touching_clear_allowed(self): self.assertTrue(measure(rect(200,300,30,30),ev(),0,classification='touching-clear')['resolved'])
    def test_clipped_and_disconnected(self):
        self.assertEqual(measure(rect(0,300,20,20),ev(),0,classification='isolated')['reason'],'clipped')
        self.assertEqual(measure(rect(200,300,10,10)|rect(230,300,10,10),ev(),0,classification='isolated')['reason'],'disconnected')
    def test_wrong_zone(self): self.assertEqual(measure(rect(200,300,30,30),ev(),1,classification='isolated')['reason'],'centroid-outside')
    def test_zone_border_guard_can_include_full_contour(self):
        r=measure(rect(95,300,20,20),ev(),0,classification='isolated');self.assertTrue(r['resolved'],r)
    def test_failed_calibration_no_numeric_output(self):
        e=ev();e['checks'][0]['length_mm']=20;r=measure(rect(200,300,30,30),e,0,classification='isolated');self.assertEqual(r['reason'],'quality');self.assertIsNone(r['area_mm2'])
    def test_invalid_mask_and_side(self):
        for m,s in [({-1},0),({True},0),(set(),0),(rect(200,300,20,20),True)]:
            self.assertFalse(measure(m,ev(),s,classification='isolated')['resolved'])
    def test_no_mutation_determinism(self):
        e=ev();m=rect(200,300,20,20);before=copy.deepcopy((m,e));self.assertEqual(measure(m,e,0,classification='isolated'),measure(m,e,0,classification='isolated'));self.assertEqual((m,e),before)
    def test_mild_projective_area_against_analytic_rectangle(self):
        e=ev();k=.00005
        # Forward map of known plane: x=40+30*u/(1+k*u), y=40+30*v/(1+k*u).
        def forward(x,y):
            u,v=(x-40)/30,(y-40)/30
            return [40+30*u/(1+k*u),40+30*v/(1+k*u)]
        e['anchors_px']=[forward(*p) for p in e['anchors_px']]
        for c in e['checks']:
            for key in ('a_px','b_px'): c[key]=forward(*c[key])
        r=measure(rect(200,300,30,15),e,0,classification='isolated')
        self.assertTrue(r['resolved'],r)
        # Inverse maps native rectangle to a trapezoid. Independent exact area via parallel vertical sides.
        x0,x1=(199.5-40)/30,(229.5-40)/30
        u0,u1=x0/(1-k*x0),x1/(1-k*x1)
        expected=(u1-u0)*(.5/(1-k*x0)+.5/(1-k*x1))/2
        self.assertAlmostEqual(r['area_mm2'],expected,places=10)
    def test_crosses_other_zone_refused(self):
        # Connected narrow bridge with large left body, centroid still in left zone.
        m=rect(780,300,30,30)|rect(810,314,230,1)
        r=measure(m,ev(),0,classification='isolated');self.assertEqual(r['reason'],'other-zone')
